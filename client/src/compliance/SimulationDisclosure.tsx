import { activeAttributions, LEGAL_PAGES, SIMULATION_DISCLOSURE } from '../../../shared/compliance';

/** FEAT-010 R3: visible notice that control actions are simulated recommendations. */
export function SimulationDisclosure({ className }: { className?: string }) {
  return (
    <p className={className ?? 'sim-disclosure'} role="note" data-compliance="simulation-disclosure">
      <strong>Simulación.</strong> {SIMULATION_DISCLOSURE.replace(/^Simulación: /, '')}
    </p>
  );
}

/** FEAT-010 R13: attribution and licence of every provider whose data is on screen. */
export function Attributions({ ids, className }: { ids: Iterable<string>; className?: string }) {
  const list = activeAttributions(ids);
  if (list.length === 0) return null;
  return (
    <ul className={className ?? 'provider-attributions'} aria-label="Fuentes de datos" data-compliance="attributions">
      {list.map((a) => (
        <li key={a.id} data-provider={a.id}>
          {a.attribution} ·{' '}
          <a href={a.url} target="_blank" rel="noopener noreferrer">
            {a.licence}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Legal links shown on every page (R7, R11, R15). */
export function LegalLinks({ onConsentSettings }: { onConsentSettings?: () => void }) {
  return (
    <nav className="legal-links" aria-label="Información legal">
      <a href={LEGAL_PAGES.privacy}>Privacidad</a>
      <a href={LEGAL_PAGES.accessibility}>Accesibilidad</a>
      <a href={LEGAL_PAGES.legalNotice}>Aviso legal</a>
      {onConsentSettings && (
        <button type="button" className="legal-link-button" onClick={onConsentSettings} data-compliance="consent-settings">
          Preferencias de privacidad
        </button>
      )}
    </nav>
  );
}
