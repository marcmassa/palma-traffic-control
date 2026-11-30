import { CONSENT_POLICY_VERSION } from '../../../../shared/compliance';

/**
 * FEAT-010 R10/R11: consent of the citizen page, kept only in this browser.
 *
 * Categories: `essential` (always on: the page itself and this record) and
 * `thirdParty` (any script, font, tile or map from another provider). Nothing in
 * a non-essential category loads, and nothing non-essential is stored, until the
 * citizen chooses. The record keeps the choice, its time and the policy version;
 * a new policy version asks again.
 */

export const CONSENT_STORAGE_KEY = 'proxffic_consent';

export type ConsentCategory = 'thirdParty';

export interface ConsentRecord {
  version: string;
  atIso: string;
  categories: Record<ConsentCategory, boolean>;
  /** History of earlier choices on this device (gives and withdrawals). */
  history?: Array<{ atIso: string; version: string; categories: Record<ConsentCategory, boolean> }>;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function safeStorage(storage?: StorageLike): StorageLike | undefined {
  try {
    return storage ?? window.localStorage;
  } catch {
    return undefined;
  }
}

/** The current choice, or null when none was made for this policy version. */
export function readConsent(storage?: StorageLike, version = CONSENT_POLICY_VERSION): ConsentRecord | null {
  try {
    const raw = safeStorage(storage)?.getItem(CONSENT_STORAGE_KEY);
    if (!raw) return null;
    const rec = JSON.parse(raw) as ConsentRecord;
    if (rec?.version !== version || typeof rec.categories?.thirdParty !== 'boolean') return null;
    return rec;
  } catch {
    return null;
  }
}

/** R11: stores a choice (give or withdraw) with its time and policy version. */
export function saveConsent(
  categories: Record<ConsentCategory, boolean>,
  storage?: StorageLike,
  now: Date = new Date(),
  version = CONSENT_POLICY_VERSION
): ConsentRecord {
  const store = safeStorage(storage);
  let previous: ConsentRecord | null = null;
  try {
    const raw = store?.getItem(CONSENT_STORAGE_KEY);
    previous = raw ? (JSON.parse(raw) as ConsentRecord) : null;
  } catch {
    previous = null;
  }
  const history = previous
    ? [...(previous.history ?? []), { atIso: previous.atIso, version: previous.version, categories: previous.categories }].slice(-20)
    : [];
  const rec: ConsentRecord = { version, atIso: now.toISOString(), categories: { ...categories }, history };
  try {
    store?.setItem(CONSENT_STORAGE_KEY, JSON.stringify(rec));
  } catch {
    // Storage blocked: the choice applies to this visit only.
  }
  return rec;
}

export function isAllowed(category: ConsentCategory | 'essential', record: ConsentRecord | null): boolean {
  if (category === 'essential') return true;
  return Boolean(record?.categories[category]);
}
