/** FEAT-010 T29, T30 — registers cover the code; drift fails `npm test` (R13, R19, R20). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { PROVIDER_ATTRIBUTIONS } from '../../shared/compliance.js';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import {
  appRoutes,
  controlEndpointDrift,
  personalFields,
  PERSONAL_DATA_SOURCES,
  sourceFiles,
  unregisteredDomains,
  unregisteredPersonalFields,
} from './drift.js';
import { PERSONAL_DATA_FIELDS, PROCESSING_ACTIVITIES, PROVIDERS } from './registers.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('T29/R19/R20: every external domain in the code is in the provider register', () => {
  const files = sourceFiles(ROOT);
  assert.ok(files.some((f) => f.file === 'server/providers/tomtom.ts'), 'scans the providers');
  assert.ok(files.some((f) => f.file === 'client/src/components/GoogleMapsView.tsx'), 'scans the client');
  assert.deepEqual(unregisteredDomains(files), []);
});

test('T29/R19/R20: every personal-data field in the wire contract and stores is in the record of processing', () => {
  const found = PERSONAL_DATA_SOURCES.flatMap((f) => personalFields(f, read(f)));
  assert.ok(found.some((f) => f.type === 'ScheduledPlan' && f.field === 'operator'));
  assert.deepEqual(unregisteredPersonalFields(found), []);
  // …and each register field still exists and points to a declared activity.
  const activities = new Set(PROCESSING_ACTIVITIES.map((a) => a.id));
  for (const f of PERSONAL_DATA_FIELDS) {
    assert.ok(activities.has(f.activity), `${f.field}: activity ${f.activity}`);
    assert.ok(found.some((x) => x.file === f.file && x.type === f.type && x.field === f.field), `${f.type}.${f.field} declared`);
  }
});

test('T29/R20: every control endpoint of the server has a role and an audit rule', () => {
  const srv = createServer({ engine: new PalmaTrafficEngine(false, { seed: 1 }), env: {} });
  try {
    assert.deepEqual(controlEndpointDrift(appRoutes(srv.app)), []);
  } finally {
    void srv.close();
  }
});

test('T29/R13/R19: the legal documents mirror the registers', () => {
  const providersDoc = read('docs/legal/proveedores.md');
  for (const p of PROVIDERS) {
    assert.ok(providersDoc.includes(`\`${p.id}\``), `proveedores.md lists ${p.id}`);
    for (const d of p.domains) assert.ok(providersDoc.includes(d), `proveedores.md lists ${d}`);
  }
  const record = read('docs/legal/registro-actividades.md');
  for (const a of PROCESSING_ACTIVITIES) assert.ok(record.includes(`\`${a.id}\``), `registro lists ${a.id}`);
  for (const f of PERSONAL_DATA_FIELDS) assert.ok(record.includes(f.field), `registro lists ${f.field}`);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/legal/autorizaciones.md')));
  for (const p of PROVIDERS.filter((x) => x.attribution)) {
    assert.ok(Object.values(PROVIDER_ATTRIBUTIONS).some((a) => a.attribution === p.attribution), `${p.id} attribution`);
  }
});

test('T30/R20: an unregistered domain fails the drift check', () => {
  const files = [{ file: 'client/src/new.ts', text: "fetch('https://tracker.example-analytics.io/collect')" }];
  assert.deepEqual(unregisteredDomains(files), [{ file: 'client/src/new.ts', host: 'tracker.example-analytics.io' }]);
});

test('T30/R20: a new personal-data field in shared/types.ts fails the drift check', () => {
  const source = `${read('shared/types.ts')}\nexport interface CitizenProfile {\n  email: string;\n  phoneNumber?: string;\n}\n`;
  const missing = unregisteredPersonalFields(personalFields('shared/types.ts', source));
  assert.deepEqual(missing.map((m) => `${m.type}.${m.field}`), ['CitizenProfile.email', 'CitizenProfile.phoneNumber']);
});

test('T30/R20: a new control endpoint without register entry or audit rule fails the drift check', () => {
  const app = express();
  app.post('/api/signals/:id/override', (_req, res) => res.end());
  app.post('/api/mode', (_req, res) => res.end());
  const problems = controlEndpointDrift(appRoutes(app));
  assert.ok(problems.some((p) => p.startsWith('POST /api/signals/:id/override')), problems.join('\n'));
  const noRule = controlEndpointDrift(
    [{ method: 'POST', path: '/api/mode' }],
    [{ method: 'POST', path: '/api/mode', minRole: 'operator', action: 'signal.unaudited' }]
  );
  assert.deepEqual(noRule, ['POST /api/mode: acción signal.unaudited sin regla de auditoría']);
});

test('D10-2/R12: /api/citizen/state omits Google-derived load and travel time for Google-fed links', async () => {
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  const [googleLink, tomtomLink] = engine.getState().segments;
  engine.applyLiveFactors([
    { linkId: googleLink.id, source: 'fused', speedRatio: 0.4, confidence: 1, disputed: false, sources: ['google', 'here'] },
    { linkId: tomtomLink.id, source: 'fused', speedRatio: 0.6, confidence: 1, disputed: false, sources: ['tomtom'] },
  ]);
  const srv = createServer({ engine, env: {} });
  await new Promise<void>((r) => srv.http.listen(0, r));
  try {
    const { port } = srv.http.address() as { port: number };
    const state = (await (await fetch(`http://127.0.0.1:${port}/api/citizen/state`)).json()) as {
      segments: Array<Record<string, unknown>>;
    };
    const g = state.segments.find((s) => s.id === googleLink.id)!;
    assert.equal(g.googleRestricted, true);
    assert.ok(!('currentLoadPct' in g), 'no Google-derived load');
    assert.ok(!('travelTimeSec' in g), 'no Google-derived travel time');
    const t = state.segments.find((s) => s.id === tomtomLink.id)!;
    assert.ok(!('googleRestricted' in t));
    assert.equal(typeof t.currentLoadPct, 'number', 'other providers may be shown');
    assert.equal(typeof t.travelTimeSec, 'number');
  } finally {
    await srv.close();
  }
});
