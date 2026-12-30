export const IST_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+5:30 (India has no DST)

/**
 * Formats a Date as YYYY-MM-DD in Asia/Kolkata (IST).
 */
export function getIstDateKey(date: Date = new Date()): string {
  const istMs = date.getTime() + IST_OFFSET_MS;
  const shifted = new Date(istMs);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns day of week in IST where 0 = Sunday, 1 = Monday, ..., 6 = Saturday.
 */
export function getIstDayOfWeek(date: Date = new Date()): number {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return shifted.getUTCDay();
}

/**
 * Returns minutes since midnight (0..1439) in IST.
 */
export function getIstMinutesOfDay(date: Date = new Date()): number {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

/**
 * Returns HH:MM string in IST.
 */
export function getIstTimeString(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Formats an ISO timestamp cleanly in IST for user display.
 */
export function formatIstTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  const fmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  return `${fmt.format(date)} IST`;
}

/**
 * Adds integer calendar days to a YYYY-MM-DD date key.
 */
export function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

/**
 * Returns difference in calendar days (a - b) for YYYY-MM-DD keys.
 */
export function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const msA = Date.UTC(ay, am - 1, ad);
  const msB = Date.UTC(by, bm - 1, bd);
  return Math.round((msA - msB) / 86400000);
}

/**
 * Returns the Monday YYYY-MM-DD starting the week that contains `dateKey`.
 */
export function getWeekStartIst(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const offsetToMonday = day === 0 ? -6 : 1 - day;
  return addDays(dateKey, offsetToMonday);
}

/**
 * Parses a validated "HH:MM" 24-hour string into minutes since midnight.
 */
export function parseHHMM(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Determines whether a scheduled IST reminder should fire right now.
 * Uses a generous window (default 15 minutes) so cron jitter or short restarts
 * never miss a reminder, while deduplication keys guarantee once-only delivery.
 */
export function isWithinReminderWindow(
  now: Date,
  targetHHMM: string,
  windowMinutes = 15,
  requiredDayOfWeek?: number
): boolean {
  if (requiredDayOfWeek !== undefined && getIstDayOfWeek(now) !== requiredDayOfWeek) {
    return false;
  }
  const targetMinutes = parseHHMM(targetHHMM);
  if (targetMinutes === null) return false;
  const currentMinutes = getIstMinutesOfDay(now);
  return currentMinutes >= targetMinutes && currentMinutes < targetMinutes + windowMinutes;
}

/**
 * Builds an IST-scoped deduplication key for a reminder slot.
 */
export function buildReminderDedupeKey(
  kind: 'morning' | 'evening_plan' | 'evening' | 'monday_summary',
  dateKey: string
): string {
  return `${kind}:${dateKey}`;
}

/**
 * Formats a YYYY-MM-DD date key into a short human label like "Mon, Dec 21".
 */
export function formatDateKeyShort(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(dt);
}
