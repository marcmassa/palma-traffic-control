import type { CitizenArrival } from '../../../shared/types';

const IMPACT_LABEL: Record<CitizenArrival['impact'], string> = {
  low: 'impacto bajo',
  moderate: 'impacto moderado',
  high: 'impacto alto',
};

/**
 * FEAT-009 R20: expected ferry and cruise arrivals at Palma and Alcúdia with the
 * time and the expected road impact. No vessel positions or identifiers.
 */
export function ArrivalsCard({ arrivals }: { arrivals: readonly CitizenArrival[] | undefined }) {
  if (!arrivals || arrivals.length === 0) return null;
  return (
    <section className="cz-card" aria-labelledby="cz-arrivals-title">
      <h2 id="cz-arrivals-title">Llegadas de ferris y cruceros</h2>
      <ul className="cz-roads">
        {arrivals.map((a) => (
          <li key={`${a.portId}-${a.vesselKind}-${a.etaIso}`}>
            <span className="cz-road-name">
              {a.vesselKind === 'ferry' ? 'Ferry' : 'Crucero'} a {a.portName} · {a.etaIso.slice(11, 16)}
            </span>
            <span className="cz-road-state">
              {IMPACT_LABEL[a.impact]} en {a.roads.join(', ')}
            </span>
          </li>
        ))}
      </ul>
      <p className="cz-note">Más tráfico en los accesos al puerto durante la hora siguiente al atraque.</p>
    </section>
  );
}
