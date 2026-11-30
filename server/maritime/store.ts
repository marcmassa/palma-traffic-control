import type { AtoN, Vessel, VesselType } from '../../shared/types.js';
import type { AisAtonReport, AisPositionReport, AisReport, AisStaticReport } from './decode.js';
import { vesselTypeOf } from './decode.js';
import { distanceM, NM_M } from './geo.js';
import { PORTS, type PortDefinition } from './ports.js';
import { DailyPseudonyms, isCommercial } from './privacy.js';

/**
 * FEAT-009 R3, R4, R17, R18: in-memory vessel and AtoN state.
 *
 * Vessels are keyed by their public MMSI when they are commercial (ferry,
 * passenger, cargo, tanker) and by a per-day pseudonym otherwise; a non-commercial
 * vessel's MMSI and name are never stored (R17). A vessel not heard for 30 minutes
 * is dropped (R3). Nothing is written to disk (R18).
 */

export const VESSEL_TTL_MS = 30 * 60_000;
/** A jump implying more than this speed since the previous report is discarded (R4). */
export const MAX_JUMP_KN = 60;
/** Speed samples kept for the recent average speed (R7). */
export const SPEED_WINDOW_MS = 10 * 60_000;
/** Commercial MMSIs (public identifiers) are remembered this long to key their reports. */
const COMMERCIAL_TTL_MS = 24 * 60 * 60_000;

interface StaticInfo {
  type: VesselType;
  lengthM?: number;
  /** Commercial vessels only. */
  name?: string;
  destination?: string;
  atMs: number;
}

interface Entry {
  vessel: Vessel;
  speeds: Array<{ atMs: number; sogKn: number }>;
}

export type UpsertOutcome = 'accepted' | 'discarded' | 'stale';

export interface MaritimeStoreOptions {
  pseudonyms?: DailyPseudonyms;
  ports?: readonly PortDefinition[];
}

export class MaritimeStore {
  private readonly entries = new Map<string, Entry>();
  private readonly statics = new Map<string, StaticInfo>();
  /** Public MMSI → last time it was seen as commercial. */
  private readonly commercial = new Map<string, number>();
  private readonly atonById = new Map<string, AtoN>();
  private readonly pseudonyms: DailyPseudonyms;
  /** Reports discarded by validation (R4), including decode-time discards counted by the caller. */
  discarded = 0;
  /** Epoch ms of the last accepted report (any kind). */
  lastDataMs?: number;

  constructor(opts: MaritimeStoreOptions = {}) {
    this.pseudonyms = opts.pseudonyms ?? new DailyPseudonyms();
    for (const port of opts.ports ?? PORTS) {
      for (const a of port.atons) {
        this.atonById.set(a.id, {
          id: a.id,
          name: a.name,
          lat: a.chartedLat,
          lng: a.chartedLng,
          chartedLat: a.chartedLat,
          chartedLng: a.chartedLng,
          toleranceM: a.toleranceM,
          expectedIntervalSec: a.expectedIntervalSec,
          offPosition: false,
          lastSeen: 0,
          registered: true,
        });
      }
    }
  }

  /** Storage key of an MMSI: itself for known commercial vessels, else today's pseudonym (R17). */
  private keyOf(mmsi: string, nowMs: number): string {
    return this.commercial.has(mmsi) ? mmsi : this.pseudonyms.pseudonym(mmsi, nowMs);
  }

  apply(report: AisReport, nowMs: number): UpsertOutcome {
    if (report.kind === 'position') return this.applyPosition(report, nowMs);
    if (report.kind === 'static') return this.applyStatic(report, nowMs);
    return this.applyAton(report, nowMs);
  }

  private applyStatic(r: AisStaticReport, nowMs: number): UpsertOutcome {
    const prior = this.statics.get(this.keyOf(r.mmsi, nowMs));
    const lengthM = r.lengthM ?? prior?.lengthM;
    const type = r.shipTypeCode !== undefined ? vesselTypeOf(r.shipTypeCode, lengthM) : (prior?.type ?? 'other');
    if (isCommercial(type) && !this.commercial.has(r.mmsi)) {
      // Becomes commercial: move what was kept under today's pseudonym to the public MMSI.
      const pseudo = this.pseudonyms.pseudonym(r.mmsi, nowMs);
      this.commercial.set(r.mmsi, nowMs);
      const entry = this.entries.get(pseudo);
      if (entry) {
        this.entries.delete(pseudo);
        entry.vessel.mmsi = r.mmsi;
        this.entries.set(r.mmsi, entry);
      }
      this.statics.delete(pseudo);
    } else if (!isCommercial(type) && this.commercial.has(r.mmsi)) {
      this.commercial.delete(r.mmsi);
      const entry = this.entries.get(r.mmsi);
      this.entries.delete(r.mmsi);
      this.statics.delete(r.mmsi);
      if (entry) {
        const pseudo = this.pseudonyms.pseudonym(r.mmsi, nowMs);
        entry.vessel.mmsi = pseudo;
        delete entry.vessel.name;
        delete entry.vessel.destination;
        this.entries.set(pseudo, entry);
      }
    }
    if (isCommercial(type)) this.commercial.set(r.mmsi, nowMs);
    const key = this.keyOf(r.mmsi, nowMs);
    const commercial = isCommercial(type);
    const info: StaticInfo = {
      type,
      ...(lengthM !== undefined ? { lengthM } : {}),
      ...(commercial && (r.shipName ?? prior?.name) ? { name: r.shipName ?? prior?.name } : {}),
      ...(commercial && (r.destination ?? prior?.destination) ? { destination: r.destination ?? prior?.destination } : {}),
      atMs: r.atMs,
    };
    this.statics.set(key, info);
    const entry = this.entries.get(key);
    if (entry) this.mergeStatic(entry.vessel, info);
    this.lastDataMs = nowMs;
    return 'accepted';
  }

  private mergeStatic(v: Vessel, info: StaticInfo): void {
    v.type = info.type;
    if (info.lengthM !== undefined) v.lengthM = info.lengthM;
    if (info.name) v.name = info.name;
    else delete v.name;
    if (info.destination) v.destination = info.destination;
    else delete v.destination;
  }

  private applyPosition(r: AisPositionReport, nowMs: number): UpsertOutcome {
    const key = this.keyOf(r.mmsi, nowMs);
    const entry = this.entries.get(key);
    if (entry) {
      const prev = entry.vessel;
      const dtH = (r.atMs - prev.lastSeen) / 3_600_000;
      const distNm = distanceM(prev, r) / NM_M;
      if (dtH < 0) return 'stale';
      // Same timestamp: only a negligible move is a duplicate; anything else is a jump.
      if ((dtH === 0 && distNm > 0.01) || (dtH > 0 && distNm / dtH > MAX_JUMP_KN)) {
        this.discarded++;
        return 'discarded';
      }
    }
    const info = this.statics.get(key);
    const commercial = this.commercial.has(r.mmsi);
    const vessel: Vessel = {
      mmsi: key,
      type: info?.type ?? 'other',
      lat: r.lat,
      lng: r.lng,
      cogDeg: r.cogDeg,
      sogKn: r.sogKn,
      ...(r.headingDeg !== undefined ? { headingDeg: r.headingDeg } : {}),
      lastSeen: r.atMs,
      navStatus: r.navStatus,
      aisClass: r.aisClass,
    };
    if (info) this.mergeStatic(vessel, info);
    if (commercial && !vessel.name && r.shipName) vessel.name = r.shipName;
    if (commercial) this.commercial.set(r.mmsi, nowMs);
    const speeds = entry?.speeds ?? [];
    speeds.push({ atMs: r.atMs, sogKn: r.sogKn });
    while (speeds.length > 0 && r.atMs - speeds[0].atMs > SPEED_WINDOW_MS) speeds.shift();
    this.entries.set(key, { vessel, speeds });
    this.lastDataMs = nowMs;
    return 'accepted';
  }

  private applyAton(r: AisAtonReport, nowMs: number): UpsertOutcome {
    const known = this.atonById.get(r.id);
    if (known && r.atMs < known.lastSeen) return 'stale';
    const aton: AtoN = known
      ? { ...known, lat: r.lat, lng: r.lng, offPosition: r.offPosition, lastSeen: r.atMs }
      : {
          id: r.id,
          name: r.name,
          lat: r.lat,
          lng: r.lng,
          chartedLat: r.lat,
          chartedLng: r.lng,
          toleranceM: 100,
          expectedIntervalSec: 180,
          offPosition: r.offPosition,
          lastSeen: r.atMs,
          registered: false,
        };
    this.atonById.set(r.id, aton);
    this.lastDataMs = nowMs;
    return 'accepted';
  }

  /** Drops vessels (and unregistered AtoNs) not heard for 30 minutes (R3). */
  expire(nowMs: number): number {
    let dropped = 0;
    for (const [key, e] of this.entries) {
      if (nowMs - e.vessel.lastSeen > VESSEL_TTL_MS) {
        this.entries.delete(key);
        dropped++;
      }
    }
    for (const [key, s] of this.statics) if (nowMs - s.atMs > VESSEL_TTL_MS && !this.entries.has(key)) this.statics.delete(key);
    for (const [mmsi, at] of this.commercial) if (nowMs - at > COMMERCIAL_TTL_MS) this.commercial.delete(mmsi);
    for (const [id, a] of this.atonById) if (!a.registered && nowMs - a.lastSeen > VESSEL_TTL_MS) this.atonById.delete(id);
    return dropped;
  }

  vessels(): Vessel[] {
    return [...this.entries.values()].map((e) => structuredClone(e.vessel));
  }

  vessel(id: string): Vessel | undefined {
    const e = this.entries.get(id);
    return e ? structuredClone(e.vessel) : undefined;
  }

  /** Mean speed over the last 10 minutes of reports (R7). */
  averageSpeedKn(id: string): number | undefined {
    const speeds = this.entries.get(id)?.speeds;
    if (!speeds || speeds.length === 0) return undefined;
    return speeds.reduce((s, x) => s + x.sogKn, 0) / speeds.length;
  }

  atons(): AtoN[] {
    return [...this.atonById.values()].map((a) => ({ ...a }));
  }

  get size(): number {
    return this.entries.size;
  }
}
