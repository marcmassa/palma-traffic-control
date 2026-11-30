import type { MaritimeAlertKind, MaritimeState } from '../../../shared/types';

const ALERT_LABEL: Record<MaritimeAlertKind, string> = {
  'approach-congestion': 'Congestión en el canal de acceso',
  'anchorage-occupancy': 'Fondeadero casi lleno',
  'close-quarters': 'Aproximación peligrosa entre buques',
  'beacon-silent': 'Baliza AIS sin informar',
  'beacon-off-position': 'Baliza fuera de posición',
};

const PORT_NAME: Record<string, string> = { palma: 'Palma', alcudia: 'Alcúdia' };

/**
 * FEAT-009: maritime summary under the map: data source, expected ferry/cruise arrivals
 * (with the calendar surge they created) and maritime alerts. Advisory only (R16).
 */
export function MaritimePanel({ maritime }: { maritime?: MaritimeState }) {
  if (!maritime) return null;
  const source =
    maritime.source === 'ais'
      ? `AIS en directo (${maritime.vessels.length} buques)`
      : 'Escalas programadas de ejemplo (sin datos AIS)';
  return (
    <section className="panel-card maritime-panel" aria-label="Tráfico marítimo">
      <div className="panel-header">
        <strong>Tráfico marítimo</strong>
        <span className="maritime-source" data-source={maritime.source}>
          {source}
          {maritime.feedStatus !== 'disabled' && maritime.feedStatus !== 'ok' ? ` · feed ${maritime.feedStatus}` : ''}
        </span>
      </div>
      <div className="maritime-grid">
        <div>
          <h3 className="maritime-subtitle">Llegadas previstas</h3>
          {maritime.expected.length === 0 ? (
            <p className="maritime-empty">Ninguna en las próximas horas.</p>
          ) : (
            <ul className="maritime-list">
              {maritime.expected.slice(0, 5).map((a) => (
                <li key={a.id}>
                  <span className="maritime-time">{a.etaIso.slice(11, 16)}</span> {a.label} → {PORT_NAME[a.portId] ?? a.portId}
                  <span className="maritime-meta">
                    {' '}
                    · ~{a.expectedVehicles} veh.{a.surgeIds ? ' · demanda añadida al calendario' : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="maritime-subtitle">Alertas marítimas</h3>
          {maritime.alerts.length === 0 ? (
            <p className="maritime-empty">Sin alertas.</p>
          ) : (
            <ul className="maritime-list">
              {maritime.alerts.map((a) => (
                <li key={a.id} className="maritime-alert">
                  <strong>{ALERT_LABEL[a.kind]}</strong>
                  {a.message ? ` · ${a.message}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <p className="maritime-empty">Solo informativo: no se envía ningún mensaje a buques ni balizas.</p>
    </section>
  );
}
