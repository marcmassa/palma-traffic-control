/**
 * FEAT-009 compliance amendment (2026-11-30), T28–T31, T33, T34 (R17–R22):
 * pseudonymised pleasure craft, in-memory retention, provider register and
 * attribution, citizen payload, arrival-triggered planning and the audit trail.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import type { CitizenArrival } from '../../shared/types.js';
import { buildCsp } from '../compliance/headers.js';
import { personalFields, PERSONAL_DATA_SOURCES, sourceFiles, unregisteredPersonalFields } from '../compliance/drift.js';
import { PERSONAL_DATA_FIELDS, PROCESSING_ACTIVITIES, PROVIDERS } from '../compliance/registers.js';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import type { AisProvider, AisProviderHandlers } from './aisProvider.js';
import { position, sample, shipStatic, T0 } from './fixtures/messages.js';
import { PortMonitor } from './monitor.js';
import { PORTS } from './ports.js';
import { ARRIVAL_RETENTION_MS, DailyPseudonyms, PSEUDONYM_PREFIX } from './privacy.js';
import { MaritimeStore } from './store.js';
import { decodeAisStream } from './decode.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DAY = 86_400_000;
const PLEASURE_MMSI = '224987650';
const PLEASURE_NAME = 'MARIA DEL MAR';
const FERRY_MMSI = '224123450';
const PALMA = PORTS.find((p) => p.id === 'palma')!;

/** A provider whose messages the test pushes by hand (no socket at all). */
class StubProvider implements AisProvider {
  readonly id = 'stub';
  handlers?: AisProviderHandlers;
  start(h: AisProviderHandlers): void {
    this.handlers = h;
  }
  stop(): void {}
  status() {
    return { status: 'ok' as const, connected: true };
  }
  push(msg: unknown): void {
    this.handlers?.onMessage(msg);
  }
}

function captureConsole(): { lines: string[]; restore(): void } {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of ['log', 'warn', 'error', 'info'] as const) console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  return { lines, restore: () => Object.assign(console, saved) };
}

/** Pushes a pleasure craft and a ferry heading to Palma (ETA ≈ 17 min at 15 kn, ≈ 65 min at 4 kn). */
function pushTraffic(p: StubProvider, now: number, ferrySogKn = 15): void {
  for (const m of [sample('pleasureStatic'), sample('pleasureName')]) p.push(m);
  p.push(position({ mmsi: Number(PLEASURE_MMSI), lat: 39.53, lng: 2.62, sog: 5, cog: 90, atMs: now, classB: true, name: PLEASURE_NAME }));
  p.push(shipStatic({ mmsi: Number(FERRY_MMSI), type: 60, lengthM: 186, name: 'CIUTAT DE PALMA', destination: 'PALMA', atMs: now }));
  p.push(position({ mmsi: Number(FERRY_MMSI), ...PALMA.route[0], sog: ferrySogKn, cog: 320, atMs: now, name: 'CIUTAT DE PALMA' }));
}

test('T28/R17: pseudonyms are stable within a day and change across days', () => {
  const p = new DailyPseudonyms();
  const morning = Date.UTC(2026, 5, 17, 5, 0); // 07:00 Madrid
  const night = Date.UTC(2026, 5, 17, 21, 59); // 23:59 Madrid
  const nextDay = Date.UTC(2026, 5, 17, 22, 1); // 00:01 Madrid, next day
  const a = p.pseudonym(PLEASURE_MMSI, morning);
  assert.match(a, new RegExp(`^${PSEUDONYM_PREFIX}[0-9a-f]{12}$`));
  assert.equal(p.pseudonym(PLEASURE_MMSI, night), a, 'same local day');
  assert.notEqual(p.pseudonym('224987651', morning), a, 'different vessels differ');
  const b = p.pseudonym(PLEASURE_MMSI, nextDay);
  assert.notEqual(b, a, 'rotated at local midnight');
  assert.ok(!a.includes(PLEASURE_MMSI) && !b.includes(PLEASURE_MMSI));
  // Another process (another random daily key) cannot reproduce them.
  assert.notEqual(new DailyPseudonyms().pseudonym(PLEASURE_MMSI, morning), a);
});

test('T28/R17: pleasure craft are stored under a pseudonym without name; commercial vessels keep MMSI and name', () => {
  const store = new MaritimeStore();
  const apply = (m: unknown, now = T0) => {
    const d = decodeAisStream(m, now);
    if (d.ok) for (const r of d.reports) store.apply(r, now);
  };
  // Position first (type unknown → pseudonymised), static data later.
  apply(sample('pleasurePosition'));
  apply(sample('pleasureStatic'));
  apply(sample('pleasureName'));
  apply(sample('ferryPosition'));
  apply(sample('ferryStatic'));
  const vessels = store.vessels();
  const pleasure = vessels.find((v) => v.type === 'pleasure')!;
  assert.ok(pleasure.mmsi.startsWith(PSEUDONYM_PREFIX));
  assert.equal(pleasure.name, undefined);
  const ferry = vessels.find((v) => v.type === 'ferry')!;
  assert.equal(ferry.mmsi, FERRY_MMSI, 'moved from its pseudonym to the public MMSI once known as a ferry');
  assert.equal(ferry.name, 'CIUTAT DE PALMA');
  assert.equal(vessels.length, 2, 'no stale pseudonymous copy of the ferry');
  const json = JSON.stringify(vessels);
  assert.ok(!json.includes(PLEASURE_MMSI) && !json.includes(PLEASURE_NAME));
});

test('T28/T33/R17/R22: no pleasure-craft identifier in logs, audit or any API response; maritime actions audited without vessel ids', async () => {
  const con = captureConsole();
  const provider = new StubProvider();
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  engine.setClock('2026-06-17T08:00:00');
  const srv = createServer({ engine, env: {}, aisProvider: provider, maritime: true });
  try {
    await new Promise<void>((r) => srv.http.listen(0, r));
    const { port } = srv.http.address() as AddressInfo;
    pushTraffic(provider, Date.now());
    const state = srv.maritime.evaluate();
    assert.equal(state.source, 'ais');
    const exp = state.expected.find((e) => e.portId === 'palma' && e.source === 'ais');
    assert.ok(exp?.surgeIds?.length, 'ferry ETA < 90 min created surges');

    // R22: the arrival-triggered evaluation is audited when the planner finishes.
    const deadline = Date.now() + 20_000;
    while (!srv.audit.list({ limit: 1000 }).some((r) => r.action === 'maritime.plan-candidates') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const records = srv.audit.list({ limit: 1000 }).filter((r) => r.actor.kind === 'maritime');
    const actions = new Set(records.map((r) => r.action));
    for (const a of ['maritime.surge', 'maritime.forecast-request', 'maritime.signal-prep', 'maritime.plan-candidates']) {
      assert.ok(actions.has(a), `${a} audited as maritime (${[...actions].join(', ')})`);
    }
    for (const r of records) {
      const params = r.params as { portId?: string; etaIso?: string };
      assert.equal(params.portId, 'palma', `${r.action}: port`);
      assert.match(String(params.etaIso), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, `${r.action}: ETA`);
    }
    // R21 via the server: the planner lists the arrival group for the exits.
    assert.ok(srv.planner.getGroups().some((g) => g.arrival?.portId === 'palma' && PALMA.exitNodeIds.includes(g.bottleneckNodeId)));

    const auditJson = JSON.stringify(srv.audit.list({ limit: 1000 }));
    const bodies = [
      await (await fetch(`http://127.0.0.1:${port}/api/state`)).text(),
      await (await fetch(`http://127.0.0.1:${port}/api/citizen/state`)).text(),
      await (await fetch(`http://127.0.0.1:${port}/api/calendar`)).text(),
      await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        ws.once('message', (d) => {
          resolve(String(d));
          ws.close();
        });
        ws.once('error', reject);
      }),
    ];
    assert.ok(bodies[0].includes(PSEUDONYM_PREFIX), 'the pleasure craft is on the operator map, pseudonymised');
    for (const text of [...bodies, ...con.lines, auditJson]) {
      assert.ok(!text.includes(PLEASURE_MMSI), `pleasure MMSI leaked: ${text.slice(0, 120)}`);
      assert.ok(!text.includes(PLEASURE_NAME), `pleasure name leaked: ${text.slice(0, 120)}`);
    }
    assert.ok(!auditJson.includes(FERRY_MMSI) && !auditJson.includes('CIUTAT DE PALMA'), 'audit has no vessel identifiers at all');
  } finally {
    con.restore();
    await srv.close();
  }
});

test('T29/R18: positions only in memory, no persistence in the maritime layer, arrivals kept at most 30 days', () => {
  const dir = path.join(ROOT, 'server/maritime');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.endsWith('.test.ts'))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/from 'node:fs'|from 'fs'|writeFile|appendFile|createWriteStream|localStorage|indexedDB/.test(text), `${f}: no persistence`);
  }
  const storeApi = Object.getOwnPropertyNames(MaritimeStore.prototype);
  assert.ok(!storeApi.some((n) => /save|persist|export|dump|track|history/i.test(n)), storeApi.join(','));

  const monitor = new PortMonitor();
  const arrival = { portId: 'palma' as const, vesselKind: 'ferry' as const, label: 'Ferry', atIso: '2026-06-17T08:00:00+02:00', source: 'ais' as const };
  monitor.recordArrival(arrival, T0);
  monitor.pruneArrivals(T0 + 29 * DAY);
  assert.equal(monitor.recordedArrivals().length, 1, 'kept at 29 days');
  monitor.pruneArrivals(T0 + ARRIVAL_RETENTION_MS + 1);
  assert.equal(monitor.recordedArrivals().length, 0, 'dropped after 30 days');
  assert.equal(ARRIVAL_RETENTION_MS, 30 * DAY);
});

test('T30/R19: provider register, record of processing, drift coverage, server-only connection', () => {
  const p = PROVIDERS.find((x) => x.id === 'aisstream');
  assert.ok(p, 'aisstream.io in the provider register');
  assert.deepEqual(p.usedBy, ['server'], 'connected only from the server');
  assert.ok(p.domains.includes('stream.aisstream.io'));
  assert.equal(p.attribution, 'Datos AIS: aisstream.io');
  assert.equal(p.personalData, true);
  assert.equal(p.csp, undefined, 'no browser CSP source');
  for (const kind of ['operator', 'citizen'] as const) assert.ok(!buildCsp(kind).includes('aisstream'), `${kind} CSP`);
  assert.ok(PROCESSING_ACTIVITIES.some((a) => a.id === 'maritime-ais'));
  assert.ok(PERSONAL_DATA_FIELDS.some((f) => f.type === 'Vessel' && f.field === 'mmsi' && f.activity === 'maritime-ais'));
  // Drift: the maritime sources are scanned and their personal-data fields are registered.
  assert.ok(PERSONAL_DATA_SOURCES.includes('server/maritime/decode.ts'));
  const found = PERSONAL_DATA_SOURCES.flatMap((f) => personalFields(f, fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.ok(found.some((f) => f.file === 'server/maritime/decode.ts' && f.field === 'mmsi'));
  assert.deepEqual(unregisteredPersonalFields(found), []);
  // A new vessel identifier field without registration fails the drift check.
  const extra = personalFields('shared/types.ts', 'export interface VesselX {\n  callsign: string;\n  imo: number;\n}\n');
  assert.equal(unregisteredPersonalFields(extra).length, 2);
  // No browser code opens the AIS stream.
  const client = sourceFiles(ROOT).filter((f) => f.file.startsWith('client/'));
  for (const f of client) assert.ok(!/stream\.aisstream\.io|wss:\/\//.test(f.text), `${f.file} connects to AIS`);
  const docs = fs.readFileSync(path.join(ROOT, 'docs/legal/proveedores.md'), 'utf8');
  assert.ok(docs.includes('`aisstream`') && docs.includes('stream.aisstream.io'));
  assert.ok(fs.readFileSync(path.join(ROOT, 'docs/legal/registro-actividades.md'), 'utf8').includes('`maritime-ais`'));
});

test('T31/R20/R19: the citizen payload has only expected ferry/cruise arrivals at Palma and Alcúdia, with AIS attribution', async () => {
  const provider = new StubProvider();
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  engine.setClock('2026-06-17T02:00:00');
  const srv = createServer({ engine, env: {}, aisProvider: provider, maritime: true });
  try {
    await new Promise<void>((r) => srv.http.listen(0, r));
    const { port } = srv.http.address() as AddressInfo;
    // ETA ≈ 65 min: surge and forecast, no signal preparation (keeps this test light).
    pushTraffic(provider, Date.now(), 4);
    // A cargo ship heading to Palma must not appear.
    provider.push(shipStatic({ mmsi: 247000555, type: 70, lengthM: 190, name: 'CARGO ONE', destination: 'PALMA', atMs: Date.now() }));
    provider.push(position({ mmsi: 247000555, ...PALMA.route[1], sog: 12, cog: 320, atMs: Date.now() }));
    srv.maritime.evaluate();
    const body = (await (await fetch(`http://127.0.0.1:${port}/api/citizen/state`)).json()) as {
      arrivals: CitizenArrival[];
      attributions: string[];
    };
    assert.equal(body.arrivals.length, 1, JSON.stringify(body.arrivals));
    const a = body.arrivals[0];
    assert.deepEqual(Object.keys(a).sort(), ['etaIso', 'expectedVehicles', 'impact', 'portId', 'portName', 'roads', 'vesselKind']);
    assert.equal(a.portId, 'palma');
    assert.equal(a.vesselKind, 'ferry');
    assert.deepEqual(a.roads, PALMA.roadNames);
    assert.ok(['low', 'moderate', 'high'].includes(a.impact));
    assert.ok(body.attributions.includes('aisstream'), 'AIS attribution on the citizen page');
    const text = JSON.stringify(body);
    for (const id of [PLEASURE_MMSI, PLEASURE_NAME, '247000555', 'CARGO ONE', FERRY_MMSI, PSEUDONYM_PREFIX, '"lat"', '"lng"']) {
      if (id === '"lat"' || id === '"lng"') {
        // Corridor geometry has lat/lng; no arrival does.
        assert.ok(!JSON.stringify(body.arrivals).includes(id), `arrivals carry ${id}`);
      } else assert.ok(!text.includes(id), `citizen payload carries ${id}`);
    }
  } finally {
    await srv.close();
  }
  // Scheduled fallback: arrivals too, but no AIS attribution.
  const engine2 = new PalmaTrafficEngine(false, { seed: 1 });
  engine2.setClock('2026-06-17T05:45:00');
  const srv2 = createServer({ engine: engine2, env: {} });
  try {
    await new Promise<void>((r) => srv2.http.listen(0, r));
    const { port } = srv2.http.address() as AddressInfo;
    srv2.maritime.evaluate();
    const body = (await (await fetch(`http://127.0.0.1:${port}/api/citizen/state`)).json()) as { arrivals: CitizenArrival[]; attributions: string[] };
    assert.ok(body.arrivals.some((x) => x.portId === 'palma' && x.etaIso.includes('T06:30')));
    assert.ok(body.arrivals.every((x) => x.portId === 'palma' || x.portId === 'alcudia'));
    assert.ok(!body.attributions.includes('aisstream'));
  } finally {
    await srv2.close();
  }
});

test('R16: the server has no endpoint that sends anything to vessels or beacons', () => {
  const srv = createServer({ engine: new PalmaTrafficEngine(false, { seed: 1 }), env: {} });
  try {
    const stack = (srv.app as unknown as { _router: { stack: Array<{ route?: { path: string } }> } })._router.stack;
    const paths = stack.filter((l) => l.route).map((l) => String(l.route!.path));
    assert.ok(!paths.some((p) => /vessel|ship|aton|ais|maritime|beacon/i.test(p)), paths.join(','));
  } finally {
    void srv.close();
  }
});
