import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { CoachStore } from '../shared/db-interface.ts';

export const SESSION_COOKIE_NAME = 'lc_coach_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

export function hashPassphrase(passphrase: string, saltHex?: string): { hash: string; salt: string } {
  const salt = saltHex ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passphrase, Buffer.from(salt, 'hex'), 64);
  return { hash: derived.toString('hex'), salt };
}

export function safeCompareHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

export function getEnvPassphrase(): string | null {
  const raw = process.env.APP_PASSPHRASE?.trim();
  return raw ? raw : null;
}

export function isSameOriginOrCustomHeader(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return true;
  }
  // Custom header check blocks simple cross-site form posts
  if (req.headers['x-requested-with'] === 'LeetCodeCoach') {
    return true;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim().toLowerCase();
    const reqHost = String(req.headers.host ?? '').toLowerCase();
    return originHost === reqHost || (Boolean(forwardedHost) && originHost === forwardedHost);
  } catch {
    return false;
  }
}

export function setSessionCookie(res: Response, token: string): void {
  const expires = new Date(Date.now() + SESSION_TTL_MS);
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  // Emit HttpOnly; Secure; SameSite=None; Partitioned so iframe preview + HTTPS work cleanly
  const isHttps = Boolean(process.env.APP_URL?.startsWith('https://')) || process.env.NODE_ENV === 'production';
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    `Expires=${expires.toUTCString()}`,
    'HttpOnly',
    isHttps ? 'Secure' : 'Secure',
    'SameSite=None',
    'Partitioned',
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

export async function getAuthStatus(store: CoachStore, req: Request) {
  const envPass = getEnvPassphrase();
  const stored = await store.getAuthConfig();
  const needsSetup = !envPass && !stored;
  const authenticated = await isRequestAuthenticated(store, req);
  return {
    authenticated,
    needsSetup,
    passphraseSource: envPass ? 'env' : stored ? 'setup' : 'unset',
  };
}

export async function verifyPassphrase(store: CoachStore, candidate: string): Promise<boolean> {
  if (!candidate) return false;
  const envPass = getEnvPassphrase();
  if (envPass) {
    // Configured env passphrase always overrides any claimed setup hash
    return safeCompareStrings(candidate, envPass);
  }
  const stored = await store.getAuthConfig();
  if (!stored) return false;
  const { hash } = hashPassphrase(candidate, stored.salt);
  return safeCompareHex(hash, stored.passphraseHash);
}

export async function issueSession(store: CoachStore, res: Response): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await store.createSession(tokenHash, expiresAt);
  setSessionCookie(res, rawToken);
  return rawToken;
}

export async function revokeSession(store: CoachStore, req: Request, res: Response): Promise<void> {
  const cookies = parseCookieHeader(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (rawToken) {
    await store.deleteSession(sha256Hex(rawToken));
  }
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) await store.deleteSession(sha256Hex(bearer));
  }
  clearSessionCookie(res);
}

export async function isRequestAuthenticated(store: CoachStore, req: Request): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && (await store.hasValidSession(sha256Hex(token), nowIso))) {
      return true;
    }
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken && (await store.hasValidSession(sha256Hex(cookieToken), nowIso))) {
    return true;
  }
  return false;
}

export function requireAuth(store: CoachStore) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!isSameOriginOrCustomHeader(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.' });
        return;
      }
      const ok = await isRequestAuthenticated(store, req);
      if (!ok) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function verifyMcpToken(req: Request): { ok: boolean; status: number; error?: string } {
  const configured = process.env.MCP_TOKEN?.trim();
  if (!configured) {
    return {
      ok: false,
      status: 503,
      error: 'MCP_TOKEN is not configured on the server.',
    };
  }
  const authHeader = req.headers.authorization;
  let presented = '';
  if (authHeader?.startsWith('Bearer ')) {
    presented = authHeader.slice(7).trim();
  } else if (typeof req.headers['x-mcp-token'] === 'string') {
    presented = req.headers['x-mcp-token'].trim();
  }
  if (!presented || !safeCompareStrings(presented, configured)) {
    return { ok: false, status: 401, error: 'Invalid or missing MCP bearer token.' };
  }
  return { ok: true, status: 200 };
}
