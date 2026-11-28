/**
 * Synthetic N× network (FEAT-007 R15): the reference Palma/Mallorca network
 * replicated N times (ids suffixed `~k`, coordinates shifted) and stitched into
 * one graph by a corridor between consecutive copies. It measures scaling, not
 * realism (design, risks).
 */
import type { CorridorSegment, DynamicMessagePanel, IntersectionNode } from '../../shared/types.js';
import type { SeedInput } from '../network/seed.js';
import {
  createInitialIntersections,
  createInitialPanels,
  createInitialSegments,
  NETWORK_FLOW_OVERRIDES,
} from '../palmaNetwork.js';

const LAT_SHIFT_PER_COPY = 0.6;

export function referenceNetwork(): SeedInput {
  return {
    intersections: createInitialIntersections(),
    segments: createInitialSegments(),
    panels: createInitialPanels(),
    overrides: structuredClone(NETWORK_FLOW_OVERRIDES),
  };
}

/** `copies` replicas of the reference network, stitched in a chain (copy k → k+1). */
export function buildSyntheticNetwork(copies = 10): SeedInput {
  const ref = referenceNetwork();
  const id = (base: string, k: number) => (k === 0 ? base : `${base}~${k}`);
  const intersections: IntersectionNode[] = [];
  const segments: CorridorSegment[] = [];
  const panels: DynamicMessagePanel[] = [];
  const lanes: Record<string, number> = {};
  const exitShare: Record<string, number> = {};
  const shift = <T extends { lat: number; lng: number }>(p: T, k: number): T => ({ ...p, lat: p.lat + k * LAT_SHIFT_PER_COPY });

  for (let k = 0; k < copies; k++) {
    for (const node of ref.intersections) {
      const copy = shift(structuredClone(node), k);
      copy.id = id(node.id, k);
      copy.code = k === 0 ? node.code : `${node.code}~${k}`;
      copy.phases = copy.phases.map((p) => ({ ...p, id: id(p.id, k) }));
      intersections.push(copy);
    }
    for (const seg of ref.segments) {
      const copy = structuredClone(seg);
      copy.id = id(seg.id, k);
      copy.fromId = id(seg.fromId, k);
      copy.toId = id(seg.toId, k);
      copy.path = copy.path.map((p) => shift(p, k));
      segments.push(copy);
    }
    for (const panel of ref.panels ?? []) {
      const copy = shift(structuredClone(panel), k);
      copy.id = id(panel.id, k);
      copy.sourceNodeId = id(panel.sourceNodeId, k);
      copy.primarySegmentId = id(panel.primarySegmentId, k);
      copy.alternativeSegmentId = id(panel.alternativeSegmentId, k);
      panels.push(copy);
    }
    for (const [segId, n] of Object.entries(ref.overrides?.lanes ?? {})) lanes[id(segId, k)] = n;
    for (const [key, share] of Object.entries(ref.overrides?.exitShare ?? {})) {
      const sep = key.lastIndexOf(':');
      exitShare[`${id(key.slice(0, sep), k)}${key.slice(sep)}`] = share;
    }
  }

  // Stitch: one corridor from each copy's first gateway to the next copy's first gateway.
  const gateway = ref.intersections.find((n) => n.kind === 'island-gateway') ?? ref.intersections[0];
  const template = ref.segments.find((s) => s.scope === 'island') ?? ref.segments[0];
  for (let k = 0; k + 1 < copies; k++) {
    const from = intersections.find((n) => n.id === id(gateway.id, k)) as IntersectionNode;
    const to = intersections.find((n) => n.id === id(gateway.id, k + 1)) as IntersectionNode;
    const stitch = structuredClone(template);
    stitch.id = `stitch~${k}~${k + 1}`;
    stitch.name = `Enlace sintético ${k} → ${k + 1}`;
    stitch.fromId = from.id;
    stitch.toId = to.id;
    stitch.fromPhaseIndex = 0;
    stitch.toPhaseIndex = 0;
    stitch.path = [
      { lat: from.lat, lng: from.lng },
      { lat: to.lat, lng: to.lng },
    ];
    segments.push(stitch);
  }

  return { intersections, segments, panels, overrides: { lanes, exitShare } };
}
