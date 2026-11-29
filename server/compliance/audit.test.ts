/** FEAT-010 T17, T18 — audit chain integrity and retention (R4, R5, R6). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AuditLog, hashRecord, type AuditInput } from './audit.js';

const rec = (i: number, atIso = `2026-11-${String(10 + (i % 15)).padStart(2, '0')}T10:00:00.000Z`): AuditInput => ({
  atIso,
  actor: { kind: 'operator', id: `operator-${i}`, role: 'operator' },
  action: 'signal.timing',
  params: { params: { id: `n${i}` }, body: { phaseDurations: { p0: 30 + i } } },
  previous: { greens: { p0: 30 } },
  reason: 'test',
});

test('R4: records are chained by SHA-256 to the previous one', () => {
  const log = new AuditLog();
  const a = log.append(rec(1));
  const b = log.append(rec(2));
  assert.equal(a.seq, 1);
  assert.equal(a.prevHash, '0'.repeat(64));
  assert.equal(b.prevHash, a.hash);
  const { hash, ...rest } = b;
  assert.equal(hashRecord(rest), hash);
  assert.deepEqual(log.verify(), { ok: true });
});

test('T17/R5: altering a record is detected at that record', () => {
  const log = new AuditLog();
  for (let i = 1; i <= 5; i++) log.append(rec(i));
  const records = (log as unknown as { records: Array<{ previous: unknown; actor: unknown }> }).records;
  records[2].previous = { greens: { p0: 99 } };
  assert.deepEqual(log.verify(), { ok: false, brokenAt: 3 });
});

test('T17/R5: removing a record is detected at the first missing position', () => {
  const log = new AuditLog();
  for (let i = 1; i <= 5; i++) log.append(rec(i));
  (log as unknown as { records: unknown[] }).records.splice(1, 1);
  assert.deepEqual(log.verify(), { ok: false, brokenAt: 2 });
});

test('T17/R5: tampering with the JSONL file is detected after reload', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxffic-audit-'));
  const file = path.join(dir, 'audit.jsonl');
  try {
    const log = new AuditLog({ filePath: file });
    for (let i = 1; i <= 4; i++) log.append(rec(i));
    assert.deepEqual(new AuditLog({ filePath: file }).verify(), { ok: true });
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    lines[1] = lines[1].replace('operator-2', 'operator-X');
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    assert.deepEqual(new AuditLog({ filePath: file }).verify(), { ok: false, brokenAt: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T18/R6: retention pseudonymises old operator ids, keeps actions, and the chain still verifies', () => {
  const log = new AuditLog();
  log.append(rec(1, '2023-05-01T10:00:00.000Z'));
  log.append(rec(2, '2024-01-01T10:00:00.000Z'));
  log.append(rec(3, '2026-11-01T10:00:00.000Z'));
  const changed = log.applyRetention(new Date('2026-11-28T00:00:00Z'), 2);
  assert.equal(changed, 2);
  const all = log.list();
  assert.deepEqual(
    all.slice(0, 3).map((r) => (r.actor.kind === 'operator' ? r.actor.id : r.actor.kind)),
    ['redacted', 'redacted', 'operator-3']
  );
  assert.equal(all[0].action, 'signal.timing', 'the action is kept');
  assert.deepEqual(all[0].previous, { greens: { p0: 30 } });
  assert.equal(all.at(-1)?.action, 'audit.retention');
  assert.deepEqual(log.verify(), { ok: true });
  assert.equal(log.applyRetention(new Date('2026-11-28T00:00:00Z'), 2), 0, 'idempotent');
});

test('R6: the memory cap re-anchors the chain so it still verifies', () => {
  const log = new AuditLog({ maxRecords: 3 });
  for (let i = 1; i <= 6; i++) log.append(rec(i));
  assert.equal(log.size, 3);
  assert.equal(log.list()[0].seq, 4);
  assert.deepEqual(log.verify(), { ok: true });
});
