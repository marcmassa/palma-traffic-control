import type { LinkLiveFactor, LinkObservation } from '../providers/types.js';

/**
 * FEAT-008 per-link fusion (R5–R9):
 *  - drop observations past their provider TTL (R9);
 *  - with ≥ 3 fresh, reject those farther than 3·MAD from the median (R6);
 *  - fused value = confidence × freshness weighted median (R5);
 *  - confidence grows with agreeing sources and falls with age (R8);
 *  - exactly 2 fresh and > 0.3 apart → disputed, confidence ≤ 0.4 (R7);
 *  - nothing fresh → `simulation` (the engine keeps its own value, R10).
 */

export const DEFAULT_PROVIDER_CONFIDENCE = 0.7;
export const MAD_K = 3;
/** Floor on the MAD so identical sources do not reject a 0.01 difference. */
export const MAD_FLOOR = 0.02;
export const AGREE_TOLERANCE = 0.1;
export const DISPUTE_GAP = 0.3;
export const DISPUTED_CONFIDENCE_CAP = 0.4;
const PER_SOURCE_CONFIDENCE = 0.35;

export type TtlFn = (source: string) => number;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Lower weighted median: smallest x whose cumulative weight reaches half the total. */
export function weightedMedian(values: Array<{ x: number; w: number }>): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a.x - b.x);
  let total = sorted.reduce((s, v) => s + Math.max(0, v.w), 0);
  const weights = total > 0 ? sorted.map((v) => Math.max(0, v.w)) : sorted.map(() => 1);
  if (total <= 0) total = sorted.length;
  let cum = 0;
  for (let i = 0; i < sorted.length; i++) {
    cum += weights[i];
    if (cum >= total / 2 - 1e-12) {
      // Exactly half: average with the next value (classic even-split median).
      if (Math.abs(cum - total / 2) < 1e-12 && i + 1 < sorted.length) return (sorted[i].x + sorted[i + 1].x) / 2;
      return sorted[i].x;
    }
  }
  return sorted[sorted.length - 1].x;
}

export function simulationFactor(linkId: string): LinkLiveFactor {
  return { linkId, speedRatio: 1, confidence: 0, disputed: false, sources: [], source: 'simulation' };
}

const freshness = (o: LinkObservation, now: number, ttl: TtlFn): number => {
  const t = ttl(o.source);
  return t > 0 ? Math.max(0, Math.min(1, 1 - (now - o.observedAt) / t)) : 0;
};

/** Fresh = age ≤ TTL; future timestamps (clock skew) count as age 0. */
export function freshObservations(obs: LinkObservation[], now: number, ttl: TtlFn): LinkObservation[] {
  return obs.filter((o) => Number.isFinite(o.speedRatio) && Number.isFinite(o.observedAt) && now - o.observedAt <= ttl(o.source));
}

export function fuse(obs: LinkObservation[], now: number, ttl: TtlFn, linkId = obs[0]?.linkId ?? ''): LinkLiveFactor {
  const fresh = freshObservations(obs, now, ttl).map((o) => (o.observedAt > now ? { ...o, observedAt: now } : o));
  if (fresh.length === 0) return simulationFactor(linkId);

  let kept = fresh;
  if (fresh.length >= 3) {
    const m = median(fresh.map((o) => o.speedRatio));
    const mad = median(fresh.map((o) => Math.abs(o.speedRatio - m)));
    const limit = MAD_K * Math.max(mad, MAD_FLOOR);
    kept = fresh.filter((o) => Math.abs(o.speedRatio - m) <= limit);
  }

  const fr = kept.map((o) => freshness(o, now, ttl));
  const value = weightedMedian(
    kept.map((o, i) => ({ x: o.speedRatio, w: (o.providerConfidence ?? DEFAULT_PROVIDER_CONFIDENCE) * fr[i] }))
  );
  const agreeing = kept.filter((o) => Math.abs(o.speedRatio - value) <= AGREE_TOLERANCE).length;
  const meanFreshness = fr.reduce((s, f) => s + f, 0) / fr.length;
  let confidence = Math.min(1, PER_SOURCE_CONFIDENCE * agreeing) * meanFreshness;

  let disputed = false;
  if (fresh.length === 2 && Math.abs(fresh[0].speedRatio - fresh[1].speedRatio) > DISPUTE_GAP + 1e-9) {
    disputed = true;
    confidence = Math.min(confidence, DISPUTED_CONFIDENCE_CAP);
  }

  return {
    linkId,
    speedRatio: value,
    confidence: Math.max(0, Math.min(1, confidence)),
    disputed,
    sources: [...new Set(kept.map((o) => o.source))].sort(),
    source: 'fused',
  };
}

/** Latest observation per link per source, in memory only (licensing, Q2). */
export class ObservationStore {
  private readonly byLink = new Map<string, Map<string, LinkObservation>>();

  upsert(observations: Iterable<LinkObservation>): void {
    for (const o of observations) {
      let perSource = this.byLink.get(o.linkId);
      if (!perSource) {
        perSource = new Map();
        this.byLink.set(o.linkId, perSource);
      }
      const prev = perSource.get(o.source);
      if (!prev || prev.observedAt <= o.observedAt) perSource.set(o.source, o);
    }
  }

  forLink(linkId: string): LinkObservation[] {
    return [...(this.byLink.get(linkId)?.values() ?? [])];
  }

  /** Drops observations past their TTL so memory stays bounded. */
  prune(now: number, ttl: TtlFn): void {
    for (const [linkId, perSource] of this.byLink) {
      for (const [src, o] of perSource) if (now - o.observedAt > ttl(src)) perSource.delete(src);
      if (perSource.size === 0) this.byLink.delete(linkId);
    }
  }

  clear(): void {
    this.byLink.clear();
  }
}

/** Fused factor for every link id (simulation where nothing is fresh). */
export function fuseAll(store: ObservationStore, linkIds: Iterable<string>, now: number, ttl: TtlFn): Map<string, LinkLiveFactor> {
  const out = new Map<string, LinkLiveFactor>();
  for (const id of linkIds) out.set(id, fuse(store.forLink(id), now, ttl, id));
  return out;
}

/** TTL lookup from provider definitions; unknown sources get the default 15 min. */
export function ttlFromProviders(providers: Array<{ id: string; ttlMs: number }>, fallbackMs = 15 * 60_000): TtlFn {
  const map = new Map(providers.map((p) => [p.id, p.ttlMs]));
  return (source) => map.get(source) ?? fallbackMs;
}
