/** FEAT-006 T7 — `/api/plans/*` endpoints and the `AUTOPILOT_ALLOWED` guard (R7, R8, R10). */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer } from '../index.js';
import { formatMadridIso } from '../time/simClock.js';
import { Autopilot } from './autopilot.js';
import { ActionPlanner } from './planner.js';
import { forecastFor, smallEngine, stepN } from './testkit.js';

async function start(env: Record<string, string> = {}) {
  const engine = smallEngine();
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0, source: 'operator' });
  stepN(engine, 60);
  const planner = new ActionPlanner({ engine, horizonMin: 5 });
  const groups = planner.refresh(forecastFor(['t']));
  const srv = createServer({ engine, planner, autopilot: new Autopilot({ enabled: false }), env });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-operator': 'Marc' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, any> };
  };
  return { engine, planner, groups, call, close: () => srv.close() };
}

test('T7/R7, R8: candidates, approve (404/409), schedule (400/201) and cancel', async () => {
  const srv = await start();
  try {
    const list = await srv.call('GET', '/api/plans/candidates');
    assert.equal(list.status, 200);
    assert.equal(list.json.groups.length, 1);
    const group = list.json.groups[0];
    assert.equal(group.bottleneckNodeId, 't');
    assert.ok(group.results.length > 0 && group.baseline.score > 0);
    assert.deepEqual(list.json.autopilot.enabled, false);
    const [first, second] = group.candidates.map((c: { id: string }) => c.id);

    const ok = await srv.call('POST', `/api/plans/${encodeURIComponent(first)}/approve`, {});
    assert.equal(ok.status, 200);
    assert.equal(ok.json.plan.status, 'active');
    assert.equal(ok.json.plan.operator, 'Marc');
    assert.ok(srv.engine.getState().events.some((e) => e.message.includes('aplicado por Marc')));
    assert.equal(srv.engine.getState().planner?.active.length, 1, 'plans are in the state');
    assert.equal((await srv.call('POST', `/api/plans/${encodeURIComponent(first)}/approve`, {})).status, 409);
    assert.equal((await srv.call('POST', '/api/plans/nope/approve', {})).status, 404);

    const past = formatMadridIso(srv.engine.getSimMs() - 60_000);
    assert.equal((await srv.call('POST', `/api/plans/${encodeURIComponent(second)}/schedule`, { startIso: past })).status, 400);
    assert.equal((await srv.call('POST', `/api/plans/${encodeURIComponent(second)}/schedule`, { startIso: 'tomorrow' })).status, 400);
    const future = formatMadridIso(srv.engine.getSimMs() + 600_000);
    const sch = await srv.call('POST', `/api/plans/${encodeURIComponent(second)}/schedule`, { startIso: future });
    assert.equal(sch.status, 201);
    assert.equal(sch.json.plan.status, 'scheduled');
    const del = await srv.call('DELETE', `/api/plans/scheduled/${sch.json.plan.id}`);
    assert.equal(del.status, 200);
    assert.equal(del.json.plan.status, 'cancelled');
    assert.equal((await srv.call('DELETE', `/api/plans/scheduled/${sch.json.plan.id}`)).status, 404);
  } finally {
    await srv.close();
  }
});

test('T7/R10: the autopilot toggle answers 403 unless AUTOPILOT_ALLOWED=1', async () => {
  const denied = await start();
  try {
    assert.equal((await denied.call('POST', '/api/autopilot', { enabled: true })).status, 403);
  } finally {
    await denied.close();
  }
  const allowed = await start({ AUTOPILOT_ALLOWED: '1' });
  try {
    const res = await allowed.call('POST', '/api/autopilot', { enabled: true });
    assert.equal(res.status, 200);
    assert.equal(res.json.enabled, true);
  } finally {
    await allowed.close();
  }
});

test('T3/R3: a new forecast triggers an asynchronous planner refresh off the hot path', async () => {
  const engine = smallEngine();
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0, source: 'operator' });
  stepN(engine, 60);
  const planner = new ActionPlanner({ engine, horizonMin: 5 });
  planner.onForecast(forecastFor(['t']));
  assert.equal(planner.busy, true);
  for (let i = 0; i < 200 && planner.busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(planner.busy, false);
  assert.equal(planner.getGroups().length, 1);
  assert.equal(engine.getState().planner?.groups[0].bottleneckNodeId, 't');
  planner.stop();
});
