export const CHECK_TIME_ZONE = 'Europe/Vienna';
export const CHECK_CLOSES_AT_HOUR = 6;

export type CheckDate = string;

export const CHECK_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const viennaDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: CHECK_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

export function viennaDateTime(instant: Date): { date: CheckDate; hour: number; minute: number } {
  const parts = Object.fromEntries(
    viennaDateTimeFormatter.formatToParts(instant).map(({ type, value }) => [type, value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute)
  };
}

export function addDays(date: CheckDate, days: number): CheckDate {
  const [year, month, day] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, day! + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

/** The date if `value` is YYYY-MM-DD and a real calendar date, otherwise null. */
export function parseCheckDate(value: string): CheckDate | null {
  if (!CHECK_DATE_PATTERN.test(value)) return null;
  const [year = 0, month = 0, day = 0] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  // Day 0 of the next month is the last day of this month.
  const date = new Date(0);
  date.setUTCFullYear(year, month, 0);
  return day <= date.getUTCDate() ? value : null;
}

export function openCheckDate(now: Date): CheckDate {
  const { date, hour } = viennaDateTime(now);
  return hour >= CHECK_CLOSES_AT_HOUR ? date : addDays(date, -1);
}

export function lastClosedCheckDate(now: Date): CheckDate {
  return addDays(openCheckDate(now), -1);
}

export function isCheckOpen(date: CheckDate, now: Date): boolean {
  return date === openCheckDate(now);
}

export function formatTime(instant: Date): string {
  return new Intl.DateTimeFormat('de-AT', {
    timeZone: CHECK_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(instant);
}

export function formatDate(date: CheckDate): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('de-AT', {
    timeZone: CHECK_TIME_ZONE,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(new Date(Date.UTC(year!, month! - 1, day)));
}

const VIENNA_UTC_OFFSET_HOURS = [1, 2] as const;

/** The UTC instant of `hour`:00 Vienna time on `date`, across DST changes. */
export function viennaInstant(date: CheckDate, hour: number): Date {
  const [year, month, day] = date.split('-').map(Number);
  for (const offset of VIENNA_UTC_OFFSET_HOURS) {
    const candidate = new Date(Date.UTC(year!, month! - 1, day, hour - offset));
    const local = viennaDateTime(candidate);
    if (local.date === date && local.hour === hour && local.minute === 0) return candidate;
  }
  throw new RangeError('No Vienna instant for this date and hour');
}

/** The window of a check: [06:00 on date, 06:00 on date + 1) in Vienna. */
export function checkWindow(date: CheckDate): { start: Date; end: Date } {
  return {
    start: viennaInstant(date, CHECK_CLOSES_AT_HOUR),
    end: viennaInstant(addDays(date, 1), CHECK_CLOSES_AT_HOUR)
  };
}

const weekdayDateFormatter = new Intl.DateTimeFormat('de-AT', {
  timeZone: CHECK_TIME_ZONE,
  weekday: 'short',
  day: '2-digit',
  month: '2-digit'
});

/** Short weekday and date in Vienna, for example "Mo., 11.01.". */
export function formatWeekdayDate(instant: Date): string {
  const parts = new Map(weekdayDateFormatter.formatToParts(instant).map((part) => [part.type, part.value]));
  const weekday = (parts.get('weekday') ?? '').replace(/\.$/, '');
  return `${weekday}., ${parts.get('day')}.${parts.get('month')}.`;
}
