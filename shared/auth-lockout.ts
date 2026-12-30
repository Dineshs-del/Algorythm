import type { CoachStore } from './db-interface.ts';
import type { LoginAttemptRecord } from './types.ts';

export const LOGIN_MAX_FAILURES_PER_IP = 5;
export const LOGIN_MAX_FAILURES_GLOBAL = 15;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 min window
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 min lockout

export interface LockoutCheckResult {
  locked: boolean;
  retryAfterSeconds: number;
  message: string | null;
}

export async function hashClientIdentifier(rawIp: string): Promise<string> {
  const input = (rawIp || 'unknown').trim().toLowerCase().slice(0, 128);
  const data = new TextEncoder().encode(`algorythm-login:${input}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `ip:${hex.slice(0, 24)}`;
}

function formatWaitMinutes(seconds: number): string {
  const mins = Math.max(1, Math.ceil(seconds / 60));
  return `${mins} min`;
}

function checkRecord(record: LoginAttemptRecord | null, nowMs: number): LockoutCheckResult | null {
  if (!record || !record.lockedUntil) return null;
  const untilMs = Date.parse(record.lockedUntil);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return null;
  const retryAfterSeconds = Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
  return {
    locked: true,
    retryAfterSeconds,
    message: `Too many wrong attempts. Try again in ${formatWaitMinutes(retryAfterSeconds)}.`,
  };
}

export async function checkLoginLockout(
  store: CoachStore,
  ipKey: string,
  nowMs = Date.now()
): Promise<LockoutCheckResult> {
  const [ipRec, globalRec] = await Promise.all([
    store.getLoginAttempt(ipKey),
    store.getLoginAttempt('global'),
  ]);
  const ipLock = checkRecord(ipRec, nowMs);
  if (ipLock) return ipLock;
  const globalLock = checkRecord(globalRec, nowMs);
  if (globalLock) return globalLock;
  return { locked: false, retryAfterSeconds: 0, message: null };
}

function nextFailureRecord(
  existing: LoginAttemptRecord | null,
  key: string,
  maxFailures: number,
  nowMs: number
): LoginAttemptRecord {
  const nowIso = new Date(nowMs).toISOString();
  const windowStart = existing?.firstFailedAt ? Date.parse(existing.firstFailedAt) : NaN;
  const windowExpired = !Number.isFinite(windowStart) || nowMs - windowStart > LOGIN_WINDOW_MS;
  const prevLockMs = existing?.lockedUntil ? Date.parse(existing.lockedUntil) : NaN;
  const lockExpired = Number.isFinite(prevLockMs) && prevLockMs <= nowMs;

  if (windowExpired || lockExpired) {
    const failedCount = 1;
    const lockedUntil = failedCount >= maxFailures ? new Date(nowMs + LOGIN_LOCKOUT_MS).toISOString() : null;
    return {
      key,
      failedCount,
      firstFailedAt: nowIso,
      lockedUntil,
      updatedAt: nowIso,
    };
  }

  const failedCount = (existing?.failedCount ?? 0) + 1;
  const lockedUntil =
    failedCount >= maxFailures
      ? new Date(nowMs + LOGIN_LOCKOUT_MS).toISOString()
      : existing?.lockedUntil ?? null;

  return {
    key,
    failedCount,
    firstFailedAt: existing?.firstFailedAt ?? nowIso,
    lockedUntil,
    updatedAt: nowIso,
  };
}

export async function recordFailedLogin(
  store: CoachStore,
  ipKey: string,
  nowMs = Date.now()
): Promise<LockoutCheckResult> {
  const [ipRec, globalRec] = await Promise.all([
    store.getLoginAttempt(ipKey),
    store.getLoginAttempt('global'),
  ]);

  const nextIp = nextFailureRecord(ipRec, ipKey, LOGIN_MAX_FAILURES_PER_IP, nowMs);
  const nextGlobal = nextFailureRecord(globalRec, 'global', LOGIN_MAX_FAILURES_GLOBAL, nowMs);

  await Promise.all([
    store.upsertLoginAttempt(nextIp),
    store.upsertLoginAttempt(nextGlobal),
  ]);

  const ipLock = checkRecord(nextIp, nowMs);
  if (ipLock) return ipLock;
  const globalLock = checkRecord(nextGlobal, nowMs);
  if (globalLock) return globalLock;
  return { locked: false, retryAfterSeconds: 0, message: null };
}

export async function clearFailedLogins(store: CoachStore, ipKey: string): Promise<void> {
  await Promise.all([
    store.deleteLoginAttempt(ipKey),
    store.deleteLoginAttempt('global'),
  ]);
}
