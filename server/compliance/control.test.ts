/** FEAT-010 T16, T27 — audited control routes and role-based access (R4, R16, R17). */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer, type CreateServerOptions } from '../index.js';
import { Autopilot } from '../planner/autopilot.js';
import { ActionPlanner } from '../planner/planner.js';
import { forecastFor, plan, smallEngine, stepN } from '../planner/testkit.js';
import type { SchedulerClock } from '../scheduler.js';
import { formatMadridIso } from '../time/simClock.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { AuditLog } from './audit.js';
import { buildAuthConfig, sha256Hex } from './auth.js';
import { CONTROL_ENDPOINTS } from './registers.js';

async function start(opts: Partial<CreateServerOptions> = {}) {
  const engine = opts.engine ?? new PalmaTrafficEngine(false, { seed: 1 });
  const srv = createServer({ env: {}, strictActuation: true, ...opts, engine });
  await new Promise<void>((r) => srv.http.listen(0, r));
  const base = `http://127.0.0.1:${(srv.http.address() as AddressInfo).port}`;
  const call = async (method: string, url: string, body?: unknown, token?: string) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { srv, engine, call };
}

const actionOf = (method: string, url: string) =>
  CONTROL_ENDPOINTS.find(
    (e) => e.method === method && new RegExp(`^${e.path.replace(/:[^/]+/g, '[^/]+')}$`).test(url.split('?')[0])
  )?.action;

test('T16/R4: every successful control route appends exactly one chained record with actor and previous values', async () => {
  const autopilot = new Autopilot({ enabled: false });
  const { srv, engine, call } = await start({ autopilot, env: { AUTOPILOT_ALLOWED: '1' } });
  try {
    const s = engine.getState();
    const node = s.intersections[0];
    const panel = s.panels[0];
    const link = s.segments[0];
    const steps: Array<[string, string, unknown?]> = [
      ['POST', `/api/intersections/${node.id}/timing`, { phaseDurations: { [node.phases[0].id]: node.phases[0].greenSeconds + 2 } }],
      ['POST', `/api/intersections/${node.id}/flush`, {}],
      ['POST', '/api/mode', { mode: 'adaptive' }],
      ['POST', '/api/optimize', {}],
      ['POST', '/api/panels/auto-overflow', {}],
      ['POST', `/api/panels/${panel.id}`, { diversionPct: 20, reason: 'Prueba de desvío' }],
      ['POST', '/api/scenario', { scenario: 'night-flow' }],
      ['POST', '/api/sim/control', { paused: true }],
      ['POST', '/api/autopilot', { enabled: true }],
      ['POST', '/api/clock', { iso: '2026-06-17T09:00:00+02:00' }],
      ['POST', '/api/forecast', {}],
      ['POST', '/api/incidents', { linkId: link.id, type: 'closure', durationMin: 10 }],
    ];
    const withPrevious = new Set(['signal.timing', 'signal.flush', 'signal.mode', 'signal.optimize', 'pmv.auto-overflow', 'pmv.set', 'sim.scenario', 'sim.control', 'autopilot.set', 'sim.clock', 'incident.create']);
    for (const [method, url, body] of steps) {
      const before = srv.audit.headSeq;
      const res = await call(method, url, body);
      assert.ok(res.status < 300, `${method} ${url} → ${res.status} ${JSON.stringify(res.body)}`);
      const added = srv.audit.list({ afterSeq: before });
      assert.equal(added.length, 1, `${method} ${url}: one record`);
      const rec = added[0];
      assert.equal(rec.action, actionOf(method, url));
      assert.deepEqual(rec.actor, { kind: 'operator', id: 'local', role: 'supervisor' });
      if (withPrevious.has(rec.action)) assert.notEqual(rec.previous, null, `${rec.action} keeps previous values`);
    }
    const panelRec = srv.audit.list().find((r) => r.action === 'pmv.set')!;
    assert.equal(panelRec.reason, 'Prueba de desvío');
    assert.deepEqual(Object.keys(panelRec.previous as object).sort(), ['activeMessage', 'autoBalance', 'diversionPct']);

    // Incident removal (needs the id created above).
    const incident = engine.getIncidents()[0];
    const before = srv.audit.headSeq;
    assert.equal((await call('DELETE', `/api/incidents/${incident.id}`)).status, 200);
    assert.equal(srv.audit.list({ afterSeq: before })[0].action, 'incident.remove');

    // A failed command changes nothing and leaves no control record.
    const failedBefore = srv.audit.headSeq;
    assert.equal((await call('POST', '/api/mode', { mode: 'nope' })).status, 400);
    assert.equal((await call('POST', '/api/plans/none/approve', {})).status, 404);
    assert.equal(srv.audit.headSeq, failedBefore);

    assert.deepEqual(srv.audit.verify(), { ok: true });
    assert.equal(srv.gateway.unmediated, 0, 'no control change bypassed the gateway');
  } finally {
    await srv.close();
  }
});

/** Matches a URL to its register entry (method + path pattern). */
const endpointOf = (method: string, url: string) =>
  CONTROL_ENDPOINTS.find(
    (e) => e.method === method && new RegExp(`^${e.path.replace(/:[^/]+/g, '[^/]+')}$`).test(url.split('?')[0])
  );

test('R4: every registered control endpoint appends exactly one audit record on success (audit read-outs none)', async () => {
  const covered = new Map<string, number>();
  const realFetch = globalThis.fetch;
  /** Calls one endpoint and checks the trail grew by exactly one record of that endpoint's action. */
  const expectOne = async (
    ctx: { srv: { audit: AuditLog }; base: string },
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ) => {
    const endpoint = endpointOf(method, url);
    assert.ok(endpoint, `${method} ${url} is registered`);
    const before = ctx.srv.audit.headSeq;
    const res = await realFetch(`${ctx.base}${url}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    assert.ok(res.status < 300, `${method} ${url} → ${res.status} ${text.slice(0, 200)}`);
    const added = ctx.srv.audit.list({ afterSeq: before });
    const expected = endpoint!.method === 'GET' ? 0 : 1;
    assert.equal(added.length, expected, `${method} ${url}: ${expected} record(s), got ${added.map((r) => r.action).join(',')}`);
    if (expected) assert.equal(added[0].action, endpoint!.action);
    covered.set(endpoint!.action, (covered.get(endpoint!.action) ?? 0) + 1);
    return json;
  };
  const listen = async (srv: ReturnType<typeof createServer>) => {
    await new Promise<void>((r) => srv.http.listen(0, '127.0.0.1', r));
    return { srv, base: `http://127.0.0.1:${(srv.http.address() as AddressInfo).port}` };
  };

  // Part 1: the full network (signals, panels, diversions, incidents, suggestions, Google sync, calendar).
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  const a = await listen(
    createServer({ engine, env: { AUTOPILOT_ALLOWED: '1' }, strictActuation: true, autopilot: new Autopilot({ enabled: false }) })
  );
  // Google Routes API stub: one 3-point route per corridor.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes('routes.googleapis.com')) return realFetch(input, init);
    const routes = [{ duration: '130s', staticDuration: '100s', distanceMeters: 1000, polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' } }];
    return new Response(JSON.stringify({ routes }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const s = engine.getState();
    const node = s.intersections[0];
    const link = s.segments[0];
    await expectOne(a, 'POST', `/api/intersections/${node.id}/timing`, { phaseDurations: { [node.phases[0].id]: node.phases[0].greenSeconds + 2 } });
    await expectOne(a, 'POST', `/api/intersections/${node.id}/flush`, {});
    await expectOne(a, 'POST', '/api/mode', { mode: 'adaptive' });
    await expectOne(a, 'POST', '/api/optimize', {});
    await expectOne(a, 'POST', '/api/panels/auto-overflow', {});
    await expectOne(a, 'POST', `/api/panels/${s.panels[0].id}`, { diversionPct: 20, reason: 'Prueba' });
    await expectOne(a, 'POST', '/api/scenario', { scenario: 'night-flow' });
    await expectOne(a, 'POST', '/api/sim/control', { paused: true });
    await expectOne(a, 'POST', '/api/autopilot', { enabled: false });
    await expectOne(a, 'POST', '/api/clock', { iso: '2026-06-17T09:00:00+02:00' });
    await expectOne(a, 'POST', '/api/forecast', {});
    const diversion = (await expectOne(a, 'POST', '/api/plans', { targetLinkId: link.id })) as { id: string };
    await expectOne(a, 'POST', `/api/plans/${encodeURIComponent(diversion.id)}/apply`);
    await expectOne(a, 'POST', `/api/plans/${encodeURIComponent(diversion.id)}/revert`);
    await expectOne(a, 'POST', '/api/incidents', { linkId: link.id, type: 'closure', durationMin: 10 });
    await expectOne(a, 'DELETE', `/api/incidents/${engine.getIncidents()[0].id}`);
    const incident = { source: 'dgt', linkId: link.id, type: 'capacity' as const, capacityFactor: 0.8, description: 'Obras', observedAt: Date.now() };
    engine.setIncidentSuggestions([
      { ...incident, externalId: 's1' },
      { ...incident, externalId: 's2', linkId: s.segments[1].id },
    ]);
    const [first, second] = engine.getIncidentSuggestions();
    await expectOne(a, 'POST', `/api/incident-suggestions/${first.id}/confirm`);
    await expectOne(a, 'POST', `/api/incident-suggestions/${second.id}/dismiss`);
    await expectOne(a, 'POST', '/api/google-traffic-sync', undefined, { 'x-google-maps-key': 'test-key' });
    const surge = (await expectOne(a, 'POST', '/api/calendar', {
      type: 'football',
      startIso: '2026-06-17T08:00:00',
      endIso: '2026-06-17T10:00:00',
      originIds: ['pm-arago'],
      multiplier: 2,
    })) as { surge: { id: string } };
    await expectOne(a, 'DELETE', `/api/calendar/${surge.surge.id}`);
    await expectOne(a, 'GET', '/api/audit');
    await expectOne(a, 'GET', '/api/audit/verify');
    assert.deepEqual(a.srv.audit.verify(), { ok: true });
    assert.equal(a.srv.gateway.unmediated, 0);
  } finally {
    globalThis.fetch = realFetch;
    await a.srv.close();
  }

  // Part 2: FEAT-006 plans need planner candidates (small network with a closure, as in the planner tests).
  const small = smallEngine();
  small.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0, source: 'operator' });
  stepN(small, 60);
  const planner = new ActionPlanner({ engine: small, horizonMin: 5 });
  const [group] = planner.refresh(forecastFor(['t']));
  const b = await listen(createServer({ engine: small, planner, env: {}, strictActuation: true }));
  try {
    const [c1, c2] = group.candidates.map((c) => c.id);
    await expectOne(b, 'POST', `/api/plans/${encodeURIComponent(c1)}/approve`, {});
    const future = formatMadridIso(small.getSimMs() + 600_000);
    const sch = (await expectOne(b, 'POST', `/api/plans/${encodeURIComponent(c2)}/schedule`, { startIso: future })) as { plan: { id: string } };
    await expectOne(b, 'DELETE', `/api/plans/scheduled/${sch.plan.id}`);
    assert.deepEqual(b.srv.audit.verify(), { ok: true });
    assert.equal(b.srv.gateway.unmediated, 0);
  } finally {
    await b.srv.close();
  }

  const missing = CONTROL_ENDPOINTS.filter((e) => !covered.has(e.action)).map((e) => `${e.method} ${e.path}`);
  assert.deepEqual(missing, [], 'every registered control endpoint is exercised');
});

test('R4: the simulation ticker runs scheduled plans inside gateway.run: one record each, none unmediated', async () => {
  // Fake scheduler clock: the real ticker code path of createServer, driven by the test.
  let nowMs = 0;
  const timers: Array<{ at: number; fn: () => void }> = [];
  const clock: SchedulerClock = {
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const t = { at: nowMs + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const advance = (ms: number) => {
    const end = nowMs + ms;
    for (;;) {
      timers.sort((x, y) => x.at - y.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      nowMs = next.at;
      next.fn();
    }
    nowMs = end;
  };
  const small = smallEngine();
  small.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0, source: 'operator' });
  stepN(small, 60);
  const planner = new ActionPlanner({ engine: small, horizonMin: 5 });
  const [group] = planner.refresh(forecastFor(['t']));
  const srv = createServer({
    engine: small,
    planner,
    autopilot: new Autopilot({ enabled: false }),
    env: {},
    strictActuation: true,
    tick: true,
    schedulerClock: clock,
    forecast: false,
    planOnForecast: false,
  });
  try {
    const start = formatMadridIso(small.getSimMs() + 5_000);
    srv.gateway.run({ kind: 'system' }, () => planner.schedule(group.candidates[0].id, start, 'Marc'));
    const before = srv.audit.headSeq;
    advance(10_000); // 10 ticks at 1×: the plan starts in the ticker
    const added = srv.audit.list({ afterSeq: before });
    assert.deepEqual(added.map((r) => r.action), ['plan.apply'], 'exactly one record for the ticker action');
    assert.deepEqual(added[0].actor, { kind: 'system' });
    assert.ok(added[0].previous, 'previous values recorded');
    assert.equal(srv.gateway.unmediated, 0, 'strict gateway: nothing ran outside gateway.run');
    assert.deepEqual(srv.audit.verify(), { ok: true });
  } finally {
    await srv.close();
  }
});

test('T16/R4: autopilot apply and rollback are audited with actor autopilot, previous values and reason', async () => {
  const engine = smallEngine();
  stepN(engine, 30);
  const { srv } = await start({ engine });
  try {
    const p = plan('ap', [{ kind: 'signal-plan', nodeId: 'x', greens: { 'x-p0': 45 } }]);
    const sp = srv.gateway.run({ kind: 'autopilot' }, () =>
      srv.planner.applier.apply(engine, p, { source: 'autopilot', message: 'Piloto automático: prueba' })
    );
    srv.gateway.run({ kind: 'autopilot' }, () => srv.planner.applier.revert(engine, sp.id, 'Rendimiento peor que lo previsto'));
    const recs = srv.audit.list();
    assert.deepEqual(recs.map((r) => r.action), ['plan.apply', 'plan.revert']);
    for (const r of recs) assert.deepEqual(r.actor, { kind: 'autopilot' });
    assert.ok((recs[0].previous as Record<string, unknown>)['signal:x'], 'previous signal timing recorded');
    assert.equal(recs[0].reason, 'Piloto automático: prueba');
    assert.equal(recs[1].reason, 'Rendimiento peor que lo previsto');
    assert.equal(recs[1].prevHash, recs[0].hash);
    assert.equal(srv.gateway.unmediated, 0);
  } finally {
    await srv.close();
  }
});

test('R4: PMV auto-balance moves are audited as system actions, one per new target', async () => {
  const { srv, engine, call } = await start({ engine: new PalmaTrafficEngine(false, { seed: 3 }) });
  try {
    for (const p of engine.getState().panels) await call('POST', `/api/panels/${p.id}`, { diversionPct: 0, autoBalance: true });
    const before = srv.audit.headSeq;
    stepN(engine, 240);
    const auto = srv.audit.list({ afterSeq: before }).filter((r) => r.action === 'pmv.auto-balance');
    assert.ok(auto.length > 0, 'auto-balance moved at least one panel');
    for (const r of auto) {
      assert.deepEqual(r.actor, { kind: 'system' });
      assert.equal(typeof (r.previous as { diversionPct: number }).diversionPct, 'number');
    }
    // Not one record per 5 % step: consecutive records of a panel always have a new target.
    const lastTarget = new Map<string, number>();
    for (const r of auto) {
      const { panelId, targetPct } = r.params as { panelId: string; targetPct: number };
      assert.notEqual(lastTarget.get(panelId), targetPct, `${panelId} repeated target ${targetPct}`);
      lastTarget.set(panelId, targetPct);
    }
  } finally {
    await srv.close();
  }
});

const OP = 'op-secret';
const SUP = 'sup-secret';
const VIEW = 'view-secret';
const TOKENS = `operator:${sha256Hex(OP)},supervisor:${sha256Hex(SUP)},viewer:${sha256Hex(VIEW)}`;

test('T27/R16: control routes without a valid token answer 401 and leave the state unchanged', async () => {
  const { srv, engine, call } = await start({ operatorTokens: TOKENS });
  try {
    const before = engine.getState();
    for (const [method, url, body] of [
      ['POST', '/api/mode', { mode: 'adaptive' }],
      ['POST', '/API/Mode', { mode: 'adaptive' }],
      ['POST', `/api/panels/${before.panels[0].id}`, { diversionPct: 40 }],
      ['POST', '/api/optimize', {}],
      ['POST', '/api/scenario', { scenario: 'night-flow' }],
      ['POST', '/api/unknown-control', {}],
    ] as const) {
      assert.equal((await call(method, url, body)).status, 401, `${method} ${url}`);
      assert.equal((await call(method, url, body, 'wrong')).status, 401, `${method} ${url} wrong token`);
    }
    const after = engine.getState();
    assert.equal(after.mode, before.mode);
    assert.equal(after.scenario, before.scenario);
    assert.equal(after.panels[0].diversionPct, before.panels[0].diversionPct);
    // Denied attempts are audited in their own chain (H10-3); reads and the citizen API stay public.
    assert.equal(srv.audit.size, 0, 'no control record');
    assert.ok(srv.audit.denials?.list().every((r) => r.action === 'denied'));
    assert.ok((srv.audit.denials?.size ?? 0) > 0);
    assert.equal((await call('GET', '/api/state')).status, 200);
    assert.equal((await call('GET', '/api/citizen/state')).status, 200);
    assert.equal((await call('GET', '/api/audit')).status, 401);
  } finally {
    await srv.close();
  }
});

test('T27/R17: viewer cannot change state; operator controls but cannot enable the autopilot or approve plans; supervisor can', async () => {
  const autopilot = new Autopilot({ enabled: false });
  const { srv, engine, call } = await start({ operatorTokens: TOKENS, autopilot, env: { AUTOPILOT_ALLOWED: '1' } });
  try {
    assert.equal((await call('POST', '/api/mode', { mode: 'adaptive' }, VIEW)).status, 403);
    assert.equal(engine.getState().mode, 'manual');
    assert.equal((await call('POST', '/api/mode', { mode: 'adaptive' }, OP)).status, 200);
    assert.equal(engine.getState().mode, 'adaptive');

    assert.equal((await call('POST', '/api/autopilot', { enabled: true }, OP)).status, 403);
    assert.equal(autopilot.isEnabled(), false);
    assert.equal((await call('POST', '/api/plans/p1/approve', {}, OP)).status, 403);
    assert.equal((await call('POST', '/api/plans/p1/schedule', { startIso: '2026-06-17T09:00:00+02:00' }, OP)).status, 403);
    assert.equal((await call('GET', '/api/audit', undefined, OP)).status, 403);

    assert.equal((await call('POST', '/api/autopilot', { enabled: true }, SUP)).status, 200);
    assert.equal(autopilot.isEnabled(), true);
    assert.equal((await call('POST', '/api/plans/p1/approve', {}, SUP)).status, 404, 'passes auth, unknown plan');

    const audit = await call('GET', '/api/audit', undefined, SUP);
    assert.equal(audit.status, 200);
    const mode = audit.body.records.find((r: { action: string }) => r.action === 'signal.mode');
    assert.equal(mode.actor.role, 'operator');
    assert.match(mode.actor.id, /^operator-[0-9a-f]{8}$/, 'pseudonymous id, never the token');
    assert.ok(!JSON.stringify(audit.body).includes(OP));
    const verify = await call('GET', '/api/audit/verify', undefined, SUP);
    assert.equal(verify.body.ok, true);
  } finally {
    await srv.close();
  }
});

test('H10-3: a flood of denied attempts is capped in its own chain and never evicts control records from /api/audit', async () => {
  const audit = new AuditLog({ maxRecords: 5, maxDenials: 10 });
  const { srv, call } = await start({ operatorTokens: TOKENS, audit });
  try {
    assert.equal((await call('POST', '/api/mode', { mode: 'adaptive' }, OP)).status, 200);
    for (let i = 0; i < 40; i++) assert.equal((await call('POST', '/api/mode', { mode: 'manual' })).status, 401);
    const res = await call('GET', '/api/audit', undefined, SUP);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.records.map((r: { action: string }) => r.action),
      ['signal.mode'],
      'the real control record is still served'
    );
    assert.equal(res.body.denials.length, 10, 'denials capped');
    assert.ok(res.body.denials.every((r: { action: string }) => r.action === 'denied'));
    assert.equal(srv.audit.denials?.headSeq, 30, 'the 30/min rate limit still applies');
    const verify = await call('GET', '/api/audit/verify', undefined, SUP);
    assert.equal(verify.body.ok, true);
    assert.equal(verify.body.denials.ok, true);
  } finally {
    await srv.close();
  }
});

test('R16: a lone CONTROL_TOKEN still works as a supervisor token; production without tokens fails closed', async () => {
  const legacy = await start({ controlToken: 'legacy', autopilot: new Autopilot({ enabled: false }), env: { AUTOPILOT_ALLOWED: '1' } });
  try {
    assert.equal((await legacy.call('POST', '/api/mode', { mode: 'adaptive' })).status, 401);
    assert.equal((await legacy.call('POST', '/api/autopilot', { enabled: true }, 'legacy')).status, 200);
  } finally {
    await legacy.srv.close();
  }
  const closed = await start({ authRequired: true });
  try {
    assert.equal((await closed.call('POST', '/api/mode', { mode: 'adaptive' })).status, 401);
    assert.equal(closed.engine.getState().mode, 'manual');
  } finally {
    await closed.srv.close();
  }
});

test('design: when the audit store is not writable, control commands answer 503 and change nothing', async () => {
  const { srv, engine, call } = await start({ audit: new AuditLog({ filePath: '/dev/null/proxffic/audit.jsonl' }) });
  try {
    assert.equal((await call('POST', '/api/mode', { mode: 'adaptive' })).status, 503);
    assert.equal(engine.getState().mode, 'manual');
    assert.equal((await call('GET', '/api/state')).status, 200, 'the simulation keeps serving');
  } finally {
    await srv.close();
  }
});

test('D10-3/R16: a malformed OPERATOR_TOKENS entry is logged by index and reason only, never by any part of its value', () => {
  const raw = 'Sup3rS3cretRawToken0123456789';
  const roleRaw = 'operator:abcSecretPart98765';
  const logs: string[] = [];
  const cfg = buildAuthConfig(
    { operatorTokens: `${raw}, ${roleRaw},supervisor:${sha256Hex('ok')}` },
    (m) => logs.push(m)
  );
  const text = logs.join('\n');
  assert.match(text, /Entrada 1 de OPERATOR_TOKENS/);
  assert.match(text, /Entrada 2 de OPERATOR_TOKENS/);
  // No substring of 3+ characters of either malformed value appears in the log.
  for (const value of [raw, roleRaw.slice('operator:'.length)]) {
    for (let i = 0; i + 3 <= value.length; i++) {
      assert.ok(!text.includes(value.slice(i, i + 3)), `log leaks "${value.slice(i, i + 3)}"`);
    }
  }
  assert.equal(cfg.tokens.length, 1, 'the valid entry is still accepted');
});
