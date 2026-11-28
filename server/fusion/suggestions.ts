import type { SuggestedIncident } from '../../shared/types.js';
import type { ProviderIncident } from '../providers/types.js';

/**
 * R14 — provider incidents become suggestions for the operator. Nothing here
 * touches the network: only `takeSuggestion` hands one over, and the caller
 * creates the FEAT-004 incident. Plain data so `engine.clone()` can copy it.
 */

export interface SuggestionStore {
  items: SuggestedIncident[];
  /** Keys (`source|externalId|linkId`) the operator confirmed or dismissed: never suggested again. */
  handled: string[];
}

export function createSuggestionStore(): SuggestionStore {
  return { items: [], handled: [] };
}

const keyOf = (i: { source: string; externalId: string; linkId: string }) => `${i.source}|${i.externalId}|${i.linkId}`;
const idOf = (i: { source: string; externalId: string; linkId: string }) =>
  `sug-${keyOf(i).replace(/[^A-Za-z0-9._~:-]/g, '-')}`.slice(0, 120);

const HANDLED_LIMIT = 500;

/**
 * Replaces the suggestion list with the providers' latest incidents, skipping
 * expired, already handled and unknown-link ones. Returns how many are new.
 */
export function syncSuggestions(
  store: SuggestionStore,
  incidents: ProviderIncident[],
  nowMs: number,
  hasLink: (id: string) => boolean
): number {
  const handled = new Set(store.handled);
  const previous = new Set(store.items.map((s) => s.id));
  const next = new Map<string, SuggestedIncident>();
  for (const inc of incidents) {
    if (!hasLink(inc.linkId) || handled.has(keyOf(inc))) continue;
    if (inc.until !== undefined && inc.until <= nowMs) continue;
    const id = idOf(inc);
    if (next.has(id)) continue;
    next.set(id, {
      id,
      source: inc.source,
      externalId: inc.externalId,
      linkId: inc.linkId,
      type: inc.type,
      capacityFactor: inc.type === 'closure' ? 0 : Math.max(0, Math.min(1, inc.capacityFactor)),
      description: inc.description,
      observedAtIso: new Date(inc.observedAt).toISOString(),
      ...(inc.until !== undefined ? { untilIso: new Date(inc.until).toISOString() } : {}),
    });
  }
  store.items = [...next.values()];
  return store.items.filter((s) => !previous.has(s.id)).length;
}

/** Removes a suggestion and remembers it as handled (confirm or dismiss). */
export function takeSuggestion(store: SuggestionStore, id: string): SuggestedIncident | undefined {
  const idx = store.items.findIndex((s) => s.id === id);
  if (idx < 0) return undefined;
  const [s] = store.items.splice(idx, 1);
  store.handled.push(keyOf(s));
  if (store.handled.length > HANDLED_LIMIT) store.handled.splice(0, store.handled.length - HANDLED_LIMIT);
  return s;
}
