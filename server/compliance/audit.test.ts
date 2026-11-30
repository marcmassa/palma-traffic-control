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

test('D10-1/R6: file mode beyond the memory cap keeps every record through retention and a restart, and still verifies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxffic-audit-'));
  const file = path.join(dir, 'audit.jsonl');
  try {
    const log = new AuditLog({ filePath: file, maxRecords: 5 });
    // 6 records older than 2 years, 6 recent ones: more than twice the memory cap.
    for (let i = 1; i <= 6; i++) log.append(rec(i, `2023-0${i}-01T10:00:00.000Z`));
    for (let i = 7; i <= 12; i++) log.append(rec(i, '2026-11-01T10:00:00.000Z'));
    assert.equal(log.size, 12, 'size counts the whole file');
    assert.deepEqual(log.verify(), { ok: true });
    assert.equal(log.list({ afterSeq: 0 })[0].seq, 1, 'old records are read back from the file');

    assert.equal(log.applyRetention(new Date('2026-11-28T00:00:00Z'), 2), 6);
    const lines = () => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const afterRetention = lines();
    assert.equal(afterRetention.length, 13, 'no record deleted: 12 + the retention record');
    assert.deepEqual(afterRetention.map((r) => r.seq), Array.from({ length: 13 }, (_, i) => i + 1));
    assert.deepEqual(
      afterRetention.slice(0, 6).map((r) => r.actor.id),
      Array(6).fill('redacted'),
      'every old actor is pseudonymised, including those outside the memory tail'
    );
    assert.ok(afterRetention.every((r) => r.action), 'actions are kept');
    assert.equal(afterRetention[6].actor.id, 'operator-7');
    assert.equal(afterRetention[12].action, 'audit.retention');
    assert.deepEqual(log.verify(), { ok: true });

    const reloaded = new AuditLog({ filePath: file, maxRecords: 5 });
    assert.deepEqual(reloaded.verify(), { ok: true }, 'verification survives the restart');
    assert.equal(reloaded.size, 13, 'record count preserved');
    assert.equal(reloaded.headSeq, 13);
    assert.equal(reloaded.append(rec(14, '2026-11-28T10:00:00.000Z')).seq, 14);
    assert.deepEqual(new AuditLog({ filePath: file, maxRecords: 5 }).verify(), { ok: true });
    assert.equal(reloaded.applyRetention(new Date('2026-11-28T00:00:00Z'), 2), 0, 'idempotent');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('D10-1/R5: file-mode retention refuses to re-hash a broken chain (it would hide the tampering)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxffic-audit-'));
  const file = path.join(dir, 'audit.jsonl');
  try {
    const log = new AuditLog({ filePath: file, maxRecords: 2 });
    for (let i = 1; i <= 4; i++) log.append(rec(i, '2023-01-01T10:00:00.000Z'));
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    lines[1] = lines[1].replace('"p0":32', '"p0":99');
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const reloaded = new AuditLog({ filePath: file, maxRecords: 2 });
    assert.deepEqual(reloaded.verify(), { ok: false, brokenAt: 2 });
    assert.throws(() => reloaded.applyRetention(new Date('2026-11-28T00:00:00Z'), 2), /rota/);
    assert.deepEqual(reloaded.verify(), { ok: false, brokenAt: 2 }, 'evidence kept');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H10-2/R5: removing the last records of the file is reported after a reload, against the exported head', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxffic-audit-'));
  const file = path.join(dir, 'audit.jsonl');
  try {
    const log = new AuditLog({ filePath: file });
    for (let i = 1; i <= 4; i++) log.append(rec(i));
    const lines: string[] = [];
    const head = log.exportToLog((l) => lines.push(l));
    assert.equal(head?.seq, 4);
    const headLine = lines.find((l) => l.startsWith('[audit-head] '));
    assert.ok(headLine, 'the export logs the head');
    const logged = JSON.parse(headLine.slice('[audit-head] '.length));
    assert.deepEqual(Object.keys(logged).sort(), ['atIso', 'hash', 'seq']);
    assert.equal(logged.hash, log.list().at(-1)?.hash);
    assert.ok(!lines.some((l) => l.startsWith('[audit] ')), 'file mode does not copy the records to the log');
    assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.head.json`, 'utf8')), logged, 'head kept in the side file');

    // Truncate the last two records: the remaining chain is still internally valid.
    const kept = fs.readFileSync(file, 'utf8').trim().split('\n').slice(0, 2);
    fs.writeFileSync(file, `${kept.join('\n')}\n`);
    const reloaded = new AuditLog({ filePath: file });
    assert.deepEqual(reloaded.verify(), { ok: false, brokenAt: 3 }, 'side-file head');
    fs.rmSync(`${file}.head.json`);
    const noSideFile = new AuditLog({ filePath: file });
    assert.deepEqual(noSideFile.verify(), { ok: true }, 'the chain alone cannot see it');
    assert.deepEqual(noSideFile.verifyAgainstHead(logged), { ok: false, brokenAt: 3 }, 'head from the log');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H10-2/R5: a tail truncated and re-written with a recomputed chain is reported at the head seq', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxffic-audit-'));
  const file = path.join(dir, 'audit.jsonl');
  try {
    const log = new AuditLog({ filePath: file });
    for (let i = 1; i <= 4; i++) log.append(rec(i));
    const head = log.exportToLog(() => {})!;
    const kept = fs.readFileSync(file, 'utf8').trim().split('\n').slice(0, 2);
    fs.writeFileSync(file, `${kept.join('\n')}\n`);
    // The attacker also removes the side file and re-appends two other records: a valid chain.
    fs.rmSync(`${file}.head.json`);
    const attacker = new AuditLog({ filePath: file });
    attacker.append(rec(30));
    attacker.append(rec(40));
    const reloaded = new AuditLog({ filePath: file });
    assert.deepEqual(reloaded.verify(), { ok: true }, 'internally valid');
    assert.deepEqual(reloaded.verifyAgainstHead(head), { ok: false, brokenAt: 4 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H10-2: memory mode exports new records and the head; a removed tail is reported; retention keeps it verifying', () => {
  const log = new AuditLog();
  log.append(rec(1, '2023-05-01T10:00:00.000Z'));
  log.append(rec(2, '2026-11-01T10:00:00.000Z'));
  const lines: string[] = [];
  const head = log.exportToLog((l) => lines.push(l))!;
  assert.deepEqual(
    lines.map((l) => l.split(' ')[0]),
    ['[audit]', '[audit]', '[audit-head]']
  );
  assert.equal(log.exportToLog((l) => lines.push(l)), null, 'nothing new: no second head line');
  assert.equal(lines.length, 3);

  log.append(rec(3, '2026-11-02T10:00:00.000Z'));
  lines.length = 0;
  log.exportToLog((l) => lines.push(l));
  assert.deepEqual(lines.map((l) => l.split(' ')[0]), ['[audit]', '[audit-head]'], 'only the new record');

  // Retention re-hashes the chain behind the exported head: still verifies, also against the older head.
  assert.equal(log.applyRetention(new Date('2026-11-28T00:00:00Z'), 2), 1);
  assert.deepEqual(log.verify(), { ok: true });
  assert.deepEqual(log.verifyAgainstHead(head), { ok: true });

  const records = (log as unknown as { records: unknown[] }).records;
  records.splice(-2, 2);
  assert.deepEqual(log.verify(), { ok: false, brokenAt: 3 });
});

test('H10-3: denied attempts use their own capped chain and never evict control records', () => {
  const log = new AuditLog({ maxRecords: 3, maxDenials: 5 });
  log.append(rec(1));
  log.append(rec(2));
  for (let i = 0; i < 20; i++) {
    log.appendDenial({
      atIso: '2026-11-29T10:00:00.000Z',
      actor: { kind: 'anonymous' },
      action: 'denied',
      params: { method: 'POST', path: '/api/mode', status: 401 },
      previous: null,
      reason: 'Credencial ausente o inválida',
    });
  }
  assert.deepEqual(log.list().map((r) => r.seq), [1, 2], 'control records kept');
  assert.equal(log.denials?.size, 5, 'denials capped');
  assert.equal(log.denials?.headSeq, 20, 'the denial chain counts every denial');
  assert.ok(log.denials?.list().every((r) => r.action === 'denied'));
  assert.deepEqual(log.verify(), { ok: true });
  assert.deepEqual(log.denials?.verify(), { ok: true });
  const lines: string[] = [];
  log.exportToLog((l) => lines.push(l));
  assert.ok(lines.some((l) => l.startsWith('[audit:denied-head] ')), 'the denial chain head is exported too');
});
