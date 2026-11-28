/**
 * Public holidays that make a day `sunday-holiday` in Palma (R2): national,
 * Balearic and Palma local, as a static list for 2026–2027 (design).
 * Fixed-date holidays repeat every year; Easter-based ones are listed per year.
 */

/** `MM-DD` holidays observed every year. */
const FIXED_HOLIDAYS: ReadonlyArray<{ monthDay: string; label: string }> = [
  { monthDay: '01-01', label: "Cap d'Any" },
  { monthDay: '01-06', label: 'Reis' },
  { monthDay: '01-20', label: 'Sant Sebastià (Palma)' },
  { monthDay: '03-01', label: 'Dia de les Illes Balears' },
  { monthDay: '05-01', label: 'Festa del Treball' },
  { monthDay: '08-15', label: "L'Assumpció" },
  { monthDay: '10-12', label: 'Festa Nacional' },
  { monthDay: '11-01', label: 'Tots Sants' },
  { monthDay: '12-06', label: 'Dia de la Constitució' },
  { monthDay: '12-08', label: 'La Immaculada' },
  { monthDay: '12-25', label: 'Nadal' },
  { monthDay: '12-26', label: 'Sant Esteve' },
];

/** Easter-based holidays (Holy Thursday, Good Friday, Easter Monday) per year. */
const MOVABLE_HOLIDAYS: ReadonlyArray<{ date: string; label: string }> = [
  { date: '2026-04-02', label: 'Dijous Sant' },
  { date: '2026-04-03', label: 'Divendres Sant' },
  { date: '2026-04-06', label: 'Dilluns de Pasqua' },
  { date: '2027-03-25', label: 'Dijous Sant' },
  { date: '2027-03-26', label: 'Divendres Sant' },
  { date: '2027-03-29', label: 'Dilluns de Pasqua' },
];

const FIXED = new Map(FIXED_HOLIDAYS.map((h) => [h.monthDay, h.label]));
const MOVABLE = new Map(MOVABLE_HOLIDAYS.map((h) => [h.date, h.label]));

/** Holiday name for a local date `YYYY-MM-DD`, or undefined on a working day. */
export function holidayName(localDate: string): string | undefined {
  return MOVABLE.get(localDate) ?? FIXED.get(localDate.slice(5));
}

export function isHoliday(localDate: string): boolean {
  return holidayName(localDate) !== undefined;
}
