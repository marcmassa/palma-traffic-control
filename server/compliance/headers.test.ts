/** FEAT-010 T28 — HTTPS, HSTS, CSP from the provider register, nosniff (R18). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { buildCsp, cspHosts, HSTS_VALUE, securityHeaders } from './headers.js';
import { domainCovered, PROVIDERS } from './registers.js';

test('T28/R18: production responses carry HSTS, a register-built CSP and nosniff; plain HTTP is redirected', async () => {
  const srv = createServer({ engine: new PalmaTrafficEngine(false, { seed: 1 }), env: {}, production: true });
  await new Promise<void>((r) => srv.http.listen(0, r));
  const base = `http://127.0.0.1:${(srv.http.address() as AddressInfo).port}`;
  try {
    for (const url of ['/api/health', '/api/state', '/api/citizen/state', '/api/nope']) {
      const res = await fetch(`${base}${url}`, { headers: { 'X-Forwarded-Proto': 'https' } });
      assert.equal(res.headers.get('strict-transport-security'), HSTS_VALUE, url);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', url);
      // Express's own 404 page keeps an even stricter `default-src 'none'`.
      if (url === '/api/nope') assert.match(res.headers.get('content-security-policy') ?? '', /default-src/);
      else assert.equal(res.headers.get('content-security-policy'), buildCsp('operator'), url);
    }
    const plain = await fetch(`${base}/api/health`, { headers: { 'X-Forwarded-Proto': 'http' }, redirect: 'manual' });
    assert.equal(plain.status, 308);
    assert.match(plain.headers.get('location') ?? '', /^https:\/\//);
  } finally {
    await srv.close();
  }
});

test('T28/R18: the CSP whitelists only registered providers of each page', () => {
  const operatorDomains = PROVIDERS.filter((p) => p.usedBy.includes('operator-page')).flatMap((p) => p.domains);
  const hosts = cspHosts(buildCsp('operator'));
  assert.ok(hosts.length > 0);
  for (const h of hosts) assert.ok(domainCovered(h.replace(/^\*\./, 'x.'), operatorDomains), `${h} is registered`);
  // The citizen page loads nothing from third parties (R10).
  assert.deepEqual(cspHosts(buildCsp('citizen')), []);
  assert.match(buildCsp('citizen'), /default-src 'self'/);
  assert.match(securityHeaders('/ciutada/')['Content-Security-Policy'], /script-src 'self';/);
});

test('T28/R18: vercel.json serves the static pages with the same headers', () => {
  const vercel = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../vercel.json'), 'utf8')) as {
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };
  const get = (source: string, key: string) =>
    vercel.headers.find((h) => h.source === source)?.headers.find((x) => x.key === key)?.value;
  assert.equal(get('/((?!ciutada).*)', 'Content-Security-Policy'), buildCsp('operator'));
  assert.equal(get('/ciutada(.*)', 'Content-Security-Policy'), buildCsp('citizen'));
  for (const source of ['/((?!ciutada).*)', '/ciutada(.*)']) {
    assert.equal(get(source, 'Strict-Transport-Security'), HSTS_VALUE);
    assert.equal(get(source, 'X-Content-Type-Options'), 'nosniff');
  }
});

test('R18: the operator connect-src allows data: and blob: as the Maps JS CSP guide documents; the citizen one does not', () => {
  const connect = (csp: string) => csp.split('; ').find((d) => d.startsWith('connect-src '))!.split(' ').slice(1);
  const operator = connect(buildCsp('operator'));
  assert.ok(operator.includes('data:') && operator.includes('blob:'), operator.join(' '));
  assert.deepEqual(connect(buildCsp('citizen')), ["'self'"]);
});
