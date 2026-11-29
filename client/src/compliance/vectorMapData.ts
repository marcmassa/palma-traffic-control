import { useEffect, useState } from 'react';
import { toNonGoogleSegment, type NonGoogleSegment } from '../../../shared/compliance';
import type { CorridorSegment, LatLng } from '../../../shared/types';

/**
 * FEAT-010 R12: the offline vector map is not a Google map. It draws schematic
 * geometry only, never Google-snapped paths or live spans, and shows links whose
 * live value includes Google observations without load, speed or time.
 */

export type VectorSegment = NonGoogleSegment<CorridorSegment>;

/** Neutral colour of a link whose live value comes (partly) from Google. */
export const GOOGLE_RESTRICTED_COLOR = '#64748b';

export function vectorMapSegments(
  segments: readonly CorridorSegment[],
  schematic: ReadonlyMap<string, LatLng[]> | undefined
): VectorSegment[] {
  return segments
    .map((seg) => toNonGoogleSegment(seg, schematic?.get(seg.id)))
    .filter((seg) => seg.path.length >= 2);
}

/** Schematic corridor paths from the server, fetched once (snapped links are hidden until they arrive). */
export function useSchematicPaths(): ReadonlyMap<string, LatLng[]> | undefined {
  const [paths, setPaths] = useState<ReadonlyMap<string, LatLng[]>>();
  useEffect(() => {
    let active = true;
    fetch('/api/network/schematic')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { paths?: Record<string, LatLng[]> } | null) => {
        if (active && body?.paths) setPaths(new Map(Object.entries(body.paths)));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return paths;
}
