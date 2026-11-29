/** FEAT-010 R12, human decision 2026-11-29 (b): citizen KPIs come from the simulation only. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { LinkLiveFactor } from '../../shared/types.js';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { MIRRORED_METHODS, NOT_MIRRORED_METHODS, trackSimulationOnlyKpis } from './simulationKpis.js';

const NOW = () => Date.parse('2026-11-29T08:00:00Z');
const STEPS = 240;

function kpiSubset(engine: PalmaTrafficEngine) {
  const { activeBottlenecks, avgWaitSeconds, networkSaturationPct } = engine.getState().kpis;
  return { activeBottlenecks, avgWaitSeconds, networkSaturationPct };
}

/** Google-fed fused factors that slow every link to a crawl (delay factor 2.5). */
function googleFactors(engine: PalmaTrafficEngine): LinkLiveFactor[] {
  return engine.getState().segments.map((s) => ({
    linkId: s.id,
    source: 'fused' as const,
    speedRatio: 0.2,
    confidence: 1,
    disputed: false,
    sources: ['google'],
  }));
}

/** The same operator commands and steps on any engine. */
function drive(engine: PalmaTrafficEngine, steps: number): void {
  const [first] = engine.getState().segments;
  engine.setMode('adaptive');
  engine.createIncident({ linkId: first.id, type: 'capacity', capacityFactor: 0.5 });
  for (let i = 0; i < steps; i++) engine.step(1);
}

type Run = (fn: () => void) => void;

async function withServer<T>(engine: PalmaTrafficEngine, fn: (base: string, run: Run) => Promise<T>): Promise<T> {
  const srv = createServer({ engine, env: {} });
  await new Promise<void>((r) => srv.http.listen(0, r));
  try {
    const { port } = srv.http.address() as { port: number };
    return await fn(`http://127.0.0.1:${port}`, (f) => srv.gateway.run({ kind: 'system' }, f));
  } finally {
    await srv.close();
  }
}

test('R12 (2026-11-29 b): with a Google live factor, /api/citizen/state KPIs equal a twin engine without it and differ from /api/state', async () => {
  const live = new PalmaTrafficEngine(false, { seed: 7, now: NOW });
  const reference = new PalmaTrafficEngine(false, { seed: 7, now: NOW });
  live.applyLiveFactors(googleFactors(live)); // before the server: the twin must start without it
  await withServer(live, async (base, run) => {
    live.applyGoogleDelayFactors(Object.fromEntries(live.getState().segments.map((s) => [s.id, 2.5])));
    run(() => drive(live, STEPS));
    drive(reference, STEPS);
    live.applyLiveFactors(googleFactors(live)); // a fresh fusion right before the read

    const citizen = (await (await fetch(`${base}/api/citizen/state`)).json()) as {
      kpis: Record<string, number>;
      kpiSource?: string;
    };
    const operator = (await (await fetch(`${base}/api/state`)).json()) as { kpis: Record<string, number> };
    const operatorSubset = {
      activeBottlenecks: operator.kpis.activeBottlenecks,
      avgWaitSeconds: operator.kpis.avgWaitSeconds,
      networkSaturationPct: operator.kpis.networkSaturationPct,
    };
    assert.equal(citizen.kpiSource, 'simulation');
    assert.deepEqual(citizen.kpis, kpiSubset(reference), 'citizen = simulation without the live factor');
    assert.notDeepEqual(operatorSubset, citizen.kpis, 'the operator keeps the fused values');
    assert.deepEqual(operatorSubset, kpiSubset(live), 'operator behaviour unchanged');
  });
});

test('R12 (2026-11-29 b): no Google-derived number reaches the citizen payload', async () => {
  const withGoogle = new PalmaTrafficEngine(false, { seed: 3, now: NOW });
  const without = new PalmaTrafficEngine(false, { seed: 3, now: NOW });
  const read = (base: string) =>
    fetch(`${base}/api/citizen/state`).then((r) => r.json()) as Promise<{
      kpis: Record<string, number>;
      segments: Array<Record<string, unknown>>;
    }>;
  const a = await withServer(withGoogle, async (base, run) => {
    withGoogle.applyLiveFactors(googleFactors(withGoogle));
    run(() => drive(withGoogle, STEPS));
    return read(base);
  });
  const b = await withServer(without, async (base, run) => {
    run(() => drive(without, STEPS));
    return read(base);
  });
  // Every network figure is the no-Google one.
  assert.deepEqual(Object.keys(a.kpis).sort(), ['activeBottlenecks', 'avgWaitSeconds', 'networkSaturationPct']);
  assert.deepEqual(a.kpis, b.kpis);
  // Every link is Google-fed here: none carries a load or a time.
  assert.equal(a.segments.length, b.segments.length);
  for (const seg of a.segments) {
    assert.equal(seg.googleRestricted, true, String(seg.id));
    const numbers = Object.entries(seg).filter(([k, v]) => k !== 'path' && typeof v === 'number');
    assert.deepEqual(numbers, [], `${String(seg.id)} carries no Google-derived number`);
  }
});

test('R12: the twin mirrors dynamics commands (planner mode too), never live factors, and clones do not drive it', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 5, now: NOW });
  const { twin } = trackSimulationOnlyKpis(engine);
  assert.equal(trackSimulationOnlyKpis(engine).twin, twin, 'idempotent');
  const panel = engine.getState().panels[0];
  engine.asPlanner(() => engine.updatePanel(panel.id, { diversionPct: 20, autoBalance: false }));
  const twinPanel = twin.getState().panels.find((p) => p.id === panel.id)!;
  assert.equal(twinPanel.diversionPct, 20);
  assert.equal(twin.lastManualChange(`panel:${panel.id}`), undefined, 'planner change, not an operator one');
  engine.setMetering(engine.getOrigins()[0].id, 3);
  assert.deepEqual(twin.getMetering(), engine.getMetering());
  const surge = engine.addSurge({
    type: 'custom',
    originIds: [engine.getOrigins()[0].id],
    multiplier: 1.5,
    startIso: '2026-11-29T09:00:00',
    endIso: '2026-11-29T10:00:00',
  });
  assert.equal(twin.getCalendar().length, engine.getCalendar().length);
  assert.ok(engine.removeSurge(surge.id));
  assert.equal(twin.getCalendar().length, engine.getCalendar().length, 'surge ids are mapped');

  engine.applyLiveFactors(googleFactors(engine));
  assert.equal(twin.getLiveFactors()?.bySegmentId[engine.getState().segments[0].id], undefined);

  engine.step(3);
  const tick = twin.getState().tick;
  assert.equal(tick, engine.getState().tick);
  const forecast = engine.clone({ events: false, history: false });
  forecast.step(30);
  forecast.setMode('adaptive');
  assert.equal(twin.getState().tick, tick, 'a clone never steps the twin');
  assert.equal(twin.getState().mode, engine.getState().mode);
});

test('R12: every public engine method is classified as mirrored or not (new commands must choose)', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '../trafficEngine.ts'), 'utf8');
  const methods = [...source.matchAll(/^ {2}public (\w+)\s*[<(]/gm)].map((m) => m[1]);
  const known = new Set<string>([...MIRRORED_METHODS, ...NOT_MIRRORED_METHODS]);
  const unclassified = methods.filter((m) => !known.has(m));
  assert.deepEqual(unclassified, [], 'add them to MIRRORED_METHODS or NOT_MIRRORED_METHODS in simulationKpis.ts');
});
