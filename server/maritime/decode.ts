import type { NavStatus, VesselType } from '../../shared/types.js';

/**
 * FEAT-009 R3, R4: normalises aisstream.io messages into vessel, static and AtoN
 * reports, and discards invalid ones (bad MMSI, position out of range, AIS
 * "not available" values). The 60-knot jump rule needs the previous report and
 * lives in the store. Nothing here logs or keeps identifiers (R17).
 */

/** Position report (messages 1/2/3/18/19). */
export interface AisPositionReport {
  kind: 'position';
  mmsi: string;
  lat: number;
  lng: number;
  cogDeg: number;
  sogKn: number;
  /** Absent when the transponder reports 511 (no heading sensor). */
  headingDeg?: number;
  navStatus: NavStatus;
  aisClass: 'A' | 'B';
  atMs: number;
  /** Name from the provider's metadata (kept only for commercial vessels). */
  shipName?: string;
}

/** Static and voyage data (messages 5/24, extended class B 19). */
export interface AisStaticReport {
  kind: 'static';
  mmsi: string;
  shipName?: string;
  shipTypeCode?: number;
  lengthM?: number;
  destination?: string;
  atMs: number;
}

/** Aid to navigation report (message 21). */
export interface AisAtonReport {
  kind: 'aton';
  id: string;
  name: string;
  lat: number;
  lng: number;
  offPosition: boolean;
  atMs: number;
}

export type AisReport = AisPositionReport | AisStaticReport | AisAtonReport;

export type DecodeResult =
  | { ok: true; reports: AisReport[] }
  | { ok: false; reason: 'invalid-mmsi' | 'out-of-range' | 'not-available' | 'malformed' | 'ignored' }
  | { ok: false; reason: 'provider-error'; error: string };

/** AIS "not available" sentinels (ITU-R M.1371). */
export const NA = { lat: 91, lng: 181, sog: 102.3, cog: 360, heading: 511 } as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/@+$/g, '').trim();
  return t ? t.slice(0, 40) : undefined;
};

/** Ship station MMSI: 9 digits, MID 201–775 (R4). */
export function isValidVesselMmsi(mmsi: number | string | undefined): boolean {
  const s = String(mmsi ?? '');
  if (!/^\d{9}$/.test(s)) return false;
  const mid = Number(s.slice(0, 3));
  return mid >= 201 && mid <= 775;
}

/** AtoN MMSI: 99 + MID + 4 digits (R4). */
export function isValidAtonMmsi(mmsi: number | string | undefined): boolean {
  const s = String(mmsi ?? '');
  if (!/^99\d{7}$/.test(s)) return false;
  const mid = Number(s.slice(2, 5));
  return mid >= 201 && mid <= 775;
}

function navStatusOf(code: number | undefined): NavStatus {
  if (code === 0 || code === 8) return 'underway';
  if (code === 1) return 'anchored';
  if (code === 5) return 'moored';
  return 'other';
}

/** Ship type from the AIS type code and length (design: ferries vs cruise ships by length). */
export function vesselTypeOf(code: number | undefined, lengthM: number | undefined): VesselType {
  if (code === undefined) return 'other';
  if (code >= 60 && code <= 69) return lengthM !== undefined && lengthM >= 250 ? 'passenger' : 'ferry';
  if (code >= 70 && code <= 79) return 'cargo';
  if (code >= 80 && code <= 89) return 'tanker';
  if (code === 36 || code === 37) return 'pleasure';
  return 'other';
}

function lengthOf(dim: unknown): number | undefined {
  if (!isObj(dim)) return undefined;
  const a = num(dim.A) ?? 0;
  const b = num(dim.B) ?? 0;
  const l = a + b;
  return l > 0 && l < 500 ? l : undefined;
}

/** aisstream.io `MetaData.time_utc` ("2026-11-30 08:15:02.123 +0000 UTC"); falls back to receive time. */
function timeOf(meta: Obj | undefined, nowMs: number): number {
  const raw = typeof meta?.time_utc === 'string' ? meta.time_utc : undefined;
  if (raw) {
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?/.exec(raw);
    if (m) {
      const ms = Date.parse(`${m[1]}T${m[2]}${(m[3] ?? '').slice(0, 4)}Z`);
      // A provider clock far from ours is not trusted (the 60-kn rule depends on it).
      if (Number.isFinite(ms) && Math.abs(ms - nowMs) < 10 * 60_000) return ms;
    }
  }
  return nowMs;
}

function position(
  body: Obj,
  meta: Obj | undefined,
  aisClass: 'A' | 'B',
  nowMs: number
): DecodeResult {
  const mmsi = num(body.UserID) ?? num(meta?.MMSI);
  if (!isValidVesselMmsi(mmsi)) return { ok: false, reason: 'invalid-mmsi' };
  const lat = num(body.Latitude);
  const lng = num(body.Longitude);
  const sog = num(body.Sog);
  const cog = num(body.Cog);
  if (lat === undefined || lng === undefined || sog === undefined || cog === undefined) {
    return { ok: false, reason: 'malformed' };
  }
  if (lat === NA.lat || lng === NA.lng || sog >= NA.sog - 1e-6 || cog >= NA.cog) return { ok: false, reason: 'not-available' };
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180 || sog < 0 || cog < 0) return { ok: false, reason: 'out-of-range' };
  const heading = num(body.TrueHeading);
  const report: AisPositionReport = {
    kind: 'position',
    mmsi: String(mmsi),
    lat,
    lng,
    cogDeg: cog,
    sogKn: sog,
    ...(heading !== undefined && heading >= 0 && heading < 360 ? { headingDeg: heading } : {}),
    navStatus: navStatusOf(num(body.NavigationalStatus)),
    aisClass,
    atMs: timeOf(meta, nowMs),
    ...(str(meta?.ShipName) ? { shipName: str(meta?.ShipName) } : {}),
  };
  return { ok: true, reports: [report] };
}

/** Decodes one aisstream.io message (already JSON-parsed). */
export function decodeAisStream(raw: unknown, nowMs: number): DecodeResult {
  if (!isObj(raw)) return { ok: false, reason: 'malformed' };
  if (typeof raw.error === 'string') return { ok: false, reason: 'provider-error', error: raw.error };
  const type = raw.MessageType;
  const meta = isObj(raw.MetaData) ? raw.MetaData : undefined;
  const message = isObj(raw.Message) ? raw.Message : undefined;
  if (typeof type !== 'string' || !message) return { ok: false, reason: 'malformed' };
  const body = message[type];
  if (!isObj(body)) return { ok: false, reason: 'malformed' };

  switch (type) {
    case 'PositionReport':
      return position(body, meta, 'A', nowMs);
    case 'StandardClassBPositionReport':
      return position(body, meta, 'B', nowMs);
    case 'ExtendedClassBPositionReport': {
      const pos = position(body, meta, 'B', nowMs);
      if (!pos.ok) return pos;
      const p = pos.reports[0] as AisPositionReport;
      const stat: AisStaticReport = {
        kind: 'static',
        mmsi: p.mmsi,
        ...(str(body.Name) ? { shipName: str(body.Name) } : {}),
        ...(num(body.Type) !== undefined ? { shipTypeCode: num(body.Type) } : {}),
        ...(lengthOf(body.Dimension) ? { lengthM: lengthOf(body.Dimension) } : {}),
        atMs: p.atMs,
      };
      return { ok: true, reports: [stat, p] };
    }
    case 'ShipStaticData':
    case 'StaticDataReport': {
      const mmsi = num(body.UserID) ?? num(meta?.MMSI);
      if (!isValidVesselMmsi(mmsi)) return { ok: false, reason: 'invalid-mmsi' };
      const reportA = isObj(body.ReportA) ? body.ReportA : undefined;
      const reportB = isObj(body.ReportB) ? body.ReportB : undefined;
      const name = str(body.Name) ?? (reportA?.Valid !== false ? str(reportA?.Name) : undefined);
      const typeCode = num(body.Type) ?? (reportB?.Valid !== false ? num(reportB?.ShipType) : undefined);
      const lengthM = lengthOf(body.Dimension) ?? (reportB?.Valid !== false ? lengthOf(reportB?.Dimension) : undefined);
      const stat: AisStaticReport = {
        kind: 'static',
        mmsi: String(mmsi),
        ...(name ? { shipName: name } : {}),
        ...(typeCode !== undefined && typeCode > 0 ? { shipTypeCode: typeCode } : {}),
        ...(lengthM ? { lengthM } : {}),
        ...(str(body.Destination) ? { destination: str(body.Destination) } : {}),
        atMs: timeOf(meta, nowMs),
      };
      return { ok: true, reports: [stat] };
    }
    case 'AidsToNavigationReport': {
      const id = num(body.UserID) ?? num(meta?.MMSI);
      if (!isValidAtonMmsi(id)) return { ok: false, reason: 'invalid-mmsi' };
      const lat = num(body.Latitude);
      const lng = num(body.Longitude);
      if (lat === undefined || lng === undefined) return { ok: false, reason: 'malformed' };
      if (lat === NA.lat || lng === NA.lng) return { ok: false, reason: 'not-available' };
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return { ok: false, reason: 'out-of-range' };
      const aton: AisAtonReport = {
        kind: 'aton',
        id: String(id),
        name: str(body.Name) ?? str(meta?.ShipName) ?? String(id),
        lat,
        lng,
        offPosition: body.OffPosition === true,
        atMs: timeOf(meta, nowMs),
      };
      return { ok: true, reports: [aton] };
    }
    default:
      return { ok: false, reason: 'ignored' };
  }
}
