export type BunnyMode = 'large' | 'header' | 'compact';

export const AUTO_SYNC_COOLDOWN_MS = 5 * 60 * 1000;
export const AUTO_SYNC_STORAGE_KEY = 'algorythm_last_auto_sync_ms';

export const BUNNY_FRAME_FOV_DEG = 34;
export const BUNNY_TARGET_Y = 1.18;
export const BUNNY_TARGET_X = 0.05;

export interface BunnyFraming {
  distance: number;
  targetX: number;
  targetY: number;
  cameraY: number;
}

/**
 * Exact bounding-box camera distance so the entire bunny (both ear tips, dome,
 * soft contact shadow, and peak hop height) stays inside ANY viewport aspect ratio.
 */
export function computeBunnyFraming(aspect: number, mode: BunnyMode | 'preview'): BunnyFraming {
  const safeAspect = Math.max(0.25, Number.isFinite(aspect) ? aspect : 1);
  const halfFovRad = ((BUNNY_FRAME_FOV_DEG / 2) * Math.PI) / 180;
  const tanHalfV = Math.tan(halfFovRad);
  const tanHalfH = tanHalfV * safeAspect;

  // Dome bottom y=0 (shadow slightly below), left/right ear peak y≈2.30 (hop peak y≈2.66),
  // X spans roughly [-1.08, +1.18] including right-leaning ear tip.
  const halfH = mode === 'preview' ? 1.42 : mode === 'compact' ? 1.38 : 1.34;
  const halfW = mode === 'preview' ? 1.34 : 1.28;
  const pad = mode === 'preview' ? 1.1 : mode === 'header' ? 1.03 : 1.05;

  const distV = (halfH * pad) / tanHalfV;
  const distH = (halfW * pad) / tanHalfH;
  // Offset forward for the front face of the dome (z ≈ +0.97)
  const frontDepthOffset = 0.65;
  const distance = Math.max(distV, distH) + frontDepthOffset;

  return {
    distance,
    targetX: BUNNY_TARGET_X,
    targetY: BUNNY_TARGET_Y,
    cameraY: BUNNY_TARGET_Y + distance * 0.06,
  };
}

export interface AutoSyncCheckInput {
  nowMs: number;
  lastAttemptMs: number;
  lastSuccessfulSyncIso?: string | null;
  isAuthenticated: boolean;
  isOnline: boolean;
  leetcodeConfigured: boolean;
  isSyncing: boolean;
  cooldownMs?: number;
}

/**
 * Returns true if returning to the app should kick off a non-blocking background sync.
 * Respects a 5-minute cooldown across both manual and automatic sync attempts.
 */
export function shouldAutoSync(input: AutoSyncCheckInput): boolean {
  const {
    nowMs,
    lastAttemptMs,
    lastSuccessfulSyncIso,
    isAuthenticated,
    isOnline,
    leetcodeConfigured,
    isSyncing,
    cooldownMs = AUTO_SYNC_COOLDOWN_MS,
  } = input;

  if (!isAuthenticated || !isOnline || !leetcodeConfigured || isSyncing) {
    return false;
  }

  let latestMs = Number.isFinite(lastAttemptMs) ? lastAttemptMs : 0;
  if (lastSuccessfulSyncIso) {
    const parsed = Date.parse(lastSuccessfulSyncIso);
    if (Number.isFinite(parsed) && parsed > latestMs) {
      latestMs = parsed;
    }
  }

  if (latestMs <= 0) return true;
  return nowMs - latestMs >= cooldownMs;
}

export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Computes safe viewport margins so the floating corner bunny never covers
 * the mobile bottom tabs, top bar, desktop sidebar, or chat message box.
 */
export function computeSafeInsets(
  viewportWidth: number,
  screen: 'today' | 'chat' | 'progress' | 'solved' | 'settings',
  extra?: Partial<SafeInsets>
): SafeInsets {
  const eTop = extra?.top ?? 0;
  const eRight = extra?.right ?? 0;
  const eBottom = extra?.bottom ?? 0;
  const eLeft = extra?.left ?? 0;
  const isDesktop = viewportWidth >= 1024;
  if (isDesktop) {
    return {
      top: 16 + eTop,
      right: 16 + eRight,
      bottom: (screen === 'chat' ? 112 : 18) + eBottom,
      left: 248 + 16 + eLeft,
    };
  }
  return {
    top: 54 + 10 + eTop,
    right: 10 + eRight,
    bottom: (screen === 'chat' ? 152 : 62 + 12) + eBottom,
    left: 10 + eLeft,
  };
}

export function clampBunnyPosition(params: {
  x: number;
  y: number;
  size: number;
  viewportWidth: number;
  viewportHeight: number;
  insets: SafeInsets;
}): { x: number; y: number } {
  const { x, y, size, viewportWidth, viewportHeight, insets } = params;
  const minX = insets.left;
  const maxX = Math.max(minX, viewportWidth - insets.right - size);
  const minY = insets.top;
  const maxY = Math.max(minY, viewportHeight - insets.bottom - size);
  return {
    x: Math.min(maxX, Math.max(minX, x)),
    y: Math.min(maxY, Math.max(minY, y)),
  };
}

export function snapBunnyToNearestEdge(params: {
  x: number;
  size: number;
  viewportWidth: number;
  insets: SafeInsets;
}): { x: number; side: 'left' | 'right' } {
  const { x, size, viewportWidth, insets } = params;
  const minX = insets.left;
  const maxX = Math.max(minX, viewportWidth - insets.right - size);
  const usableMid = (minX + maxX) / 2;
  if (x <= usableMid) {
    return { x: minX, side: 'left' };
  }
  return { x: maxX, side: 'right' };
}

export interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function rectOverlapArea(a: SimpleRect, b: SimpleRect): number {
  const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return xOverlap * yOverlap;
}

/**
 * Picks the corner position with minimum overlap against visible interactive controls
 * while preferring the user's preferred slot when it has zero overlap.
 */
export function pickNonOverlappingCorner(params: {
  preferred: { x: number; y: number; side: 'left' | 'right' };
  size: number;
  viewportWidth: number;
  viewportHeight: number;
  insets: SafeInsets;
  obstacles: SimpleRect[];
}): { x: number; y: number; side: 'left' | 'right' } {
  const { preferred, size, viewportWidth, viewportHeight, insets, obstacles } = params;
  const minX = insets.left;
  const maxX = Math.max(minX, viewportWidth - insets.right - size);
  const minY = insets.top;
  const maxY = Math.max(minY, viewportHeight - insets.bottom - size);

  const candidates: Array<{ x: number; y: number; side: 'left' | 'right' }> = [
    preferred,
    { x: maxX, y: minY, side: 'right' },
    { x: maxX, y: maxY, side: 'right' },
    { x: minX, y: maxY, side: 'left' },
    { x: minX, y: minY, side: 'left' },
  ];

  const pad = 4;
  let best = candidates[0];
  let bestScore = Infinity;

  for (const c of candidates) {
    const r: SimpleRect = {
      left: c.x - pad,
      top: c.y - pad,
      right: c.x + size + pad,
      bottom: c.y + size + pad,
    };
    let score = 0;
    for (const obs of obstacles) {
      score += rectOverlapArea(r, obs);
    }
    if (score === 0) {
      return c;
    }
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }

  return best;
}
