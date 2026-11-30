import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  buildAdvisoryNotification,
  buildAppleMapsUrl,
  buildGoogleMapsUrl,
  findNewAdvisories,
  isNotifiable,
  overallTrafficStatus,
  pointAlongPath,
} from '../shared/citizen.js';
import type { AdvisoryRoute, CitizenAdvisory } from '../shared/types.js';
import { type CreateServerOptions, createServer, type ProxfficServer } from './index.js';
import { PalmaTrafficEngine } from './trafficEngine.js';
import {
  buildVapidAuthorization,
  isAllowedPushEndpoint,
  loadVapidConfig,
  PushSubscriptionStore,
  sendPushWakeups,
} from './webPush.js';

const PANEL_ID = 'pmv-ma13-marratxi';

function fixedClock(startMs = Date.UTC(2026, 0, 15, 8, 0, 0)) {
  let nowMs = startMs;
  return {
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

function diversions(engine: PalmaTrafficEngine): CitizenAdvisory[] {
  return engine.getState().advisories.filter((a) => a.kind === 'diversion');
}

test('no diversion advisory exists until a panel diverts traffic', () => {
  const engine = new PalmaTrafficEngine(false, fixedClock().now);
  assert.deepEqual(diversions(engine), []);
});

test('operator diversion raises an advisory with road, alternative and a route along the alternative', () => {
  const clock = fixedClock();
  const engine = new PalmaTrafficEngine(false, clock.now);
  engine.updatePanel(PANEL_ID, { diversionPct: 40 });

  const state = engine.getState();
  const [advisory] = diversions(engine);
  const panel = state.panels.find((p) => p.id === PANEL_ID)!;
  const primary = state.segments.find((s) => s.id === panel.primarySegmentId)!;
  const alternative = state.segments.find((s) => s.id === panel.alternativeSegmentId)!;

  assert.equal(diversions(engine).length, 1);
  assert.equal(advisory.trigger, 'operator');
  assert.equal(advisory.since, '2026-01-15T08:00:00.000Z');
  assert.equal(advisory.affectedRoad, 'Ma-13 → Aragó');
  assert.equal(advisory.alternativeRoad, panel.alternativeLabel);
  assert.ok(!advisory.title.includes('(PM-') && !advisory.detail.includes('(PM-'));
  assert.equal(advisory.diversionPct, 40);
  assert.equal(advisory.panelMessage, panel.activeMessage);
  assert.equal(advisory.severity, 'critical');
  assert.ok(advisory.detail.includes('centro de control'));
  assert.ok(Number.isInteger(advisory.estimatedSavingMin) && advisory.estimatedSavingMin! >= 0);

  const route = advisory.route!;
  assert.deepEqual(route.origin, { lat: panel.lat, lng: panel.lng });
  assert.deepEqual(route.destination, primary.path[primary.path.length - 1]);
  assert.ok(route.waypoints.length >= 1 && route.waypoints.length <= 2);
  assert.deepEqual(route.waypoints[0], pointAlongPath(alternative.path, 0.5));
});

test('advisory id and since stay stable while the diversion lasts, even if its percentage changes', () => {
  const clock = fixedClock();
  const engine = new PalmaTrafficEngine(false, clock.now);
  engine.updatePanel(PANEL_ID, { diversionPct: 20 });
  const first = diversions(engine)[0];

  clock.advance(60_000);
  for (let i = 0; i < 30; i++) engine.step(1);
  engine.updatePanel(PANEL_ID, { diversionPct: 55 });
  const later = diversions(engine)[0];

  assert.equal(later.id, first.id);
  assert.equal(later.since, first.since);
  assert.equal(first.severity, 'warning');
  assert.equal(later.diversionPct, 55);
});

test('advisory disappears when the diversion ends and a new activation gets a new id', () => {
  const clock = fixedClock();
  const engine = new PalmaTrafficEngine(false, clock.now);
  engine.updatePanel(PANEL_ID, { diversionPct: 40 });
  const first = diversions(engine)[0];

  engine.updatePanel(PANEL_ID, { diversionPct: 0 });
  assert.deepEqual(diversions(engine), []);

  clock.advance(5_000);
  engine.updatePanel(PANEL_ID, { diversionPct: 40 });
  const second = diversions(engine)[0];
  assert.notEqual(second.id, first.id);
  assert.equal(second.since, '2026-01-15T08:00:05.000Z');
});

test('auto overflow marks its diversions as automatic', () => {
  const engine = new PalmaTrafficEngine(false, fixedClock().now);
  // FEAT-002 Q1 calibration: the centre needs a few minutes of peak demand to congest.
  for (let i = 0; i < 10; i++) engine.step(60);
  engine.autoOverflowPanels();
  const state = engine.getState();
  const active = state.panels.filter((p) => p.diversionPct > 0);
  const list = diversions(engine);

  assert.ok(active.length >= 1);
  assert.equal(list.length, active.length);
  assert.ok(list.every((a) => a.trigger === 'auto' && a.detail.includes('sistema automático')));
});

test('auto-balance taking over an operator diversion switches the trigger to automatic', () => {
  const engine = new PalmaTrafficEngine(false, fixedClock().now);
  engine.updatePanel(PANEL_ID, { diversionPct: 5, autoBalance: true });
  const before = diversions(engine)[0];
  assert.equal(before.trigger, 'operator');

  const target = engine.getState().panels.find((p) => p.id === PANEL_ID)!.recommendedDiversionPct;
  assert.notEqual(target, 5, 'the scenario must give auto-balance something to change');
  engine.step(1);
  const after = diversions(engine);
  if (after.length > 0) {
    assert.equal(after[0].trigger, 'auto');
    assert.equal(after[0].id, before.id);
  } else {
    assert.equal(engine.getState().panels.find((p) => p.id === PANEL_ID)!.diversionPct, 0);
  }
});

test('same inputs and clock produce identical advisories', () => {
  const run = () => {
    const engine = new PalmaTrafficEngine(false, fixedClock().now);
    engine.optimizeBottlenecks();
    for (let i = 0; i < 25; i++) engine.step(1);
    return engine.getState().advisories;
  };
  assert.deepEqual(run(), run());
});

test('operator side: a real Google jam raises a live-jam advisory that clears with the next clean sync (never sent to citizens, see 2026-11-29 c)', () => {
  const engine = new PalmaTrafficEngine(false, fixedClock().now);
  const seg = engine.getState().segments[0];
  const live = (speed: 'TRAFFIC_JAM' | 'NORMAL') => ({
    [seg.id]: {
      delayFactor: 1.6,
      path: seg.path,
      spans: [{ speed, path: seg.path }],
      liveDurationSec: 600,
      staticDurationSec: 300,
      distanceMeters: 4000,
    },
  });

  engine.applyGoogleLiveData(live('TRAFFIC_JAM'));
  const jams = engine.getState().advisories.filter((a) => a.kind === 'live-jam');
  assert.equal(jams.length, 1);
  assert.equal(jams[0].affectedSegmentId, seg.id);
  assert.ok(jams[0].detail.includes('5 min'));

  engine.applyGoogleLiveData(live('NORMAL'));
  assert.equal(engine.getState().advisories.filter((a) => a.kind === 'live-jam').length, 0);
});

test('bottleneck advisories only cover nodes that are bottlenecks', () => {
  const engine = new PalmaTrafficEngine(false, fixedClock().now);
  for (let i = 0; i < 60; i++) engine.step(1);
  const state = engine.getState();
  const bottleneckNames = new Set(state.intersections.filter((n) => n.isBottleneck).map((n) => n.name));
  for (const advisory of state.advisories.filter((a) => a.kind === 'bottleneck')) {
    assert.ok(bottleneckNames.has(advisory.affectedRoad));
    assert.equal(advisory.route, undefined);
  }
});

const ROUTE: AdvisoryRoute = {
  origin: { lat: 39.616, lng: 2.719 },
  destination: { lat: 39.5844, lng: 2.6682 },
  waypoints: [
    { lat: 39.6, lng: 2.73 },
    { lat: 39.5525, lng: 2.731 },
  ],
};

test('Google Maps link navigates by car through the waypoints from the current position', () => {
  const url = new URL(buildGoogleMapsUrl(ROUTE));
  assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(url.searchParams.get('api'), '1');
  assert.equal(url.searchParams.get('origin'), null);
  assert.equal(url.searchParams.get('destination'), '39.58440,2.66820');
  assert.equal(url.searchParams.get('waypoints'), '39.60000,2.73000|39.55250,2.73100');
  assert.equal(url.searchParams.get('travelmode'), 'driving');
  assert.equal(url.searchParams.get('dir_action'), 'navigate');
  assert.ok(!url.search.includes('|'), 'the pipe separator is percent-encoded');
});

test('Google Maps link can start from the advisory origin', () => {
  const url = new URL(buildGoogleMapsUrl(ROUTE, { fromCurrentLocation: false }));
  assert.equal(url.searchParams.get('origin'), '39.61600,2.71900');
});

test('Apple Maps link uses the unified directions URL with one waypoint parameter per stop', () => {
  const url = new URL(buildAppleMapsUrl(ROUTE));
  assert.equal(url.origin + url.pathname, 'https://maps.apple.com/directions');
  assert.equal(url.searchParams.get('source'), null);
  assert.equal(url.searchParams.get('destination'), '39.58440,2.66820');
  assert.deepEqual(url.searchParams.getAll('waypoint'), ['39.60000,2.73000', '39.55250,2.73100']);
  assert.equal(url.searchParams.get('mode'), 'driving');

  const withSource = new URL(buildAppleMapsUrl(ROUTE, { fromCurrentLocation: false }));
  assert.equal(withSource.searchParams.get('source'), '39.61600,2.71900');
});

test('links without waypoints omit the waypoint parameters', () => {
  const direct = { ...ROUTE, waypoints: [] };
  assert.equal(new URL(buildGoogleMapsUrl(direct)).searchParams.get('waypoints'), null);
  assert.deepEqual(new URL(buildAppleMapsUrl(direct)).searchParams.getAll('waypoint'), []);
});

test('pointAlongPath interpolates by distance and clamps the fraction', () => {
  const path = [
    { lat: 39.5, lng: 2.6 },
    { lat: 39.6, lng: 2.6 },
    { lat: 39.7, lng: 2.6 },
  ];
  assert.deepEqual(pointAlongPath(path, 0.25), { lat: 39.55, lng: 2.6 });
  assert.deepEqual(pointAlongPath(path, 0), path[0]);
  assert.deepEqual(pointAlongPath(path, 7), path[2]);
  assert.deepEqual(pointAlongPath([path[0]], 0.5), path[0]);
});

test('findNewAdvisories returns only unseen advisories and notifications carry the deep link', () => {
  const engine = new PalmaTrafficEngine(false, fixedClock().now);
  const seen = new Set(engine.getState().advisories.map((a) => a.id));
  engine.updatePanel(PANEL_ID, { diversionPct: 40 });

  const fresh = findNewAdvisories(seen, engine.getState().advisories);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].kind, 'diversion');
  assert.ok(isNotifiable(fresh[0]));
  assert.deepEqual(findNewAdvisories(new Set([...seen, fresh[0].id]), engine.getState().advisories), []);

  const notification = buildAdvisoryNotification(fresh[0]);
  assert.equal(notification.tag, fresh[0].id);
  assert.equal(notification.url, `/ciutada/?aviso=${encodeURIComponent(fresh[0].id)}`);
  assert.equal(notification.googleMapsUrl, buildGoogleMapsUrl(fresh[0].route!));
  assert.equal(notification.appleMapsUrl, buildAppleMapsUrl(fresh[0].route!));
});

test('overall status follows network saturation', () => {
  const base = { activeBottlenecks: 0, avgWaitSeconds: 20 };
  assert.equal(overallTrafficStatus({ ...base, networkSaturationPct: 40 }).level, 'fluid');
  assert.equal(overallTrafficStatus({ ...base, networkSaturationPct: 60 }).level, 'dense');
  const congested = overallTrafficStatus({ ...base, networkSaturationPct: 80, activeBottlenecks: 3 });
  assert.equal(congested.level, 'congested');
  assert.ok(congested.summary.includes('3 puntos de retención'));
});

function testVapidEnv() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url'),
  ]);
  return {
    verifyKey: publicKey,
    env: {
      VAPID_PUBLIC_KEY: point.toString('base64url'),
      VAPID_PRIVATE_KEY: privateKey.export({ format: 'jwk' }).d!,
      VAPID_SUBJECT: 'mailto:test@example.com',
    },
  };
}

test('web push stays disabled without valid VAPID keys', () => {
  assert.equal(loadVapidConfig({}), null);
  assert.equal(loadVapidConfig({ VAPID_PUBLIC_KEY: 'abc', VAPID_PRIVATE_KEY: 'def' }), null);
});

test('VAPID authorization is an ES256 token for the push service origin', () => {
  const { env, verifyKey } = testVapidEnv();
  const config = loadVapidConfig(env)!;
  const nowMs = Date.UTC(2026, 0, 15, 8, 0, 0);
  const header = buildVapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', config, nowMs);

  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!;
  assert.ok(match);
  const [, head, claims, signature, key] = match;
  assert.equal(key, env.VAPID_PUBLIC_KEY);
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), {
    aud: 'https://fcm.googleapis.com',
    exp: nowMs / 1000 + 12 * 60 * 60,
    sub: 'mailto:test@example.com',
  });
  assert.ok(
    crypto.verify(
      'sha256',
      Buffer.from(`${head}.${claims}`),
      { key: verifyKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    )
  );
});

test('only known push services over https are accepted as subscription endpoints', () => {
  assert.ok(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(isAllowedPushEndpoint('https://web.push.apple.com/abc'));
  assert.ok(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'));
  assert.ok(!isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(!isAllowedPushEndpoint('https://localhost:3001/api/state'));
  assert.ok(!isAllowedPushEndpoint('https://evil-fcm.googleapis.com.example.com/x'));
  assert.ok(!isAllowedPushEndpoint('https://evilpush.apple.com.example/x'));
  assert.ok(!isAllowedPushEndpoint(undefined));
});

test('push wake-ups reach every subscriber and drop expired subscriptions', async () => {
  const config = loadVapidConfig(testVapidEnv().env)!;
  const store = new PushSubscriptionStore();
  store.add('https://fcm.googleapis.com/fcm/send/alive');
  store.add('https://fcm.googleapis.com/fcm/send/gone');
  store.add('https://fcm.googleapis.com/fcm/send/alive');
  assert.equal(store.size, 2);

  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(null, { status: String(url).endsWith('gone') ? 410 : 201 });
  }) as typeof fetch;

  const result = await sendPushWakeups(store, config, fakeFetch);
  assert.deepEqual(result, { sent: 1, removed: 1 });
  assert.deepEqual(store.list(), ['https://fcm.googleapis.com/fcm/send/alive']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, undefined);
  assert.match((calls[0].init.headers as Record<string, string>).Authorization, /^vapid t=/);
});

test('FEAT-004: a plan-controlled panel advises the route the applied plan advertises, not its fixed alternative', async () => {
  const { twoPanelSeed } = await import('./routing/testNetworks.js');
  const engine = new PalmaTrafficEngine(false, { now: fixedClock().now, network: twoPanelSeed(false) });
  for (let t = 0; t < 300; t++) engine.step(1);
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });
  const plan = engine.createPlan('x-t');
  assert.equal(engine.applyPlan(plan.id), 'ok');
  engine.step(1);

  const state = engine.getState();
  const setting = plan.settings.find((s) => s.panelId === 'pmv-s1')!;
  const route = plan.alternatives.find((r) => r.id === setting.advertisedRouteId)!;
  const panel = state.panels.find((p) => p.id === 'pmv-s1')!;
  const advisory = state.advisories.find((a) => a.kind === 'diversion' && a.panelId === 'pmv-s1');
  assert.ok(advisory, 'the plan diversion raises an advisory');
  assert.notEqual(route.name, panel.alternativeLabel, 'the plan route differs from the fixed alternative');
  assert.equal(advisory.alternativeRoad, route.name);
  assert.ok(route.linkIds.includes(advisory.alternativeSegmentId!), 'alternative segment is on the advertised route');
  assert.equal(advisory.panelMessage, setting.message);
  // The navigation route ends where the advertised route ends and passes along it.
  const segs = new Map(state.segments.map((s) => [s.id, s]));
  const last = segs.get(route.linkIds[route.linkIds.length - 1])!;
  const end = last.path[last.path.length - 1];
  assert.ok(Math.abs(advisory.route!.destination.lat - end.lat) < 1e-4 && Math.abs(advisory.route!.destination.lng - end.lng) < 1e-4);
  const routePoints = route.linkIds.flatMap((id) => segs.get(id)!.path);
  const wp = advisory.route!.waypoints[0];
  const minLat = Math.min(...routePoints.map((p) => p.lat)) - 1e-4;
  const maxLat = Math.max(...routePoints.map((p) => p.lat)) + 1e-4;
  const minLng = Math.min(...routePoints.map((p) => p.lng)) - 1e-4;
  const maxLng = Math.max(...routePoints.map((p) => p.lng)) + 1e-4;
  assert.ok(wp.lat >= minLat && wp.lat <= maxLat && wp.lng >= minLng && wp.lng <= maxLng, 'waypoint lies on the advertised route');

  // Reverting the plan brings back the panel's own alternative.
  assert.equal(engine.revertPlan(plan.id), 'ok');
  engine.updatePanel('pmv-s1', { diversionPct: 30 });
  const after = engine.getState().advisories.find((a) => a.kind === 'diversion' && a.panelId === 'pmv-s1')!;
  assert.equal(after.alternativeRoad, panel.alternativeLabel);
});

// ── FEAT-010 R12/R13, human decision 2026-11-29 (c): citizen advisories from the simulation twin ──

const TWIN_NOW = () => Date.parse('2026-11-29T08:00:00Z');

/** Google live data: a jam on the first link and a heavy delay on every link (operator side only). */
function applyGoogleJam(engine: PalmaTrafficEngine): string {
  const segments = engine.getState().segments;
  const jammed = segments[0];
  engine.applyGoogleLiveData({
    [jammed.id]: {
      delayFactor: 2.5,
      path: jammed.path,
      spans: [{ speed: 'TRAFFIC_JAM', path: jammed.path }],
      liveDurationSec: 900,
      staticDurationSec: 300,
      distanceMeters: 4000,
    },
  });
  engine.applyGoogleDelayFactors(Object.fromEntries(segments.map((s) => [s.id, 2.5])));
  return jammed.id;
}

/** The same operator commands and steps on any engine. */
function driveCitizenScenario(engine: PalmaTrafficEngine): void {
  for (let i = 0; i < 240; i++) engine.step(1);
  engine.updatePanel(PANEL_ID, { diversionPct: 40 });
  for (let i = 0; i < 30; i++) engine.step(1);
}

interface CitizenServer {
  base: string;
  run(fn: () => void): void;
  srv: ProxfficServer;
}

async function withCitizenServer<T>(
  engine: PalmaTrafficEngine,
  fn: (ctx: CitizenServer) => Promise<T>,
  extra: Partial<CreateServerOptions> = {}
): Promise<T> {
  const srv = createServer({ engine, env: {}, ...extra });
  await new Promise<void>((r) => srv.http.listen(0, r));
  try {
    const { port } = srv.http.address() as { port: number };
    return await fn({ base: `http://127.0.0.1:${port}`, run: (f) => srv.gateway.run({ kind: 'system' }, f), srv });
  } finally {
    await srv.close();
  }
}

type CitizenPayload = { advisories: CitizenAdvisory[]; attributions?: string[] };

test('R12 (2026-11-29 c): with a Google jam the operator gets a live-jam advisory, the citizen payload none, and its advisories equal a twin without Google', async () => {
  const live = new PalmaTrafficEngine(false, { seed: 7, now: TWIN_NOW });
  const reference = new PalmaTrafficEngine(false, { seed: 7, now: TWIN_NOW });
  await withCitizenServer(live, async ({ base, run }) => {
    const jammedId = applyGoogleJam(live);
    run(() => driveCitizenScenario(live));
    driveCitizenScenario(reference);

    const operator = (await (await fetch(`${base}/api/state`)).json()) as { advisories: CitizenAdvisory[] };
    assert.ok(
      operator.advisories.some((a) => a.kind === 'live-jam' && a.affectedSegmentId === jammedId),
      'operator side unchanged: the Google jam is advised there'
    );

    const state = (await (await fetch(`${base}/api/citizen/state`)).json()) as CitizenPayload;
    const feed = (await (await fetch(`${base}/api/citizen`)).json()) as CitizenPayload & {
      notifications: Array<{ body: string; title: string }>;
    };
    for (const advisories of [state.advisories, feed.advisories]) {
      assert.ok(!advisories.some((a) => a.kind === 'live-jam'), 'no live-jam advisory for citizens');
      assert.ok(!advisories.some((a) => /google/i.test(`${a.title} ${a.detail}`)), 'no Google text');
    }
    assert.ok(!feed.notifications.some((n) => /google/i.test(`${n.title} ${n.body}`)));

    const expected = reference.getState().advisories;
    const byKind = (list: CitizenAdvisory[], kind: CitizenAdvisory['kind']) => list.filter((a) => a.kind === kind);
    assert.ok(byKind(expected, 'diversion').length === 1, 'the scenario raises a diversion');
    assert.deepEqual(byKind(state.advisories, 'bottleneck'), byKind(expected, 'bottleneck'), 'bottlenecks = no-Google twin');
    assert.deepEqual(byKind(state.advisories, 'diversion'), byKind(expected, 'diversion'), 'diversions = no-Google twin');
    assert.deepEqual(feed.advisories, state.advisories);
  });
});

test('R12/R13 (2026-11-29 c): a confirmed TomTom incident is a citizen advisory with attribution; unconfirmed, operator or Google incidents are not', async () => {
  const engine = new PalmaTrafficEngine(false, { seed: 7, now: TWIN_NOW });
  const links = engine.getState().segments.map((s) => s.id);
  await withCitizenServer(engine, async ({ base, run }) => {
    const observedAt = TWIN_NOW();
    run(() =>
      engine.setIncidentSuggestions([
        { source: 'tomtom', externalId: 't1', linkId: links[1], type: 'closure', capacityFactor: 0, description: 'x', observedAt },
        { source: 'dgt', externalId: 'd1', linkId: links[2], type: 'capacity', capacityFactor: 0.5, description: 'y', observedAt },
        { source: 'google', externalId: 'g1', linkId: links[3], type: 'closure', capacityFactor: 0, description: 'z', observedAt },
      ])
    );
    const suggestions = engine.getIncidentSuggestions();
    const idFor = (source: string) => suggestions.find((s) => s.source === source)!.id;
    run(() => {
      engine.confirmIncidentSuggestion(idFor('tomtom'));
      engine.confirmIncidentSuggestion(idFor('google'));
      engine.createIncident({ linkId: links[4], type: 'closure', capacityFactor: 0 });
    });

    const state = (await (await fetch(`${base}/api/citizen/state`)).json()) as CitizenPayload;
    const incidents = state.advisories.filter((a) => a.kind === 'incident');
    assert.equal(incidents.length, 1, 'only the confirmed non-Google provider incident');
    const [incident] = incidents;
    assert.equal(incident.source, 'tomtom');
    assert.equal(incident.affectedSegmentId, links[1]);
    assert.ok(incident.detail.includes('© TomTom'), 'R13: provider attribution in the advisory');
    assert.ok(!/google/i.test(`${incident.title} ${incident.detail}`));
    assert.ok(state.attributions?.includes('tomtom'), 'R13: attribution listed in the payload');
    assert.ok(!state.advisories.some((a) => a.affectedSegmentId === links[2] || a.affectedSegmentId === links[3]));
    assert.ok(isNotifiable(incident));

    // The DGT suggestion becomes an advisory once the operator confirms it.
    run(() => engine.confirmIncidentSuggestion(idFor('dgt')));
    const after = (await (await fetch(`${base}/api/citizen`)).json()) as CitizenPayload & { notifications: unknown[] };
    const dgt = after.advisories.find((a) => a.kind === 'incident' && a.source === 'dgt');
    assert.ok(dgt && dgt.detail.includes('Dirección General de Tráfico'));
    assert.equal(after.notifications.length, after.advisories.filter(isNotifiable).length);
  });
});

test('R12 (2026-11-29 c): push wake-ups fire only on citizen (twin) advisories, not on a Google live jam', async () => {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = kp.privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const env = { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: jwk.d! };
  let wakeups = 0;
  const pushFetch = (async () => {
    wakeups++;
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
  const settle = () => new Promise((r) => setTimeout(r, 20));

  const engine = new PalmaTrafficEngine(false, { seed: 7, now: TWIN_NOW });
  await withCitizenServer(
    engine,
    async ({ base, run, srv }) => {
      const res = await fetch(`${base}/api/citizen/push-subscriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/twin', keys: { p256dh: 'pk', auth: 'au' } }),
      });
      assert.equal(res.status, 201);

      applyGoogleJam(engine);
      assert.ok(engine.getState().advisories.some((a) => a.kind === 'live-jam'), 'operator sees the jam');
      srv.broadcastState();
      await settle();
      assert.equal(wakeups, 0, 'a Google jam never wakes citizen subscribers');

      run(() => engine.updatePanel(PANEL_ID, { diversionPct: 40 }));
      srv.broadcastState();
      await settle();
      assert.equal(wakeups, 1, 'a twin diversion wakes them once');

      srv.broadcastState();
      await settle();
      assert.equal(wakeups, 1, 'the same advisory does not wake them again');
    },
    { env, pushFetch }
  );
});
