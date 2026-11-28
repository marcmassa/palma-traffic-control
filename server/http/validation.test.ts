/**
 * FEAT-007 request validation (T12, T13): every endpoint answers 400 with the
 * failing field path and leaves the state untouched; bodies over 16 KB → 413
 * before parsing.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer } from '../index.js';
import { Autopilot } from '../planner/autopilot.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';

async function start() {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const srv = createServer({ engine, autopilot: new Autopilot({ enabled: false }), env: { AUTOPILOT_ALLOWED: '1' } });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, engine, close: () => srv.close() };
}

async function call(base: string, method: string, path: string, body?: unknown, raw?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : {}) as { error?: string; issues?: Array<{ path: string; message: string }> } };
}

test('R7: an invalid body or parameter on each endpoint → 400 with the field path, state unchanged', async () => {
  const srv = await start();
  try {
    const node = srv.engine.getState().intersections[0];
    const panel = srv.engine.getState().panels[0];
    const iso = '2026-07-01T08:00:00+02:00';
    const cases: Array<[method: string, path: string, body: unknown, issuePath: string]> = [
      ['POST', '/api/mode', { mode: 'turbo' }, 'body.mode'],
      ['POST', '/api/mode', {}, 'body.mode'],
      ['POST', '/api/mode', { mode: 'adaptive', greenWaveCorridor: 3 }, 'body.greenWaveCorridor'],
      ['POST', '/api/scenario', { scenario: 'apocalypse' }, 'body.scenario'],
      ['POST', '/api/scenario', { scenario: 'night-flow', speedMultiplier: 7 }, 'body.speedMultiplier'],
      ['POST', '/api/sim/control', { paused: 'yes' }, 'body.paused'],
      ['POST', '/api/sim/control', { speedMultiplier: 3 }, 'body.speedMultiplier'],
      ['POST', `/api/intersections/${node.id}/timing`, { cycleOffsetSeconds: 'soon' }, 'body.cycleOffsetSeconds'],
      ['POST', `/api/intersections/${node.id}/timing`, { phaseDurations: { [node.phases[0].id]: 'long' } }, `body.phaseDurations.${node.phases[0].id}`],
      ['POST', `/api/intersections/${node.id}/timing`, { phaseDurations: { 'not-a-phase': 30 } }, 'body.phaseDurations.not-a-phase'],
      ['POST', `/api/intersections/${node.id}/timing`, { activePhaseIndex: -1 }, 'body.activePhaseIndex'],
      ['POST', `/api/intersections/${node.id}/timing`, { activePhaseIndex: 99 }, 'body.activePhaseIndex'],
      ['POST', '/api/intersections/bad%24id/timing', {}, 'params.id'],
      ['POST', '/api/intersections/bad%24id/flush', {}, 'params.id'],
      ['POST', `/api/intersections/${node.id}/flush`, [1, 2], 'body'],
      ['POST', `/api/panels/${panel.id}`, { diversionPct: 'all' }, 'body.diversionPct'],
      ['POST', `/api/panels/${panel.id}`, { autoBalance: 1 }, 'body.autoBalance'],
      ['POST', `/api/panels/${panel.id}`, { activeMessage: 'X'.repeat(500) }, 'body.activeMessage'],
      ['POST', '/api/panels/auto-overflow', [1], 'body'],
      ['POST', '/api/optimize', ['go'], 'body'],
      ['POST', '/api/autopilot', { enabled: 'yes' }, 'body.enabled'],
      ['POST', '/api/google-traffic-sync', [true], 'body'],
      ['DELETE', '/api/citizen/push-subscriptions', { endpoint: 42 }, 'body.endpoint'],
      ['POST', '/api/clock', { iso: 'yesterday' }, 'body.iso'],
      ['POST', '/api/calendar', { type: 'cruise', startIso: iso, endIso: iso, originIds: [], multiplier: 2 }, 'body.originIds'],
      ['POST', '/api/calendar', { type: 'rave', startIso: iso, endIso: iso, originIds: ['x'], multiplier: 2 }, 'body.type'],
      ['POST', '/api/calendar', { type: 'cruise', startIso: iso, endIso: iso, originIds: ['x'], multiplier: 9 }, 'body.multiplier'],
      ['DELETE', `/api/calendar/${'x'.repeat(121)}`, undefined, 'params.id'],
      ['POST', '/api/forecast', [1], 'body'],
      ['POST', '/api/incidents', { linkId: 'seg-x', type: 'flood' }, 'body.type'],
      ['POST', '/api/plans', {}, 'body.targetLinkId'],
    ];
    const before = JSON.stringify(srv.engine.getState());
    for (const [method, path, body, issuePath] of cases) {
      const res = await call(srv.base, method, path, body);
      const label = `${method} ${path} ${JSON.stringify(body)?.slice(0, 60)}`;
      assert.equal(res.status, 400, `${label} → 400`);
      assert.equal(typeof res.json.error, 'string', `${label}: error message`);
      assert.ok(Array.isArray(res.json.issues), `${label}: issues list`);
      assert.ok(
        res.json.issues?.some((i) => i.path === issuePath && i.message.length > 0),
        `${label}: issue at ${issuePath}, got ${JSON.stringify(res.json.issues)}`
      );
    }
    assert.equal(JSON.stringify(srv.engine.getState()), before, 'no rejected request changed the state');

    const malformed = await call(srv.base, 'POST', '/api/mode', undefined, '{"mode": ');
    assert.equal(malformed.status, 400, 'malformed JSON → 400');
    assert.equal(malformed.json.issues?.[0]?.path, 'body');

    // Valid requests still pass, with unknown keys ignored.
    assert.equal((await call(srv.base, 'POST', '/api/mode', { mode: 'adaptive', extra: true })).status, 200);
    assert.equal((await call(srv.base, 'POST', `/api/panels/${panel.id}`, { diversionPct: 20 })).status, 200);
    assert.equal((await call(srv.base, 'POST', '/api/sim/control', { paused: true, speedMultiplier: 2 })).status, 200);
    assert.equal((await call(srv.base, 'POST', '/api/optimize')).status, 200);
    assert.equal((await call(srv.base, 'POST', '/api/clock', { iso })).status, 200);
  } finally {
    await srv.close();
  }
});

test('R8: a body over 16 KB → 413 without being parsed', async () => {
  const srv = await start();
  try {
    const before = JSON.stringify(srv.engine.getState());
    const big = JSON.stringify({ mode: 'adaptive', pad: 'x'.repeat(17 * 1024) });
    assert.ok(Buffer.byteLength(big) > 17 * 1024);
    for (const path of ['/api/mode', '/api/citizen/push-subscriptions', '/api/calendar', `/api/panels/${srv.engine.getState().panels[0].id}`]) {
      const res = await call(srv.base, 'POST', path, undefined, big);
      assert.equal(res.status, 413, `${path} → 413`);
      assert.equal(typeof res.json.error, 'string');
    }
    // Not even parsed: 17 KB of broken JSON is still 413, not a JSON syntax 400.
    const broken = await call(srv.base, 'POST', '/api/mode', undefined, `{${'x'.repeat(17 * 1024)}`);
    assert.equal(broken.status, 413);
    assert.equal(JSON.stringify(srv.engine.getState()), before, 'state unchanged');
    // Just under the limit is parsed normally.
    const small = JSON.stringify({ mode: 'adaptive', pad: 'x'.repeat(15 * 1024) });
    assert.equal((await call(srv.base, 'POST', '/api/mode', undefined, small)).status, 200);
  } finally {
    await srv.close();
  }
});
