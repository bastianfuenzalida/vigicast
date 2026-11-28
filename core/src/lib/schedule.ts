import type { ScheduleWindow } from '../db/schema.js';

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Weekday (0=Sun) and minutes since midnight of `date` in time zone `tz`. */
export function zonedParts(date: Date, tz: string): { weekday: number; minutes: number } {
  const parts = formatter(tz).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  return { weekday: WEEKDAYS[get('weekday')] ?? 0, minutes: hour * 60 + Number(get('minute')) };
}

export function parseHHMM(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return 0;
  return Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2]));
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * True when `date` falls inside any window. Null/empty schedule = always active.
 * Windows where from > to span midnight (e.g. 22:00–06:00); the part after midnight belongs to
 * the day the window started.
 */
export function isWithinSchedule(
  windows: ScheduleWindow[] | null | undefined,
  date: Date,
  tz: string,
): boolean {
  if (!windows || windows.length === 0) return true;
  const { weekday, minutes } = zonedParts(date, tz);
  return windows.some((w) => {
    const days = w.days && w.days.length > 0 ? w.days : [0, 1, 2, 3, 4, 5, 6];
    const from = parseHHMM(w.from);
    const to = parseHHMM(w.to);
    if (from === to) return days.includes(weekday);
    if (from < to) return days.includes(weekday) && minutes >= from && minutes < to;
    return (
      (days.includes(weekday) && minutes >= from) ||
      (days.includes((weekday + 6) % 7) && minutes < to)
    );
  });
}
