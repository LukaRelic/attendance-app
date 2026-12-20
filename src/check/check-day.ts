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
