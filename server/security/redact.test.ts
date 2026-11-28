import assert from 'node:assert/strict';
import test from 'node:test';
import { createRedactor, REDACTED, redactDeep, secretsFromEnv } from './redact.js';

test('T15/R3 redactor removes configured keys, encoded keys and credential URL params', () => {
  const key = 'AIzaSyFAKE+key/123';
  const r = createRedactor(secretsFromEnv({ GOOGLE_MAPS_API_KEY: key, PORT: '3001', TOMTOM_API_KEY: '' }));
  const text = `fail ${key} url https://a.test/x?point=1&key=${encodeURIComponent(key)}&apiKey=other123 X-Goog-Api-Key: zzz999`;
  const out = r(text);
  assert.ok(!out.includes(key) && !out.includes(encodeURIComponent(key)) && !out.includes('other123') && !out.includes('zzz999'), out);
  assert.ok(out.includes(REDACTED));
  assert.equal(r('PORT 3001 ok'), 'PORT 3001 ok');
  const deep = redactDeep({ events: [{ text: `k=${key}` }], n: 1 }, r);
  assert.ok(!JSON.stringify(deep).includes(key));
  assert.equal(deep.n, 1);
});
