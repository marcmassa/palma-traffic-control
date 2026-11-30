import type { LatLng, PortId, PortZone } from '../../shared/types.js';

/**
 * Port zones of Palma and Alcúdia (FEAT-009 R6–R12, Q3): approach channel,
 * anchorage and berth polygons, capacities, the AtoN registry and the road
 * origins next to each port. Geometry is hand-drawn from public charts and is
 * approximate; capacities and the AtoN registry are sample values until the
 * port authority (Ports de Balears) provides the official ones.
 */

export interface RegisteredAtoN {
  /** AIS MMSI of the aid to navigation (99MIDxxxx). Sample ids. */
  id: string;
  name: string;
  chartedLat: number;
  chartedLng: number;
  toleranceM: number;
  expectedIntervalSec: number;
}

export interface PortDefinition extends PortZone {
  /** Approach route from open sea to the berths; ETA distance runs along it (R7). */
  route: LatLng[];
  /** Normalised AIS destination texts that name the port (R7). */
  destinationAliases: string[];
  /** Roads that carry the port's traffic (citizen page, R20). */
  roadNames: string[];
  /** Road exits whose signals are prepared before a docking (R21). */
  exitNodeIds: string[];
  atons: RegisteredAtoN[];
}

export const PORTS: readonly PortDefinition[] = [
  {
    id: 'palma',
    name: 'Port de Palma',
    approach: [
      { lat: 39.5525, lng: 2.629 },
      { lat: 39.5525, lng: 2.638 },
      { lat: 39.53, lng: 2.655 },
      { lat: 39.523, lng: 2.642 },
    ],
    anchorage: [
      { lat: 39.525, lng: 2.6 },
      { lat: 39.525, lng: 2.625 },
      { lat: 39.505, lng: 2.625 },
      { lat: 39.505, lng: 2.6 },
    ],
    berths: [
      { lat: 39.553, lng: 2.626 },
      { lat: 39.565, lng: 2.628 },
      { lat: 39.565, lng: 2.638 },
      { lat: 39.553, lng: 2.633 },
    ],
    approachCapacity: 4,
    anchorageCapacity: 10,
    roadOriginIds: ['pm-porto-pi', 'pm-auditorium'],
    exitNodeIds: ['pm-porto-pi', 'pm-auditorium'],
    route: [
      { lat: 39.5, lng: 2.68 },
      { lat: 39.53, lng: 2.655 },
      { lat: 39.548, lng: 2.636 },
      { lat: 39.556, lng: 2.631 },
      { lat: 39.561, lng: 2.631 },
    ],
    destinationAliases: ['PALMA', 'PMI', 'ESPMI', 'PALMA DE MALLORCA', 'PALMA MALLORCA', 'ES PMI'],
    roadNames: ['Ma-1 Ponent (Porto Pi)', 'Passeig Marítim'],
    atons: [
      {
        id: '992246001',
        name: "Dic de l'Oest (bocana)",
        chartedLat: 39.5508,
        chartedLng: 2.629,
        toleranceM: 50,
        expectedIntervalSec: 180,
      },
      {
        id: '992246002',
        name: 'Boia de recalada de Palma',
        chartedLat: 39.54,
        chartedLng: 2.64,
        toleranceM: 100,
        expectedIntervalSec: 180,
      },
    ],
  },
  {
    id: 'alcudia',
    name: "Port d'Alcúdia",
    approach: [
      { lat: 39.832, lng: 3.14 },
      { lat: 39.832, lng: 3.15 },
      { lat: 39.815, lng: 3.18 },
      { lat: 39.805, lng: 3.165 },
    ],
    anchorage: [
      { lat: 39.81, lng: 3.12 },
      { lat: 39.822, lng: 3.12 },
      { lat: 39.822, lng: 3.145 },
      { lat: 39.81, lng: 3.145 },
    ],
    berths: [
      { lat: 39.832, lng: 3.133 },
      { lat: 39.8375, lng: 3.133 },
      { lat: 39.8375, lng: 3.143 },
      { lat: 39.832, lng: 3.143 },
    ],
    approachCapacity: 3,
    anchorageCapacity: 6,
    roadOriginIds: ['isl-alcudia'],
    exitNodeIds: ['isl-alcudia'],
    route: [
      { lat: 39.78, lng: 3.22 },
      { lat: 39.81, lng: 3.172 },
      { lat: 39.825, lng: 3.152 },
      { lat: 39.835, lng: 3.138 },
    ],
    destinationAliases: ['ALCUDIA', 'ESALC', 'ES ALC', 'PORT D ALCUDIA', 'PUERTO DE ALCUDIA', 'ALCUDIA MALLORCA'],
    roadNames: ['Ma-13 Nord (Alcúdia)'],
    atons: [
      {
        id: '992246101',
        name: "Bocana del Port d'Alcúdia",
        chartedLat: 39.8318,
        chartedLng: 3.1425,
        toleranceM: 50,
        expectedIntervalSec: 180,
      },
    ],
  },
];

export function portById(id: string, ports: readonly PortDefinition[] = PORTS): PortDefinition | undefined {
  return ports.find((p) => p.id === id);
}

/** Wire view of a port (no route or registry internals). */
export function toPortZone(p: PortDefinition): PortZone {
  return {
    id: p.id,
    name: p.name,
    approach: p.approach,
    anchorage: p.anchorage,
    berths: p.berths,
    approachCapacity: p.approachCapacity,
    anchorageCapacity: p.anchorageCapacity,
    roadOriginIds: p.roadOriginIds,
  };
}

/** Upper-case, accents and punctuation removed (AIS destinations are free text). */
export function normaliseDestination(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

/** Port named by an AIS destination text, if any. */
export function portForDestination(
  destination: string | undefined,
  ports: readonly PortDefinition[] = PORTS
): PortId | undefined {
  if (!destination) return undefined;
  const d = normaliseDestination(destination);
  if (!d) return undefined;
  // "BARCELONA-PALMA", "ESBCN>ESPMI": the last named port is the destination.
  let best: { id: PortId; at: number } | undefined;
  for (const p of ports) {
    for (const alias of p.destinationAliases) {
      const re = new RegExp(`(^| )${alias}( |$)`, 'g');
      for (const m of d.matchAll(re)) {
        const at = m.index ?? 0;
        if (!best || at > best.at) best = { id: p.id, at };
      }
    }
  }
  return best?.id;
}
