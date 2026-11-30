import type { LatLng } from '../../../shared/types';
import type { Point } from '../mapLayout';
import type { MaritimeLayer } from '../maritimeLayout';

/** Heading-up ship outline (bow at -y), rotated by heading/course. */
const SHIP_PATH = 'M0 -7 L4.5 5.5 L0 3 L-4.5 5.5 Z';

interface MaritimeSvgLayerProps {
  layer: MaritimeLayer;
  toScreen: (p: LatLng) => Point;
  /** Label ids kept by the map's label placement (`vessel:<id>`, `aton:<id>`). */
  keptLabels: ReadonlySet<string>;
}

/** FEAT-009 R5: maritime layer of the vector map (zones, ports, vessels, AtoN beacons). */
export function MaritimeSvgLayer({ layer, toScreen, keptLabels }: MaritimeSvgLayerProps) {
  const d = (path: LatLng[]) =>
    `${path
      .map((pt, i) => {
        const p = toScreen(pt);
        return `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      })
      .join(' ')} Z`;
  return (
    <g className="maritime-layer" aria-label="Tráfico marítimo">
      {layer.zones.map((z) => (
        <path
          key={z.id}
          data-maritime="zone"
          d={d(z.path)}
          fill={z.color}
          fillOpacity={z.kind === 'berths' ? 0.14 : 0.07}
          stroke={z.color}
          strokeOpacity={0.6}
          strokeWidth={1.2}
          strokeDasharray={z.kind === 'approach' ? '6 4' : z.kind === 'anchorage' ? '2 3' : undefined}
          pointerEvents="none"
        >
          <title>{z.title}</title>
        </path>
      ))}
      {layer.ports.map((port) => {
        const p = toScreen(port.position);
        return (
          <g key={port.id} data-maritime="port" transform={`translate(${p.x}, ${p.y})`}>
            <title>{port.title}</title>
            <circle r={7} fill="#0b1322" stroke={port.alerts > 0 ? '#ef4444' : '#38bdf8'} strokeWidth={2} />
            <text y={3.5} textAnchor="middle" fontSize={9} fill="#e2e8f0" pointerEvents="none">
              ⚓
            </text>
          </g>
        );
      })}
      {layer.atons.map((a) => {
        const p = toScreen(a.position);
        return (
          <g key={a.id} data-maritime="aton" data-status={a.status} transform={`translate(${p.x}, ${p.y})`}>
            <title>{a.title}</title>
            <rect x={-3.5} y={-3.5} width={7} height={7} transform="rotate(45)" fill={a.color} stroke="#05070b" strokeWidth={1} />
            {keptLabels.has(`aton:${a.id}`) && (
              <text x={8} y={3} fontSize={9} fill="#cbd5e1" stroke="#080e1a" strokeWidth={3} paintOrder="stroke" pointerEvents="none">
                {a.label}
              </text>
            )}
          </g>
        );
      })}
      {layer.vessels.map((v) => {
        const p = toScreen(v.position);
        return (
          <g key={v.id} data-maritime="vessel" data-type={v.type} transform={`translate(${p.x}, ${p.y})`}>
            <title>{v.title}</title>
            <path
              d={SHIP_PATH}
              transform={`rotate(${Math.round(v.rotationDeg)})${v.small ? ' scale(0.7)' : ''}`}
              fill={v.color}
              stroke="#05070b"
              strokeWidth={1}
            />
            {keptLabels.has(`vessel:${v.id}`) && (
              <text x={8} y={3} fontSize={9} fill="#e2e8f0" stroke="#080e1a" strokeWidth={3} paintOrder="stroke" pointerEvents="none">
                {v.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}
