export const CAIRO_TIMEZONE = 'Africa/Cairo';
const DAY_MS = 24 * 60 * 60 * 1000;

export function getCairoDateString(nowMs: number = Date.now()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: CAIRO_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date(nowMs));
}

export function formatCairoDateTime(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: CAIRO_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function addDaysMs(startMs: number, days: number): number {
  return startMs + days * DAY_MS;
}

export function getRecentCairoDates(count: number, nowMs: number = Date.now()): string[] {
  const dates: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    dates.push(getCairoDateString(nowMs - i * DAY_MS));
  }
  return dates;
}
