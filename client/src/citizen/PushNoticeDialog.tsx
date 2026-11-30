import { useEffect, useRef } from 'react';
import { LEGAL_PAGES } from '../../../shared/compliance';

/** Placeholder until FEAT-010 Q1 names the data controller. */
export const CONTROLLER_PLACEHOLDER = '[Responsable del tratamiento: pendiente de designar]';

interface PushNoticeDialogProps {
  onAccept: () => void;
  onCancel: () => void;
}

/**
 * FEAT-010 R7: privacy notice shown before the browser permission prompt:
 * controller, purpose, legal basis, retention, recipients, rights, full notice link.
 */
export function PushNoticeDialog({ onAccept, onCancel }: PushNoticeDialogProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => previous?.focus?.();
  }, []);

  /** Keeps Tab inside the dialog and closes it with Escape. */
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    const focusable = [...ref.current.querySelectorAll<HTMLElement>('a[href], button')];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="cz-dialog-backdrop">
      <div
        ref={ref}
        className="cz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cz-notice-title"
        aria-describedby="cz-notice-body"
        data-compliance="push-notice"
        onKeyDown={onKeyDown}
      >
        <h2 id="cz-notice-title">Antes de activar los avisos</h2>
        <div id="cz-notice-body">
          <dl className="cz-notice">
            <div>
              <dt>Responsable</dt>
              <dd data-notice="controller">{CONTROLLER_PLACEHOLDER}</dd>
            </div>
            <div>
              <dt>Finalidad</dt>
              <dd data-notice="purpose">Enviarte avisos de desvíos y retenciones en Palma y Mallorca.</dd>
            </div>
            <div>
              <dt>Base jurídica</dt>
              <dd data-notice="legal-basis">Tu consentimiento (art. 6.1.a RGPD), que puedes retirar en cualquier momento.</dd>
            </div>
            <div>
              <dt>Datos y conservación</dt>
              <dd data-notice="retention">
                Solo la dirección de suscripción push de tu navegador y la fecha. Se borra al desactivar los avisos, si el
                servicio push la da por caducada o a los 180 días.
              </dd>
            </div>
            <div>
              <dt>Destinatarios</dt>
              <dd data-notice="recipients">
                El servicio push de tu navegador (Google, Apple, Mozilla o Microsoft), que entrega el aviso.
              </dd>
            </div>
            <div>
              <dt>Derechos</dt>
              <dd data-notice="rights">
                Acceso, rectificación, supresión, oposición, limitación y portabilidad; reclamación ante la Agencia
                Española de Protección de Datos.
              </dd>
            </div>
          </dl>
          <p>
            <a href={LEGAL_PAGES.privacy}>Política de privacidad completa</a>
          </p>
        </div>
        <div className="cz-consent-actions">
          <button type="button" className="cz-secondary-button" onClick={onCancel}>
            Ahora no
          </button>
          <button type="button" className="cz-primary-button" onClick={onAccept} data-compliance="push-notice-accept">
            Aceptar y activar avisos
          </button>
        </div>
      </div>
    </div>
  );
}
