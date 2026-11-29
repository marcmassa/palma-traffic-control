import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { needsControlToken } from '../../client/src/net/controlAuth.js';
import { createServer } from '../index.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';

async function start(opts: { controlToken?: string; googleSyncCooldownSec?: number }) {
  const srv = createServer({ engine: new PalmaTrafficEngine(false, { seed: 1 }), env: {}, ...opts });
  await new Promise<void>((r) => srv.http.listen(0, r));
  const base = `http://127.0.0.1:${(srv.http.address() as AddressInfo).port}`;
  return { srv, base };
}

test('without a control token (default, even if .env sets CONTROL_TOKEN), control endpoints behave as before', async () => {
  const { srv, base } = await start({});
  try {
    const res = await fetch(`${base}/api/optimize`, { method: 'POST' });
    assert.equal(res.status, 200);
  } finally {
    await srv.close();
  }
});

test('with CONTROL_TOKEN, state-changing calls need the bearer token and leave state unchanged otherwise', async () => {
  const { srv, base } = await start({ controlToken: 's3cret' });
  try {
    const before = await (await fetch(`${base}/api/state`)).json();
    const denied = await fetch(`${base}/api/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'adaptive' }),
    });
    assert.equal(denied.status, 401);
    const wrong = await fetch(`${base}/api/optimize`, { method: 'POST', headers: { Authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);
    const after = await (await fetch(`${base}/api/state`)).json();
    assert.equal(after.mode, before.mode);

    const ok = await fetch(`${base}/api/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer s3cret' },
      body: JSON.stringify({ mode: 'adaptive' }),
    });
    assert.equal(ok.status, 200);
    // Reads and the public citizen API stay open.
    assert.equal((await fetch(`${base}/api/state`)).status, 200);
    assert.equal((await fetch(`${base}/api/citizen/state`)).status, 200);
  } finally {
    await srv.close();
  }
});

test('Google sync cooldown answers 429 with Retry-After on the second call', async () => {
  const { srv, base } = await start({ googleSyncCooldownSec: 300 });
  try {
    const first = await fetch(`${base}/api/google-traffic-sync`, { method: 'POST' });
    assert.notEqual(first.status, 429); // 400: no key configured, but the slot is used
    const second = await fetch(`${base}/api/google-traffic-sync`, { method: 'POST' });
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers.get('retry-after')) > 0);
  } finally {
    await srv.close();
  }
});

test('client adds the token only to same-origin state-changing non-citizen API calls', () => {
  const origin = 'https://proxffic.example';
  assert.equal(needsControlToken('/api/optimize', 'POST', origin), true);
  assert.equal(needsControlToken('/api/state', 'GET', origin), false);
  assert.equal(needsControlToken('/api/citizen/push-subscriptions', 'POST', origin), false);
  assert.equal(needsControlToken('https://maps.googleapis.com/api/x', 'POST', origin), false);
});

test('the guard cannot be bypassed by changing the case of the path', async () => {
  const { srv, base } = await start({ controlToken: 's3cret' });
  try {
    for (const path of ['/API/mode', '/Api/mode', '/api/MODE']) {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'adaptive' }),
      });
      assert.equal(res.status, 401, path);
    }
    const paused = await fetch(`${base}/Api/sim/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(paused.status, 401);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.paused, false);
    assert.notEqual(state.mode, 'adaptive');
  } finally {
    await srv.close();
  }
});
