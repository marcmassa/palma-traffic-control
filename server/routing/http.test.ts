/** FEAT-004 REST endpoints (T6): routes, plans, incidents and their validation. */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { DiversionPlan, Incident, Route, SimulationState } from '../../shared/types.js';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { twoPanelSeed } from './testNetworks.js';

const fixedNow = () => Date.UTC(2026, 10, 28, 8, 0, 0);

async function withServer(fn: (base: string, engine: PalmaTrafficEngine) => Promise<void>): Promise<void> {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, network: twoPanelSeed(false) });
  for (let t = 0; t < 120; t++) engine.step(1);
  const srv = createServer({ engine });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`, engine);
  } finally {
    await srv.close();
  }
}

async function call(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as unknown };
}

test('R1: GET /api/routes returns up to k routes; bad k is 400, unknown nodes 404', async () => {
  await withServer(async (base) => {
    const ok = await call(base, 'GET', '/api/routes?from=s1&to=t&k=3');
    assert.equal(ok.status, 200);
    const routes = ok.json as Route[];
    assert.ok(routes.length >= 2 && routes.length <= 3);
    for (let i = 1; i < routes.length; i++) assert.ok(routes[i - 1].liveSec <= routes[i].liveSec);
    assert.equal((await call(base, 'GET', '/api/routes?from=s1&to=t&k=6')).status, 400);
    assert.equal((await call(base, 'GET', '/api/routes?from=s1&to=t&k=0')).status, 400);
    assert.equal((await call(base, 'GET', '/api/routes?from=s1')).status, 400);
    assert.equal((await call(base, 'GET', '/api/routes?from=s1&to=nowhere&k=2')).status, 404);
    const none = await call(base, 'GET', '/api/routes?from=t&to=s1&k=2');
    assert.equal(none.status, 200);
    assert.deepEqual(none.json, []);
  });
});

test('R5/R8/R12: incidents, plan creation, apply and revert over HTTP', async () => {
  await withServer(async (base) => {
    assert.equal((await call(base, 'POST', '/api/incidents', { linkId: 'x-t', type: 'capacity', capacityFactor: 1.5 })).status, 400);
    assert.equal((await call(base, 'POST', '/api/incidents', { linkId: 'x-t', type: 'capacity' })).status, 400);
    assert.equal(
      (await call(base, 'POST', '/api/incidents', { linkId: 'x-t', type: 'closure', capacityFactor: 0, durationMin: -1 })).status,
      400
    );
    assert.equal((await call(base, 'POST', '/api/incidents', { linkId: 'nope', type: 'closure', capacityFactor: 0 })).status, 404);

    const created = await call(base, 'POST', '/api/incidents', { linkId: 'x-t', type: 'closure', capacityFactor: 0, durationMin: 30 });
    assert.equal(created.status, 201);
    const incident = created.json as Incident;
    assert.equal(incident.capacityFactor, 0);
    assert.equal(incident.endsAtSimSec, incident.createdAtSimSec + 1800);

    assert.equal((await call(base, 'POST', '/api/plans', { targetLinkId: 'nope' })).status, 404);
    assert.equal((await call(base, 'POST', '/api/plans', {})).status, 400);
    const planRes = await call(base, 'POST', '/api/plans', { targetLinkId: 'x-t' });
    assert.equal(planRes.status, 200);
    const plan = planRes.json as DiversionPlan;
    assert.equal(plan.settings.length, 2);

    const applied = await call(base, 'POST', `/api/plans/${plan.id}/apply`);
    assert.equal(applied.status, 200);
    assert.deepEqual(
      (applied.json as SimulationState).activePlans?.map((p) => p.id),
      [plan.id]
    );
    assert.equal((await call(base, 'POST', '/api/plans/plan-x/apply')).status, 404);
    const reverted = await call(base, 'POST', `/api/plans/${plan.id}/revert`);
    assert.equal(reverted.status, 200);
    assert.deepEqual((reverted.json as SimulationState).activePlans, []);
    assert.equal((await call(base, 'POST', `/api/plans/${plan.id}/revert`)).status, 409);

    const removed = await call(base, 'DELETE', `/api/incidents/${incident.id}`);
    assert.equal(removed.status, 200);
    assert.deepEqual((removed.json as SimulationState).incidents, []);
    assert.equal((await call(base, 'DELETE', `/api/incidents/${incident.id}`)).status, 404);
  });
});

test('R12: applying a stale plan answers 409 plan-stale', async () => {
  await withServer(async (base, engine) => {
    const plan = (await call(base, 'POST', '/api/plans', { targetLinkId: 'x-t' })).json as DiversionPlan;
    for (let t = 0; t < 61; t++) engine.step(1);
    const res = await call(base, 'POST', `/api/plans/${plan.id}/apply`);
    assert.equal(res.status, 409);
    assert.deepEqual(res.json, { error: 'plan-stale' });
  });
});
