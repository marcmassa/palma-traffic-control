import crypto from 'node:crypto';
import type { VesselType } from '../../shared/types.js';
import { localTime } from '../time/simClock.js';

/**
 * FEAT-009 R17, R18 (compliance amendment 2026-11-30).
 *
 * The MMSI and name of a pleasure craft (or any vessel that is not a ferry,
 * passenger, cargo or tanker vessel) identify a private person, so they are
 * replaced on arrival by a pseudonym: HMAC-SHA256(daily key, MMSI), truncated.
 * The daily key lives only in memory and rotates at local midnight
 * (Europe/Madrid), so pseudonyms cannot be linked across days and nobody can
 * recompute them later. Commercial vessels keep their public MMSI and name.
 *
 * Retention (R18): positions live only in memory (`MaritimeStore`, 30 minutes
 * without a report), tracks are never persisted, and recorded arrivals are kept
 * at most `ARRIVAL_RETENTION_MS`.
 */

export const COMMERCIAL_TYPES: ReadonlySet<VesselType> = new Set(['ferry', 'passenger', 'cargo', 'tanker']);
export const ARRIVAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const PSEUDONYM_PREFIX = 'anon-';

export function isCommercial(type: VesselType | undefined): boolean {
  return type !== undefined && COMMERCIAL_TYPES.has(type);
}

export class DailyPseudonyms {
  private day = '';
  private key: Buffer = Buffer.alloc(0);
  private readonly randomKey: () => Buffer;

  constructor(opts: { randomKey?: () => Buffer } = {}) {
    this.randomKey = opts.randomKey ?? (() => crypto.randomBytes(32));
  }

  /** Pseudonym of `mmsi` for the local day of `nowMs`; stable within that day only. */
  pseudonym(mmsi: string, nowMs: number): string {
    const day = localTime(nowMs).date;
    if (day !== this.day) {
      // Rotation: the previous key is dropped, never stored.
      this.day = day;
      this.key = this.randomKey();
    }
    return PSEUDONYM_PREFIX + crypto.createHmac('sha256', this.key).update(mmsi).digest('hex').slice(0, 12);
  }
}
