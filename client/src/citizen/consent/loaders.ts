import { isAllowed, readConsent, type ConsentCategory, type ConsentRecord } from './store';

/**
 * FEAT-010 R10: the only way the citizen page may load a third-party resource.
 * Without consent for its category the loader does nothing and returns false.
 */
export function gatedLoad(
  category: ConsentCategory,
  load: () => void,
  record: ConsentRecord | null = readConsent()
): boolean {
  if (!isAllowed(category, record)) return false;
  load();
  return true;
}

/** Third-party script, loaded only with `thirdParty` consent. */
export function loadThirdPartyScript(src: string, doc: Document = document, record?: ConsentRecord | null): boolean {
  return gatedLoad(
    'thirdParty',
    () => {
      const script = doc.createElement('script');
      script.src = src;
      script.async = true;
      doc.head.appendChild(script);
    },
    record === undefined ? readConsent() : record
  );
}
