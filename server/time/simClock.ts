import type { DayType } from '../../shared/types.js';
import { isHoliday } from './holidays.js';

/** Time zone of the simulated clock (R1). */
export const SIM_TIME_ZONE = 'Europe/Madrid';
const HOUR_MS = 3_600_000;

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: SIM_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** UTC offset of Europe/Madrid, cached per UTC hour (DST changes on whole UTC hours). */
const offsetCache = new Map<number, number>();

/** Offset in ms to add to a UTC instant to get Europe/Madrid wall time. */
export function madridOffsetMs(utcMs: number): number {
  const hourKey = Math.floor(utcMs / HOUR_MS);
  const cached = offsetCache.get(hourKey);
  if (cached !== undefined) return cached;
  const p: Record<string, number> = {};
  for (const part of partsFormatter.formatToParts(new Date(hourKey * HOUR_MS))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offset = wallAsUtc - hourKey * HOUR_MS;
  if (offsetCache.size > 10_000) offsetCache.clear();
  offsetCache.set(hourKey, offset);
  return offset;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** ISO-8601 local time with offset, e.g. `2026-06-17T08:15:00+02:00` (R1). */
export function formatMadridIso(utcMs: number): string {
  const offset = madridOffsetMs(utcMs);
  const wall = new Date(Math.floor((utcMs + offset) / 1000) * 1000);
  const sign = offset >= 0 ? '+' : '-';
  const offMin = Math.abs(Math.round(offset / 60_000));
  return (
    `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}` +
    `T${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}:${pad(wall.getUTCSeconds())}` +
    `${sign}${pad(Math.floor(offMin / 60))}:${pad(offMin % 60)}`
  );
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Parses an ISO-8601 date-time. With `Z` or an offset it is an absolute instant;
 * without one it is Europe/Madrid wall time. Returns NaN when invalid.
 */
export function parseSimIso(iso: unknown): number {
  if (typeof iso !== 'string') return Number.NaN;
  const m = ISO_RE.exec(iso.trim());
  if (!m) return Number.NaN;
  const [, y, mo, d, h, mi, s, zone] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s ?? 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return Number.NaN;
  }
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallAsUtc);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) return Number.NaN;
  if (zone === 'Z') return wallAsUtc;
  if (zone) {
    const sign = zone[0] === '-' ? -1 : 1;
    const [oh, om] = zone.slice(1).split(':').map(Number);
    return wallAsUtc - sign * (oh * 60 + om) * 60_000;
  }
  // Local wall time: two passes settle the offset (non-existent DST times move forward).
  let utc = wallAsUtc - madridOffsetMs(wallAsUtc);
  utc = wallAsUtc - madridOffsetMs(utc);
  return utc;
}

/** Local calendar fields of an instant in Europe/Madrid. */
export interface LocalTime {
  /** `YYYY-MM-DD` */
  date: string;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  /** Minutes since local midnight, with fraction (0 ≤ m < 1440). */
  minuteOfDay: number;
}

export function localTime(utcMs: number): LocalTime {
  const wall = new Date(utcMs + madridOffsetMs(utcMs));
  return {
    date: `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`,
    weekday: wall.getUTCDay(),
    minuteOfDay:
      wall.getUTCHours() * 60 + wall.getUTCMinutes() + (wall.getUTCSeconds() + wall.getUTCMilliseconds() / 1000) / 60,
  };
}

/** Day type of a local date: Balearic holidays count as `sunday-holiday` (R2). */
export function dayTypeOf(localDate: string, weekday: number): DayType {
  if (weekday === 0 || isHoliday(localDate)) return 'sunday-holiday';
  if (weekday === 6) return 'saturday';
  return 'weekday';
}

/** Simulated date and time of the engine (R1, R2, R7). Its whole state is one number. */
export class SimClock {
  private utcMs: number;

  constructor(startIso: string) {
    const ms = parseSimIso(startIso);
    if (!Number.isFinite(ms)) throw new RangeError(`Invalid ISO date-time: ${startIso}`);
    this.utcMs = ms;
  }

  /** Advances by exactly `sec` simulated seconds (R1). */
  advance(sec: number): void {
    if (Number.isFinite(sec) && sec > 0) this.utcMs += sec * 1000;
  }

  /** Jumps to `iso` (R7). Throws on an invalid date. */
  set(iso: string): void {
    const ms = parseSimIso(iso);
    if (!Number.isFinite(ms)) throw new RangeError(`Invalid ISO date-time: ${iso}`);
    this.utcMs = ms;
  }

  get ms(): number {
    return this.utcMs;
  }

  /** ISO-8601 local time in Europe/Madrid (R1). */
  get iso(): string {
    return formatMadridIso(this.utcMs);
  }

  get local(): LocalTime {
    return localTime(this.utcMs);
  }

  get dayType(): DayType {
    const { date, weekday } = this.local;
    return dayTypeOf(date, weekday);
  }

  /** Local quarter-hour of the day, 0..95. */
  get quarterHour(): number {
    return Math.min(95, Math.floor(this.local.minuteOfDay / 15));
  }

  /** `HH:MM` local time, the legacy `simTimeLabel`. */
  get label(): string {
    return this.iso.slice(11, 16);
  }

  clone(): SimClock {
    const copy = Object.create(SimClock.prototype) as SimClock;
    copy.utcMs = this.utcMs;
    return copy;
  }
}
