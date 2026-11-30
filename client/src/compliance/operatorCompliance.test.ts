/** FEAT-010 T15 (R3), T23 (R12), T24 (R13) on the operator page. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { activeAttributions, hasGoogleTraffic, SIMULATION_DISCLOSURE, toNonGoogleSegment } from '../../../shared/compliance';
import type { CorridorSegment, LatLng } from '../../../shared/types';
import { PalmaTrafficEngine } from '../../../server/trafficEngine';
import { createPage } from '../testing/jsdomEnv';
import { operatorAttributionIds } from './operatorAttributions';
import { vectorMapSegments } from './vectorMapData';

const SCHEMATIC: LatLng[] = [{ lat: 39.57, lng: 2.63 }, { lat: 39.58, lng: 2.65 }];
const SNAPPED: LatLng[] = Array.from({ length: 7 }, (_, i) => ({ lat: 39.57 + i * 0.002, lng: 2.63 + (i % 2) * 0.004 }));

const snappedSeg = (id: string, extra: Partial<CorridorSegment> = {}): CorridorSegment =>
  ({
    id,
    name: `Vía ${id}`,
    scope: 'island',
    fromId: 'a',
    toId: 'b',
    fromPhaseIndex: 0,
    toPhaseIndex: 0,
    path: SNAPPED,
    capacityVehPerMin: 30,
    currentLoadPct: 80,
    avgSpeedKmh: 22,
    travelTimeSec: 400,
    freeFlowTimeSec: 200,
    googleDelayFactor: 1.8,
    snappedToRoad: true,
    liveSpans: [{ speed: 'TRAFFIC_JAM', path: SNAPPED.slice(0, 3) }],
    liveDurationSec: 420,
    staticDurationSec: 240,
    liveDistanceMeters: 1500,
    ...extra,
  }) as CorridorSegment;

test('T23/R12: vector map data keeps no Google geometry, spans or times (fixture with snapped segments)', () => {
  const tomtomOnly = snappedSeg('t', { liveSource: 'fused', liveSources: ['tomtom'] });
  const google = snappedSeg('g');
  const out = vectorMapSegments([google, tomtomOnly, snappedSeg('unknown')], new Map([['g', SCHEMATIC], ['t', SCHEMATIC]]));
  assert.deepEqual(out.map((s) => s.id), ['g', 't'], 'a snapped link without schematic geometry is not drawn');
  for (const s of out) {
    assert.deepEqual(s.path, SCHEMATIC);
    assert.equal(s.snappedToRoad, false);
    for (const k of ['liveSpans', 'liveDurationSec', 'staticDurationSec', 'liveDistanceMeters']) assert.ok(!(k in s), k);
  }
  assert.equal(out[0].googleRestricted, true, 'Google-fed link flagged');
  assert.equal(out[1].googleRestricted, false, 'other providers alone may be shown');
  assert.equal(hasGoogleTraffic(snappedSeg('f', { liveSource: 'fused', liveSources: ['google', 'here'] })), true);
  assert.equal(toNonGoogleSegment({ id: 's', path: SCHEMATIC }, undefined).path, SCHEMATIC, 'schematic links untouched');
});

test('T23/R12: PalmaSimulationMap renders no Google-snapped path, no live spans and no Google times', async () => {
  const env = createPage({
    url: 'https://proxffic.test/',
    fetchJson: (url) => (url.endsWith('/api/network/schematic') ? { paths: { g: SCHEMATIC } } : undefined),
  });
  try {
    const React = await import('react');
    (globalThis as Record<string, unknown>).React = React;
    const { createRoot } = await import('react-dom/client');
    const { PalmaSimulationMap } = await import('../components/PalmaSimulationMap');
    const root = createRoot(env.window.document.getElementById('root')!);
    await React.act(async () =>
      root.render(
        React.createElement(PalmaSimulationMap, {
          scope: 'mallorca',
          intersections: [],
          segments: [snappedSeg('g')],
          panels: [],
          selectedId: '',
          selectedPanelId: null,
          onSelectIntersection: () => {},
          onSelectPanel: () => {},
          showCorridors: true,
        })
      )
    );
    for (let i = 0; i < 5; i++) await React.act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    const doc = env.window.document;
    const group = [...doc.querySelectorAll('g')].find((g) => g.querySelector(':scope > title')?.textContent?.includes('Vía g'));
    assert.ok(group, 'the link is drawn once schematic geometry arrives');
    const title = group!.querySelector('title')!.textContent!;
    assert.doesNotMatch(title, /min|carga|km\/h/, 'no Google times or load on the vector map');
    assert.match(title, /Google/);
    for (const p of group!.querySelectorAll('path')) {
      const d = p.getAttribute('d') ?? '';
      if (!d) continue;
      assert.equal((d.match(/L/g) ?? []).length, SCHEMATIC.length - 1, 'schematic geometry (2 points), not the 7-point snapped path');
      assert.notEqual(p.getAttribute('stroke'), '#b91c1c', 'no live span');
    }
    await React.act(async () => root.unmount());
  } finally {
    env.cleanup();
  }
});

test('T24/R13: an attribution is shown for each active provider', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  const state = engine.getState();
  assert.deepEqual(operatorAttributionIds(state, false), [], 'pure simulation: no third-party data');
  const live = {
    ...state,
    googleLiveSegments: 0,
    providers: [
      { id: 'tomtom' as const, status: 'ok' as const, requestsToday: 1, dailyLimit: 10 },
      { id: 'here' as const, status: 'down' as const, requestsToday: 1, dailyLimit: 10 },
    ],
    segments: [{ ...state.segments[0], liveSources: ['dgt'] }],
    weather: { source: 'open-meteo', precipitationMmH: 0, observedAtIso: '2026-11-28T10:00:00Z', raining: false, capacityFactor: 1 },
  };
  const ids = operatorAttributionIds(live, true);
  assert.deepEqual(new Set(ids), new Set(['tomtom', 'dgt', 'open-meteo', 'google']));
  const texts = activeAttributions(ids).map((a) => `${a.attribution} ${a.licence}`);
  assert.ok(texts.some((t) => /Open-Meteo.*CC BY 4\.0/.test(t)));
  assert.ok(texts.some((t) => /TomTom/.test(t)));
  assert.ok(texts.some((t) => /Dirección General de Tráfico/.test(t)));
  assert.ok(texts.some((t) => /Google/.test(t)));
});

test('T15/R3 + T24/R13: the operator page shows the simulation disclosure and attributions (DOM)', async () => {
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  const state = { ...engine.getState(), googleLiveSegments: 2 };
  const env = createPage({
    url: 'https://proxffic.test/',
    fetchJson: (url) => (url.endsWith('/api/state') ? state : undefined),
    beforeScripts: (win) => {
      class FakeSocket {
        static OPEN = 1;
        readyState = 0;
        addEventListener() {}
        removeEventListener() {}
        send() {}
        close() {}
        set onmessage(_f: unknown) {}
        set onclose(_f: unknown) {}
        set onopen(_f: unknown) {}
        set onerror(_f: unknown) {}
      }
      Object.defineProperty(win, 'WebSocket', { value: FakeSocket, configurable: true });
      (globalThis as Record<string, unknown>).WebSocket = FakeSocket;
    },
  });
  try {
    const React = await import('react');
    (globalThis as Record<string, unknown>).React = React;
    const { createRoot } = await import('react-dom/client');
    const { App } = await import('../App');
    const root = createRoot(env.window.document.getElementById('root')!);
    await React.act(async () => root.render(React.createElement(App)));
    for (let i = 0; i < 8; i++) await React.act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    const doc = env.window.document;
    const disclosure = doc.querySelector('[data-compliance="simulation-disclosure"]');
    assert.ok(disclosure, 'disclosure rendered');
    assert.ok(disclosure!.textContent!.includes(SIMULATION_DISCLOSURE.replace(/^Simulación: /, '')));
    assert.ok(doc.querySelector('[data-compliance="attributions"] [data-provider="google"]'), 'Google attribution after a live sync');
    assert.ok(doc.querySelector('a[href="/legal/privacidad.html"]'));
    await React.act(async () => root.unmount());
  } finally {
    env.cleanup();
  }
});
