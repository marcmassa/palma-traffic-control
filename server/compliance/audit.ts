import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * FEAT-010 R4–R6: append-only, SHA-256 hash-chained audit trail of control actions.
 *
 * - `append` links every record to the previous one: `hash = sha256(canonicalJSON(record without hash))`.
 * - `verify` recomputes the chain and reports the first broken record (R5).
 * - `applyRetention` pseudonymises the actors of records older than the retention
 *   period (actions kept), re-hashes the chain and appends a `retention` record that
 *   names the old and new head hashes, so the trail still verifies (R6).
 *
 * Storage: a JSONL file at `AUDIT_LOG_PATH` (one record per line, appended), or memory
 * (Vercel: stateless functions cannot keep a file; records are exported to the log).
 */

export type Role = 'viewer' | 'operator' | 'supervisor';

export type Actor =
  | { kind: 'operator'; id: string; role: Role }
  | { kind: 'autopilot' }
  | { kind: 'system' }
  /** A request without a valid credential (denied records). */
  | { kind: 'anonymous' };

export interface AuditRecord {
  seq: number;
  atIso: string;
  actor: Actor;
  action: string;
  params: unknown;
  previous: unknown;
  reason: string;
  prevHash: string;
  hash: string;
}

export type AuditInput = Omit<AuditRecord, 'seq' | 'prevHash' | 'hash'>;

export type VerifyResult = { ok: true } | { ok: false; brokenAt: number };

export const GENESIS_HASH = '0'.repeat(64);
export const REDACTED_ID = 'redacted';

/** JSON with object keys sorted at every level, so the hash does not depend on key order. */
export function canonicalJSON(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(obj[k])}`).join(',')}}`;
}

export function hashRecord(rec: Omit<AuditRecord, 'hash'>): string {
  return crypto.createHash('sha256').update(canonicalJSON(rec)).digest('hex');
}

/** Chain head of a sequence of records that starts after `anchor`. */
function verifyChain(records: readonly AuditRecord[], anchor: { seq: number; hash: string }): VerifyResult {
  let prevHash = anchor.hash;
  let expectedSeq = anchor.seq + 1;
  for (const rec of records) {
    const { hash, ...rest } = rec;
    if (rec.seq !== expectedSeq || rec.prevHash !== prevHash || hashRecord(rest) !== hash) {
      // A removed record shows up at the record after the gap.
      return { ok: false, brokenAt: rec.seq !== expectedSeq ? expectedSeq : rec.seq };
    }
    prevHash = hash;
    expectedSeq++;
  }
  return { ok: true };
}

export interface AuditLogOptions {
  /** JSONL file; omitted = memory only. */
  filePath?: string;
  /** Memory cap: oldest records are dropped (the chain re-anchors on the last dropped one). */
  maxRecords?: number;
  now?: () => Date;
}

export class AuditUnavailableError extends Error {
  constructor(message = 'Registro de auditoría no disponible') {
    super(message);
  }
}

export class AuditLog {
  private records: AuditRecord[] = [];
  /** Last record before `records[0]` (dropped by the memory cap), or the genesis. */
  private anchor = { seq: 0, hash: GENESIS_HASH };
  private readonly filePath?: string;
  private readonly maxRecords: number;
  private readonly now: () => Date;
  private failed = false;

  constructor(opts: AuditLogOptions = {}) {
    this.filePath = opts.filePath;
    this.maxRecords = opts.maxRecords ?? 50_000;
    this.now = opts.now ?? (() => new Date());
    if (this.filePath) this.load(this.filePath);
  }

  /** Storage kind, for the status endpoint and logs. */
  get storage(): 'file' | 'memory' {
    return this.filePath ? 'file' : 'memory';
  }

  /** False when the audit file cannot be written: control endpoints then fail closed (503). */
  healthy(): boolean {
    if (!this.filePath) return true;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, '');
      this.failed = false;
    } catch {
      this.failed = true;
    }
    return !this.failed;
  }

  append(input: AuditInput): AuditRecord {
    const last = this.records.at(-1) ?? this.anchor;
    const body: Omit<AuditRecord, 'hash'> = {
      seq: last.seq + 1,
      atIso: input.atIso,
      actor: input.actor,
      action: input.action,
      params: input.params ?? null,
      previous: input.previous ?? null,
      reason: input.reason,
      prevHash: last.hash,
    };
    // Plain JSON values only: what is hashed is exactly what is stored and exported.
    const plain = JSON.parse(canonicalJSON(body)) as Omit<AuditRecord, 'hash'>;
    const rec: AuditRecord = { ...plain, hash: hashRecord(plain) };
    if (this.filePath) {
      try {
        fs.appendFileSync(this.filePath, `${JSON.stringify(rec)}\n`);
      } catch (err) {
        this.failed = true;
        throw new AuditUnavailableError(`No se pudo escribir el registro de auditoría: ${(err as Error).message}`);
      }
    }
    this.records.push(rec);
    if (this.records.length > this.maxRecords) {
      const dropped = this.records.splice(0, this.records.length - this.maxRecords);
      const lastDropped = dropped.at(-1)!;
      this.anchor = { seq: lastDropped.seq, hash: lastDropped.hash };
    }
    return structuredClone(rec);
  }

  /** R5: recomputes the chain; reports the first altered or missing record. */
  verify(): VerifyResult {
    return verifyChain(this.records, this.anchor);
  }

  list(opts: { afterSeq?: number; limit?: number } = {}): AuditRecord[] {
    const after = opts.afterSeq ?? 0;
    const rows = this.records.filter((r) => r.seq > after);
    return structuredClone(opts.limit ? rows.slice(-opts.limit) : rows);
  }

  get size(): number {
    return this.records.length;
  }

  get headSeq(): number {
    return (this.records.at(-1) ?? this.anchor).seq;
  }

  /** JSONL export (periodic export on stateless hosting, supervisor download). */
  exportJsonl(afterSeq = 0): string {
    return this.list({ afterSeq })
      .map((r) => JSON.stringify(r))
      .join('\n');
  }

  /**
   * R6: records older than `years` keep their action, parameters and previous values,
   * but the operator id becomes `redacted`. The chain is re-hashed from the first
   * changed record and a `retention` record anchors the old head to the new one.
   * Returns how many records were pseudonymised.
   */
  applyRetention(now: Date, years: number): number {
    if (!(years > 0)) return 0;
    const cutoff = new Date(now);
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
    const cutoffMs = cutoff.getTime();
    let first = -1;
    let changed = 0;
    for (let i = 0; i < this.records.length; i++) {
      const rec = this.records[i];
      if (Date.parse(rec.atIso) >= cutoffMs) continue;
      if (rec.actor.kind !== 'operator' || rec.actor.id === REDACTED_ID) continue;
      rec.actor = { ...rec.actor, id: REDACTED_ID };
      if (first < 0) first = i;
      changed++;
    }
    if (changed === 0) return 0;
    const oldHead = this.records.at(-1)!.hash;
    let prevHash = first === 0 ? this.anchor.hash : this.records[first - 1].hash;
    for (let i = first; i < this.records.length; i++) {
      const { hash: _old, ...rest } = this.records[i];
      const body = { ...rest, prevHash };
      this.records[i] = { ...body, hash: hashRecord(body) };
      prevHash = this.records[i].hash;
    }
    this.rewriteFile();
    this.append({
      atIso: now.toISOString(),
      actor: { kind: 'system' },
      action: 'audit.retention',
      params: { years, pseudonymised: changed, cutoffIso: cutoff.toISOString() },
      previous: { headHash: oldHead },
      reason: `Retención de auditoría: identificadores de operador de más de ${years} años seudonimizados`,
    });
    return changed;
  }

  private rewriteFile(): void {
    if (!this.filePath) return;
    const tmp = `${this.filePath}.tmp`;
    try {
      fs.writeFileSync(tmp, this.records.map((r) => `${JSON.stringify(r)}\n`).join(''));
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      this.failed = true;
      throw new AuditUnavailableError(`No se pudo reescribir el registro de auditoría: ${(err as Error).message}`);
    }
  }

  private load(filePath: string): void {
    let text = '';
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch {
      return; // created on the first append
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        this.records.push(JSON.parse(line) as AuditRecord);
      } catch {
        // A malformed line is kept out of memory; verify() then reports the gap.
      }
    }
  }

  /** Timestamp source shared with callers that build records. */
  nowIso(): string {
    return this.now().toISOString();
  }
}
