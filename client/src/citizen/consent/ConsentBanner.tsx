import { useEffect, useRef } from 'react';
import { LEGAL_PAGES } from '../../../../shared/compliance';
import type { ConsentCategory, ConsentRecord } from './store';

interface ConsentBannerProps {
  current: ConsentRecord | null;
  onChoose: (categories: Record<ConsentCategory, boolean>) => void;
  onClose?: () => void;
}

/** FEAT-010 R10/R11: first-visit choice and permanent settings; essential only by default. */
export function ConsentBanner({ current, onChoose, onClose }: ConsentBannerProps) {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);
  return (
    <section
      ref={ref}
      className="cz-consent"
      role="region"
      aria-labelledby="cz-consent-title"
      data-compliance="consent-banner"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && onClose) onClose();
      }}
    >
      <h2 id="cz-consent-title">Tu privacidad</h2>
      <p>
        Esta página solo usa lo imprescindible para funcionar y guarda tu elección en este navegador. No carga
        contenidos de terceros (mapas, fuentes, scripts) ni guarda otros datos sin tu permiso.
        {current && (
          <>
            {' '}
            Elección actual: terceros {current.categories.thirdParty ? 'permitidos' : 'no permitidos'} (
            {new Date(current.atIso).toLocaleString('es-ES')}).
          </>
        )}
      </p>
      <div className="cz-consent-actions">
        <button type="button" className="cz-secondary-button" onClick={() => onChoose({ thirdParty: false })}>
          Solo imprescindibles
        </button>
        <button type="button" className="cz-primary-button" onClick={() => onChoose({ thirdParty: true })}>
          Permitir contenidos de terceros
        </button>
      </div>
      <p className="cz-note">
        <a href={LEGAL_PAGES.privacy}>Política de privacidad</a>
      </p>
    </section>
  );
}
