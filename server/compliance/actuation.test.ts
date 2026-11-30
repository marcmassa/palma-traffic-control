/** FEAT-010 T14 — advisory-only boundary and authorised actuation (R1, R2). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { ActuationGateway, ActuationRefusedError, authorisationProblems, type Authorisation } from './actuation.js';
import { AuditLog } from './audit.js';

const VALID: Authorisation = {
  authority: 'Ajuntament de Palma',
  deviceIds: ['n1', 'n2'],
  resolutionRef: 'RES-TEST-1',
  validFrom: '2026-01-01',
  validTo: '2027-01-01',
};
const NOW = () => new Date('2026-11-28T10:00:00Z');

function hardware(id = 'controller') {
  const received: string[] = [];
  return { target: { id, requiresAuthorisation: true, apply: (a: { action: string }) => void received.push(a.action) }, received };
}

test('T14/R2: a target needing authorisation is refused without a valid one, and the reason is logged', () => {
  const logs: string[] = [];
  const gw = new ActuationGateway({ audit: new AuditLog(), now: NOW, log: (m) => logs.push(m) });
  assert.throws(() => gw.register(hardware().target), ActuationRefusedError);
  assert.throws(() => gw.register(hardware().target, { ...VALID, validTo: '2026-02-01' }), /validez/);
  assert.throws(() => gw.register(hardware().target, { ...VALID, deviceIds: [] }), /dispositivos/);
  assert.throws(() => gw.register(hardware().target, { ...VALID, resolutionRef: ' ' }), /resolución/);
  assert.throws(
    () => gw.register(hardware().target, { ...VALID, authority: 'Empresa X' as Authorisation['authority'] }),
    /autoridad/
  );
  assert.deepEqual(authorisationProblems(VALID, NOW()), []);

  const started = gw.startConnectors([hardware('a').target], []);
  assert.deepEqual(started, []);
  assert.match(logs.join('\n'), /Conector "a" rechazado: sin autorización/);
  assert.deepEqual(gw.targetIds(), ['simulation']);
});

test('T14/R1: actions run on the simulation; an authorised connector only gets devices in its scope', () => {
  const gw = new ActuationGateway({ audit: new AuditLog(), now: NOW });
  const hw = hardware();
  gw.register(hw.target, VALID);
  let simRuns = 0;
  const actor = { kind: 'system' } as const;
  gw.apply({ action: 'in-scope', params: {}, reason: 't', deviceIds: ['n1'], execute: () => simRuns++ }, actor);
  gw.apply({ action: 'out-of-scope', params: {}, reason: 't', deviceIds: ['n9'], execute: () => simRuns++ }, actor);
  gw.apply({ action: 'no-devices', params: {}, reason: 't', execute: () => simRuns++ }, actor);
  assert.equal(simRuns, 3);
  assert.deepEqual(hw.received, ['in-scope']);
});

test('T14/R1: the live engine cannot change a control setting outside the gateway (strict), REST can', async () => {
  const engine = new PalmaTrafficEngine(false, { seed: 1 });
  const srv = createServer({ engine, env: {}, strictActuation: true });
  try {
    assert.throws(() => engine.setMode('adaptive'), ActuationRefusedError);
    assert.equal(engine.getState().mode, 'manual', 'refused before any change');
    // Clones (forecasts, plan evaluation) are not the live engine.
    assert.doesNotThrow(() => engine.clone().setMode('adaptive'));
    assert.equal(srv.gateway.unmediated, 1, 'the direct call was detected');
    await new Promise<void>((r) => srv.http.listen(0, r));
    const port = (srv.http.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'adaptive' }),
    });
    assert.equal(res.status, 200);
    assert.equal(engine.getState().mode, 'adaptive');
    assert.equal(srv.gateway.unmediated, 1, 'the REST command was mediated');
  } finally {
    await srv.close();
  }
});

test('T14/R1: engine control mutators are called only from gateway-mediated modules', () => {
  const MUTATORS = /\.(setMode|updateIntersectionTiming|updatePanel|triggerBottleneckFlush|optimizeBottlenecks|autoOverflowPanels|applyPlan|revertPlan|setMetering)\(/;
  // REST handlers run inside commandAudit's context; the applier inside gateway.run / REST contexts;
  // the engine calls itself; stress/scripts drive their own throw-away engines.
  const ALLOWED = new Set([
    'server/trafficEngine.ts',
    'server/index.ts',
    'server/routing/http.ts',
    'server/planner/applier.ts',
  ]);
  const root = path.resolve(import.meta.dirname, '../..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'stress' && entry.name !== 'fixtures') walk(full);
        continue;
      }
      if (!entry.name.endsWith('.ts') || /\.test\.ts$|testkit\.ts$|testNetworks\.ts$/.test(entry.name)) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (ALLOWED.has(rel)) continue;
      const text = fs.readFileSync(full, 'utf8');
      text.split('\n').forEach((line, i) => {
        if (MUTATORS.test(line) && !line.trim().startsWith('*') && !line.trim().startsWith('//')) offenders.push(`${rel}:${i + 1}`);
      });
    }
  };
  walk(path.join(root, 'server'));
  assert.deepEqual(offenders, []);
});

test('D10-4/R2: ACTUATION_AUTHORISATIONS is read and every entry is validated and logged at startup; invalid ones are refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxffic-auth-'));
  const file = path.join(dir, 'authorisations.json');
  const farFuture = { ...VALID, resolutionRef: 'RES-OK', validFrom: '2020-01-01', validTo: '2099-01-01' };
  fs.writeFileSync(file, JSON.stringify([farFuture, { ...VALID, resolutionRef: 'RES-EXPIRED', validTo: '2021-01-01', validFrom: '2020-01-01' }, { authority: 'Empresa X' }]));
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  try {
    const srv = createServer({ engine: new PalmaTrafficEngine(false, { seed: 1 }), env: { ACTUATION_AUTHORISATIONS: file } });
    try {
      const text = logs.join('\n');
      assert.match(text, /Autorización 1 \(RES-OK\) válida/);
      assert.match(text, /Autorización 2 \(RES-EXPIRED\) rechazada: autorización fuera de su periodo de validez/);
      assert.match(text, /Autorización 3 rechazada: autoridad competente desconocida[^\n]*dispositivos[^\n]*resolución/);
      assert.deepEqual(srv.gateway.validAuthorisations().map((a) => a.resolutionRef), ['RES-OK']);
      assert.deepEqual(srv.gateway.targetIds(), ['simulation'], 'no connector is started');
    } finally {
      await srv.close();
    }
  } finally {
    console.error = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
