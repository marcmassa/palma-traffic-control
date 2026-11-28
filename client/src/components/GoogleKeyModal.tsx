import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { KeyRound, RefreshCw, X } from 'lucide-react';

interface GoogleKeyModalProps {
  open: boolean;
  currentKey: string;
  serverHasGoogleKey: boolean;
  googleTrafficSyncedAt?: string;
  onClose: () => void;
  onSaveKey: (key: string) => void;
  onSyncGoogleRoutes: (key: string) => Promise<void>;
}

export function GoogleKeyModal({
  open,
  currentKey,
  serverHasGoogleKey,
  googleTrafficSyncedAt,
  onClose,
  onSaveKey,
  onSyncGoogleRoutes,
}: GoogleKeyModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [draftKey, setDraftKey] = useState(currentKey);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  useEffect(() => {
    setDraftKey(currentKey);
  }, [currentKey]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback click-outside support for browsers without closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSaveKey(draftKey.trim());
    onClose();
  }

  async function handleSync() {
    setSyncing(true);
    setSyncMessage(null);
    try {
      await onSyncGoogleRoutes(draftKey.trim());
      setSyncMessage('Tráfico en vivo de Google Routes API sincronizado con el simulador.');
    } catch (err) {
      setSyncMessage((err as Error).message);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="gmaps-modal-title"
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = '';
        }
        onClose();
      }}
    >
      <div className="dialog-body">
        <div className="dialog-header">
          <h1 id="gmaps-modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <KeyRound size={18} color="#22d3ee" aria-hidden="true" />
            Integración con Google Maps API
          </h1>
          <form method="dialog">
            <button type="submit" className="btn" aria-label="Cerrar configuración de Google Maps">
              <X size={16} aria-hidden="true" />
            </button>
          </form>
        </div>

        <p className="field-hint">
          Introduce tu clave de <strong>Google Maps JavaScript API</strong> para activar el mapa real de Palma de Mallorca con la capa de tráfico en tiempo real (<code>TrafficLayer</code>). Se guarda únicamente en tu navegador (<code>localStorage</code>) o mediante <code>VITE_GOOGLE_MAPS_API_KEY</code> en <code>.env</code>.
        </p>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div className="field-group">
            <label htmlFor="gmaps-key-input">Google Maps API Key</label>
            <input
              id="gmaps-key-input"
              type="password"
              className="text-input"
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              placeholder="AIzaSy..."
              autoComplete="off"
              autoFocus
            />
          </div>

          {(googleTrafficSyncedAt || serverHasGoogleKey) && (
            <p className="field-hint">
              {serverHasGoogleKey
                ? 'Clave detectada en el servidor (.env).'
                : 'Sin clave en .env (usando clave del navegador).'}{' '}
              {googleTrafficSyncedAt ? `Última sincronización Routes API: ${googleTrafficSyncedAt}.` : ''}
            </p>
          )}

          {syncMessage && (
            <div className="alert-banner" role="status">
              <span>{syncMessage}</span>
            </div>
          )}

          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              disabled={syncing || (!draftKey.trim() && !serverHasGoogleKey)}
              onClick={handleSync}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {syncing ? 'Sincronizando...' : 'Sincronizar Routes API'}
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => {
                setDraftKey('');
                onSaveKey('');
                onClose();
              }}
            >
              Usar Solo Simulador
            </button>

            <button type="submit" className="btn btn-primary">
              Guardar y Activar Mapa
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
