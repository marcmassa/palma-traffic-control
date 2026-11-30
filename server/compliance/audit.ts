import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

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
 * In file mode the file is the trail: memory only keeps a bounded tail for reads, and
 * verification and retention stream the whole file, so no record is ever dropped (D10-1).
 * The chain anchor of the file's first record (genesis unless the file was trimmed by
 * an administrator) is persisted next to it in `<file>.anchor.json`.
 *
 * H10-2 (tail deletion): every periodic export (`exportToLog`) also logs the chain head
 * `{seq, hash, atIso}`. File mode keeps the last exported head in `<file>.head.json`;
 * `verify()` checks it, and `verifyAgainstHead(head)` checks a head taken from the log:
 * a trail that ends before the head's seq, or whose record at that seq has another hash
 * (and no later `audit.retention` re-hash), reports the removal. The log line is the
 * anchor outside the file; the side file alone only helps against an attacker who
 * truncates the trail without also rewriting the side file.
 *
 * H10-3 (denials): denied attempts go to `denials`, a separate AuditLog with its own
 * SHA-256 chain, memory cap (`maxDenials`) and, in file mode, its own file
 * `<file>.denied.jsonl`. They never evict control records from the main trail.
 */

export type Role = 'viewer' | 'operator' | 'supervisor';

export type Actor =
  | { kind: 'operator'; id: string; role: Role }
  | { kind: 'autopilot' }
  | { kind: 'system' }
  /** FEAT-009 R22: surges, forecast requests and plans triggered by a predicted ship arrival. */
  | { kind: 'maritime' }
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

/** Chain head as exported to the log (H10-2): the last record's seq and hash, and the export time. */
export interface AuditHead {
  seq: number;
  hash: string;
  atIso: string;
}

const RETENTION_ACTION = 'audit.retention';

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

type Anchor = { seq: number; hash: string };

/** Incremental chain check: feed records in order; returns the first broken seq, or null. */
function chainChecker(anchor: Anchor): { push(rec: AuditRecord): number | null; readonly lastSeq: number } {
  let prevHash = anchor.hash;
  let expectedSeq = anchor.seq + 1;
  return {
    push(rec) {
      const { hash, ...rest } = rec;
      if (rec.seq !== expectedSeq || rec.prevHash !== prevHash || hashRecord(rest) !== hash) {
        // A removed record shows up at the record after the gap.
        return rec.seq !== expectedSeq ? expectedSeq : rec.seq;
      }
      prevHash = hash;
      expectedSeq++;
      return null;
    },
    get lastSeq() {
      return expectedSeq - 1;
    },
  };
}

/** Streams a text file line by line without holding it in memory. False if it cannot be opened. */
function forEachLine(filePath: string, cb: (line: string) => void): boolean {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return false;
  }
  try {
    const buf = Buffer.alloc(1 << 20);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      const lines = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) cb(line);
    }
    rest += decoder.end();
    if (rest) cb(rest);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

function parseLine(line: string): AuditRecord | null {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line) as AuditRecord;
  } catch {
    return null; // A malformed line is skipped; verify() then reports the gap.
  }
}

export interface AuditLogOptions {
  /** JSONL file; omitted = memory only. */
  filePath?: string;
  /**
   * Memory cap: oldest records leave memory (the in-memory chain re-anchors on the last
   * one dropped). In file mode they stay in the file; memory is only a read cache.
   */
  maxRecords?: number;
  /** Memory cap of the separate denied-attempt chain (H10-3, default 5000). */
  maxDenials?: number;
  /** Internal: false for the denial chain itself (it has no nested denial chain). */
  withDenials?: boolean;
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
  private anchor: Anchor = { seq: 0, hash: GENESIS_HASH };
  /** File mode: the anchor of the file's first record (persisted in `<file>.anchor.json`). */
  private fileAnchor: Anchor = { seq: 0, hash: GENESIS_HASH };
  /** File mode: records in the file (memory keeps only the tail). */
  private total = 0;
  private readonly filePath?: string;
  private readonly maxRecords: number;
  private readonly now: () => Date;
  private failed = false;
  /** Last head exported to the log (file mode: persisted in `<file>.head.json`). */
  private exportedHead: AuditHead | null = null;
  /** Memory mode: records up to this seq were already exported to the log. */
  private exportedSeq = 0;
  /** H10-3: denied attempts, in their own capped, hash-chained trail (null on that trail itself). */
  readonly denials: AuditLog | null;

  constructor(opts: AuditLogOptions = {}) {
    this.filePath = opts.filePath;
    this.maxRecords = opts.maxRecords ?? 50_000;
    this.now = opts.now ?? (() => new Date());
    if (this.filePath) this.load(this.filePath);
    this.denials =
      opts.withDenials === false
        ? null
        : new AuditLog({
            filePath: this.filePath ? `${this.filePath}.denied.jsonl` : undefined,
            maxRecords: opts.maxDenials ?? 5000,
            now: this.now,
            withDenials: false,
          });
  }

  /** H10-3: appends a denied attempt to the denial chain (never to the control trail). */
  appendDenial(input: AuditInput): AuditRecord {
    return (this.denials ?? this).append(input);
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
    this.total++;
    this.trimTail();
    return structuredClone(rec);
  }

  /** Keeps memory at `maxRecords`, re-anchoring the in-memory chain on the last record dropped. */
  private trimTail(): void {
    if (this.records.length <= this.maxRecords) return;
    const dropped = this.records.splice(0, this.records.length - this.maxRecords);
    const lastDropped = dropped.at(-1)!;
    this.anchor = { seq: lastDropped.seq, hash: lastDropped.hash };
  }

  /**
   * R5: recomputes the chain; reports the first altered or missing record. In file mode
   * the whole file is checked from its persisted anchor, and records this process wrote
   * that are no longer in the file count as removed. The last exported head (H10-2) is
   * checked too, so removing records from the end is reported after a restart.
   */
  verify(): VerifyResult {
    return this.verifyAgainstHead(this.exportedHead);
  }

  /**
   * H10-2: verifies the chain and that it still reaches `head` (an exported head, e.g.
   * from the log): a trail that ends before `head.seq` is reported as removed at the
   * first missing seq; a different hash at `head.seq` is reported at that seq, unless a
   * later `audit.retention` record re-hashed the chain. A head older than the trail's
   * first record (memory cap, administrator trim) cannot be checked by hash.
   */
  verifyAgainstHead(head?: AuditHead | null): VerifyResult {
    const check = chainChecker(this.filePath ? this.fileAnchor : this.anchor);
    const scan = { brokenAt: null as number | null, hashAtHead: null as string | null, rehashedAfter: false };
    const visit = (rec: AuditRecord) => {
      if (scan.brokenAt !== null) return;
      scan.brokenAt = check.push(rec);
      if (!head) return;
      if (rec.seq === head.seq) scan.hashAtHead = rec.hash;
      if (rec.seq > head.seq && rec.action === RETENTION_ACTION) scan.rehashedAfter = true;
    };
    if (this.filePath) {
      forEachLine(this.filePath, (line) => {
        const rec = parseLine(line);
        if (rec) visit(rec);
      });
    } else {
      for (const rec of this.records) visit(rec);
    }
    if (scan.brokenAt !== null) return { ok: false, brokenAt: scan.brokenAt };
    const expectedSeq = Math.max(this.filePath ? this.headSeq : 0, head?.seq ?? 0);
    if (check.lastSeq < expectedSeq) return { ok: false, brokenAt: check.lastSeq + 1 };
    if (head && scan.hashAtHead !== null && scan.hashAtHead !== head.hash && !scan.rehashedAfter) {
      return { ok: false, brokenAt: head.seq };
    }
    return { ok: true };
  }

  /**
   * H10-2: periodic export (every 5 minutes). Memory mode logs the records appended since
   * the last export (in file mode the file is the trail); both modes then log the chain
   * head when it changed, as `[<tag>-head] {"seq","hash","atIso"}`, and file mode keeps it
   * in `<file>.head.json`. The denial chain is exported the same way under `<tag>:denied`.
   */
  exportToLog(log: (line: string) => void, tag = 'audit'): AuditHead | null {
    if (!this.filePath) {
      const text = this.exportJsonl(this.exportedSeq);
      if (text) for (const line of text.split('\n')) log(`[${tag}] ${line}`);
      this.exportedSeq = this.headSeq;
    }
    let head: AuditHead | null = null;
    const last = this.records.at(-1) ?? this.anchor;
    if (last.seq > 0 && (last.seq !== this.exportedHead?.seq || last.hash !== this.exportedHead.hash)) {
      head = this.recordHead();
      log(`[${tag}-head] ${JSON.stringify(head)}`);
    }
    this.denials?.exportToLog(log, `${tag}:denied`);
    return head;
  }

  /** Remembers the current head as exported (file mode: also in `<file>.head.json`). */
  private recordHead(): AuditHead {
    const last = this.records.at(-1) ?? this.anchor;
    const head: AuditHead = { seq: last.seq, hash: last.hash, atIso: this.now().toISOString() };
    this.exportedHead = head;
    if (this.filePath) {
      try {
        fs.writeFileSync(this.headPath(this.filePath), `${JSON.stringify(head)}\n`);
      } catch {
        // The log line is the anchor that matters; a missing side file only weakens restarts.
      }
    }
    return head;
  }

  list(opts: { afterSeq?: number; limit?: number } = {}): AuditRecord[] {
    const after = opts.afterSeq ?? 0;
    if (this.filePath && after < this.anchor.seq) {
      // Older than the memory tail: read them from the file (bounded by `limit` when given).
      const rows: AuditRecord[] = [];
      forEachLine(this.filePath, (line) => {
        const rec = parseLine(line);
        if (!rec || rec.seq <= after) return;
        rows.push(rec);
        if (opts.limit && rows.length > 2 * opts.limit) rows.splice(0, rows.length - opts.limit);
      });
      return opts.limit ? rows.slice(-opts.limit) : rows;
    }
    const rows = this.records.filter((r) => r.seq > after);
    return structuredClone(opts.limit ? rows.slice(-opts.limit) : rows);
  }

  /** Records in the trail: the whole file in file mode, the memory window otherwise. */
  get size(): number {
    return this.filePath ? this.total : this.records.length;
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
    const denied = this.denials?.applyRetention(now, years) ?? 0;
    if (this.filePath) return this.applyRetentionFile(now, years, cutoff) + denied;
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
    if (changed === 0) return denied;
    const oldHead = this.records.at(-1)!.hash;
    let prevHash = first === 0 ? this.anchor.hash : this.records[first - 1].hash;
    for (let i = first; i < this.records.length; i++) {
      const { hash: _old, ...rest } = this.records[i];
      const body = { ...rest, prevHash };
      this.records[i] = { ...body, hash: hashRecord(body) };
      prevHash = this.records[i].hash;
    }
    this.appendRetentionRecord(now, years, changed, cutoff, oldHead);
    return changed + denied;
  }

  private appendRetentionRecord(now: Date, years: number, changed: number, cutoff: Date, oldHead: string): void {
    this.append({
      atIso: now.toISOString(),
      actor: { kind: 'system' },
      action: RETENTION_ACTION,
      params: { years, pseudonymised: changed, cutoffIso: cutoff.toISOString() },
      previous: { headHash: oldHead },
      reason: `Retención de auditoría: identificadores de operador de más de ${years} años seudonimizados`,
    });
    // The re-hash changed the hashes behind the exported head: the local head follows it
    // (the retention record names the old head hash; a head from the log stays seq-checked).
    if (this.exportedHead) this.recordHead();
  }

  /**
   * File mode retention (D10-1): streams the file into a temporary copy, pseudonymising
   * old operator ids and re-hashing from the first changed record; every record is kept.
   * A chain that is already broken is left untouched (re-hashing would hide the tampering).
   */
  private applyRetentionFile(now: Date, years: number, cutoff: Date): number {
    const filePath = this.filePath!;
    const cutoffMs = cutoff.getTime();
    if (!fs.existsSync(filePath)) return 0;
    const integrity = this.verify();
    if (!integrity.ok) {
      throw new AuditUnavailableError(
        `Retención de auditoría no aplicada: la cadena está rota en el registro ${integrity.brokenAt}`
      );
    }
    const tmp = `${filePath}.tmp`;
    let changed = 0;
    let oldHead = this.fileAnchor.hash;
    let prevHash = this.fileAnchor.hash;
    let fd: number | undefined;
    try {
      fd = fs.openSync(tmp, 'w');
      let batch = '';
      const out = fd;
      forEachLine(filePath, (line) => {
        let rec = parseLine(line);
        if (!rec) return;
        oldHead = rec.hash;
        const old = Date.parse(rec.atIso) < cutoffMs;
        if (old && rec.actor.kind === 'operator' && rec.actor.id !== REDACTED_ID) {
          rec = { ...rec, actor: { ...rec.actor, id: REDACTED_ID } };
          changed++;
        }
        if (changed > 0) {
          const { hash: _old, ...rest } = rec;
          const body = { ...rest, prevHash };
          rec = { ...body, hash: hashRecord(body) };
        }
        prevHash = rec.hash;
        batch += `${JSON.stringify(rec)}\n`;
        if (batch.length > 1 << 20) {
          fs.writeSync(out, batch);
          batch = '';
        }
      });
      if (batch) fs.writeSync(out, batch);
      fs.closeSync(fd);
      fd = undefined;
      if (changed === 0) {
        fs.rmSync(tmp, { force: true });
        return 0;
      }
      fs.renameSync(tmp, filePath);
      this.writeAnchor(filePath);
    } catch (err) {
      if (fd !== undefined) fs.closeSync(fd);
      fs.rmSync(tmp, { force: true });
      this.failed = true;
      throw new AuditUnavailableError(`No se pudo reescribir el registro de auditoría: ${(err as Error).message}`);
    }
    this.records = [];
    this.anchor = this.fileAnchor;
    this.total = 0;
    this.load(filePath);
    this.appendRetentionRecord(now, years, changed, cutoff, oldHead);
    return changed;
  }

  private anchorPath(filePath: string): string {
    return `${filePath}.anchor.json`;
  }

  private headPath(filePath: string): string {
    return `${filePath}.head.json`;
  }

  /** Persists the anchor of the file's first record, so a restart verifies from it. */
  private writeAnchor(filePath: string): void {
    fs.writeFileSync(this.anchorPath(filePath), `${JSON.stringify(this.fileAnchor)}\n`);
  }

  /** Streams the file: keeps the last `maxRecords` in memory, anchored on the record before them. */
  private load(filePath: string): void {
    try {
      const saved = JSON.parse(fs.readFileSync(this.anchorPath(filePath), 'utf8')) as Anchor;
      if (Number.isInteger(saved.seq) && saved.seq >= 0 && /^[0-9a-f]{64}$/.test(saved.hash)) this.fileAnchor = saved;
    } catch {
      // No anchor file: the trail starts at the genesis.
    }
    try {
      const head = JSON.parse(fs.readFileSync(this.headPath(filePath), 'utf8')) as AuditHead;
      if (Number.isInteger(head.seq) && head.seq > 0 && /^[0-9a-f]{64}$/.test(head.hash)) this.exportedHead = head;
    } catch {
      // No head exported yet.
    }
    this.anchor = this.fileAnchor;
    forEachLine(filePath, (line) => {
      const rec = parseLine(line);
      if (!rec) return;
      this.records.push(rec);
      this.total++;
      // Trim in chunks so loading stays linear.
      if (this.records.length > 2 * this.maxRecords) this.trimTail();
    });
    this.trimTail();
  }

  /** Timestamp source shared with callers that build records. */
  nowIso(): string {
    return this.now().toISOString();
  }
}
