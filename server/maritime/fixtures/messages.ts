/**
 * Builders of handwritten aisstream.io messages for the FEAT-009 tests (format of the
 * provider's public docs; fictitious MMSIs). Not used by the running server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export type SampleName =
  | 'ferryStatic'
  | 'ferryPosition'
  | 'pleasureStatic'
  | 'pleasureName'
  | 'pleasurePosition'
  | 'aton'
  | 'keyRejected';

export function sample(name: SampleName): Record<string, unknown> {
  const all = JSON.parse(fs.readFileSync(path.join(here, 'aisstream-sample.json'), 'utf8')) as Record<string, Record<string, unknown>>;
  return structuredClone(all[name]);
}

/** Fixture epoch: 2026-06-17 06:00:00 UTC (08:00 in Palma). */
export const T0 = Date.UTC(2026, 5, 17, 6, 0, 0);

function timeUtc(ms: number): string {
  return `${new Date(ms).toISOString().replace('T', ' ').replace('Z', '')} +0000 UTC`;
}

export interface PosOpts {
  mmsi: number;
  lat: number;
  lng: number;
  sog: number;
  cog: number;
  atMs: number;
  heading?: number;
  classB?: boolean;
  navStatus?: number;
  name?: string;
}

export function position(o: PosOpts): Record<string, unknown> {
  const type = o.classB ? 'StandardClassBPositionReport' : 'PositionReport';
  return {
    MessageType: type,
    MetaData: { MMSI: o.mmsi, ShipName: o.name ?? '', latitude: o.lat, longitude: o.lng, time_utc: timeUtc(o.atMs) },
    Message: {
      [type]: {
        UserID: o.mmsi,
        Latitude: o.lat,
        Longitude: o.lng,
        Sog: o.sog,
        Cog: o.cog,
        TrueHeading: o.heading ?? 511,
        NavigationalStatus: o.navStatus ?? 0,
        Valid: true,
      },
    },
  };
}

export function shipStatic(o: { mmsi: number; type: number; lengthM: number; name?: string; destination?: string; atMs: number }): Record<string, unknown> {
  return {
    MessageType: 'ShipStaticData',
    MetaData: { MMSI: o.mmsi, ShipName: o.name ?? '', time_utc: timeUtc(o.atMs) },
    Message: {
      ShipStaticData: {
        UserID: o.mmsi,
        Name: o.name ?? '',
        Type: o.type,
        Destination: o.destination ?? '',
        Dimension: { A: Math.round(o.lengthM * 0.8), B: o.lengthM - Math.round(o.lengthM * 0.8), C: 10, D: 10 },
        Valid: true,
      },
    },
  };
}

export function atonReport(o: { id: number; lat: number; lng: number; offPosition?: boolean; atMs: number; name?: string }): Record<string, unknown> {
  return {
    MessageType: 'AidsToNavigationReport',
    MetaData: { MMSI: o.id, ShipName: o.name ?? 'ATON', time_utc: timeUtc(o.atMs) },
    Message: {
      AidsToNavigationReport: {
        UserID: o.id,
        Name: o.name ?? 'ATON',
        Latitude: o.lat,
        Longitude: o.lng,
        OffPosition: o.offPosition ?? false,
        Valid: true,
      },
    },
  };
}
