/** FEAT-005 T16, T20 and REST checks — calendar via API, scheduler cadence (R6, R7, R10). */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { mock } from 'node:test';
import type { Forecast, SimulationState } from '../../shared/types.js';
import { createServer, type CreateServerOptions } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import type { ForecastRun } from './forecaster.js';
import { ForecastScheduler } from './scheduler.js';

const fixedNow = () => Date.UTC(2026, 5, 17, 6, 0, 0);

async function start(opts: Partial<CreateServerOptions> = {}) {
  const engine = opts.engine ?? new PalmaTrafficEngine(false, { now: fixedNow });
  const srv = createServer({ ...opts, engine });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, engine, close: () => srv.close() };
}

async function call(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

test('T16/R6: a surge added via /api/calendar changes demand from the next tick', async () => {
  const srv = await start();
  const twin = new PalmaTrafficEngine(false, { now: fixedNow });
  try {
    const origin = 'local:pm-espanya:0';
    const before = srv.engine.getTotals().entered;
    const res = await call(srv.base, 'POST', '/api/calendar', {
      type: 'football',
      label: 'Partit',
      startIso: '2026-06-17T08:00:00',
      endIso: '2026-06-17T10:00:00',
      originIds: [origin, 'pm-arago'],
      multiplier: 2,
    });
    assert.equal(res.status, 201);
    const id = (res.json.surge as { id: string }).id;
    assert.ok(id);
    // Nothing generated until the tick; then the surge's origins generate more than the twin's.
    assert.equal(srv.engine.getTotals().entered, before);
    assert.ok(Math.abs(srv.engine.getDemandMultiplier(origin) - 2 * twin.getDemandMultiplier(origin)) < 1e-12);
    srv.engine.step(1);
    twin.step(1);
    assert.ok(srv.engine.getTotals().entered > twin.getTotals().entered);
    const list = await call(srv.base, 'GET', '/api/calendar');
    assert.ok((list.json.calendar as Array<{ id: string }>).some((s) => s.id === id));

    assert.equal((await call(srv.base, 'DELETE', `/api/calendar/${id}`)).status, 200);
    assert.equal(srv.engine.getDemandMultiplier(origin), twin.getDemandMultiplier(origin));
    assert.equal((await call(srv.base, 'DELETE', `/api/calendar/${id}`)).status, 404);
  } finally {
    await srv.close();
  }
});

test('R5/R6: /api/calendar rejects unknown types, origins and bad windows with 400', async () => {
  const srv = await start();
  try {
    const good = {
      type: 'concert',
      startIso: '2026-06-17T20:00:00',
      endIso: '2026-06-17T23:00:00',
      originIds: ['pm-espanya'],
      multiplier: 1.4,
    };
    const size = srv.engine.getCalendar().length;
    for (const bad of [
      { ...good, type: 'parade' },
      { ...good, originIds: ['pm-atlantis'] },
      { ...good, endIso: '2026-06-17T19:00:00' },
      { ...good, multiplier: 4 },
      { ...good, startIso: 'yesterday' },
    ]) {
      assert.equal((await call(srv.base, 'POST', '/api/calendar', bad)).status, 400, JSON.stringify(bad));
    }
    const unknown = await call(srv.base, 'POST', '/api/calendar', { ...good, originIds: ['pm-atlantis'] });
    assert.match(String(unknown.json.error), /pm-atlantis/);
    assert.equal(srv.engine.getCalendar().length, size, 'rejected surges change nothing');
  } finally {
    await srv.close();
  }
});

test('R7: /api/clock jumps the clock, keeps vehicles and rejects invalid dates', async () => {
  const srv = await start();
  try {
    for (let i = 0; i < 60; i++) srv.engine.step(1);
    const inNetwork = srv.engine.getTotals().inNetwork;
    const res = await call(srv.base, 'POST', '/api/clock', { iso: '2026-06-20T18:30:00' });
    assert.equal(res.status, 200);
    assert.equal(res.json.iso, '2026-06-20T18:30:00+02:00');
    assert.equal(res.json.dayType, 'saturday');
    assert.equal(srv.engine.getTotals().inNetwork, inNetwork);
    assert.equal((await call(srv.base, 'POST', '/api/clock', { iso: '2026-02-31T10:00' })).status, 400);
    assert.equal((await call(srv.base, 'GET', '/api/clock')).json.iso, '2026-06-20T18:30:00+02:00');
  } finally {
    await srv.close();
  }
});

test('R14 (D5-2): a forward clock jump discards pending forecasts and accuracy samples', async () => {
  const srv = await start();
  try {
    assert.equal((await call(srv.base, 'POST', '/api/forecast')).status, 200);
    assert.equal((await call(srv.base, 'GET', '/api/forecast')).status, 200);
    // Jump 2 h forward: every pending horizon would otherwise be scored at the wrong instant.
    assert.equal((await call(srv.base, 'POST', '/api/clock', { iso: '2026-06-17T10:00:00' })).status, 200);
    assert.equal((await call(srv.base, 'GET', '/api/forecast')).status, 404, 'forecast and pending checks reset');
    srv.engine.step(1);
    const state = (await call(srv.base, 'GET', '/api/state')).json as unknown as SimulationState;
    assert.ok(state.forecastAccuracy?.horizons.every((h) => h.samples === 0));
  } finally {
    await srv.close();
  }
});

test('R9: GET /api/forecast is 404 before a run; POST runs one and publishes it in the state', async () => {
  const srv = await start();
  try {
    assert.equal((await call(srv.base, 'GET', '/api/forecast')).status, 404);
    const res = await call(srv.base, 'POST', '/api/forecast');
    assert.equal(res.status, 200);
    const forecast = res.json.forecast as Forecast;
    assert.deepEqual(forecast.horizonsMin, [15, 30, 60]);
    assert.equal((await call(srv.base, 'GET', '/api/forecast')).status, 200);
    const state = (await call(srv.base, 'GET', '/api/state')).json as unknown as SimulationState;
    assert.equal(state.forecast?.createdAtIso, forecast.createdAtIso);
    assert.equal(state.forecastAccuracy?.horizons.length, 3);
  } finally {
    await srv.close();
  }
});

function stubRun(engine: PalmaTrafficEngine): ForecastRun {
  return {
    createdAtSimMs: engine.getSimMs(),
    forecast: {
      createdAtIso: engine.getSimDateTime(),
      horizonsMin: [15, 30, 60],
      saturationByNode: {},
      bottlenecks: [],
      usedLiveData: false,
      wallMs: 1,
    },
  };
}

test('T20/R10: the scheduler runs within 60 s and immediately after a command (fake timers)', () => {
  mock.timers.enable({ apis: ['setImmediate', 'Date'], now: 1_000_000 });
  try {
    const engine = new PalmaTrafficEngine(false, { now: fixedNow });
    let runs = 0;
    const scheduler = new ForecastScheduler({
      engine,
      run: (e) => {
        runs++;
        return stubRun(e);
      },
    });
    scheduler.afterTick();
    assert.equal(runs, 0, 'deferred off the hot path');
    mock.timers.tick(1);
    assert.equal(runs, 1, 'first run right away');

    for (let s = 1; s < 60; s++) {
      mock.timers.tick(1000);
      scheduler.afterTick();
      mock.timers.tick(1);
    }
    assert.equal(runs, 1, 'no run before 60 s');
    mock.timers.tick(1000);
    scheduler.afterTick();
    mock.timers.tick(1);
    assert.equal(runs, 2, 'a run at 60 s');

    mock.timers.tick(5000);
    scheduler.markDirty();
    scheduler.markDirty();
    mock.timers.tick(1);
    assert.equal(runs, 3, 'one run right after a command, coalesced');
    assert.ok(engine.getState().forecast, 'published in the state');
  } finally {
    mock.timers.reset();
  }
});

test('T20/R10: an over-budget run skips the next scheduled run once', () => {
  mock.timers.enable({ apis: ['setImmediate', 'Date'], now: 1_000_000 });
  try {
    const engine = new PalmaTrafficEngine(false, { now: fixedNow });
    let runs = 0;
    const scheduler = new ForecastScheduler({
      engine,
      log: () => {},
      run: (e) => {
        runs++;
        const r = stubRun(e);
        r.forecast.wallMs = runs === 1 ? 1500 : 10;
        return r;
      },
    });
    scheduler.afterTick();
    mock.timers.tick(1);
    mock.timers.tick(60_000);
    scheduler.afterTick();
    mock.timers.tick(1);
    assert.equal(runs, 1, 'skipped after the slow run');
    mock.timers.tick(60_000);
    scheduler.afterTick();
    mock.timers.tick(1);
    assert.equal(runs, 2);
  } finally {
    mock.timers.reset();
  }
});

test('T20/R10: a panel command through the server refreshes the forecast immediately', async () => {
  const srv = await start({ forecast: true });
  try {
    assert.equal(srv.engine.getState().forecast, undefined);
    const panel = srv.engine.getState().panels[0];
    const res = await call(srv.base, 'POST', `/api/panels/${panel.id}`, { diversionPct: 10 });
    assert.equal(res.status, 200);
    const deadline = Date.now() + 5000;
    while (!srv.engine.getState().forecast && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(srv.engine.getState().forecast, 'forecast produced after the command');
    // Reads and pause/speed controls do not mark it dirty.
    const created = srv.engine.getState().forecast!.createdAtIso;
    srv.engine.step(5);
    await call(srv.base, 'POST', '/api/sim/control', { paused: false });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(srv.engine.getState().forecast!.createdAtIso, created);
  } finally {
    await srv.close();
  }
});
