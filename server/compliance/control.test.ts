/** FEAT-010 T16, T27 — audited control routes and role-based access (R4, R16, R17). */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer, type CreateServerOptions } from '../index.js';
import { Autopilot } from '../planner/autopilot.js';
import { plan, smallEngine, stepN } from '../planner/testkit.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { AuditLog } from './audit.js';
import { sha256Hex } from './auth.js';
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
    // Denied attempts are audited; reads and the citizen API stay public.
    assert.ok(srv.audit.list().every((r) => r.action === 'denied'));
    assert.ok(srv.audit.size > 0);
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
