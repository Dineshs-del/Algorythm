interface TelegramSafeAreaInset {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

interface TelegramWebAppInstance {
  initData?: string;
  viewportHeight?: number;
  viewportStableHeight?: number;
  safeAreaInset?: TelegramSafeAreaInset;
  contentSafeAreaInset?: TelegramSafeAreaInset;
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  setBottomBarColor?: (color: string) => void;
  openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
  onEvent?: (eventType: string, handler: () => void) => void;
  offEvent?: (eventType: string, handler: () => void) => void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppInstance;
    };
  }
}

export interface TelegramInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const PEACH_BG = '#FBE9DA';

export function getTelegramWebApp(): TelegramWebAppInstance | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

/**
 * Returns the raw signed Telegram launch string (never parsed or trusted on the client).
 * Must always be verified by the server using TELEGRAM_BOT_TOKEN.
 */
export function getTelegramInitData(): string {
  const raw = getTelegramWebApp()?.initData;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function isInTelegramMiniApp(): boolean {
  return getTelegramInitData().length > 0;
}

function finiteNonNeg(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function readTelegramSafeInsets(): TelegramInsets {
  const wa = getTelegramWebApp();
  if (!wa || !isInTelegramMiniApp()) {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  const os = wa.safeAreaInset;
  const content = wa.contentSafeAreaInset;
  return {
    top: finiteNonNeg(os?.top) + finiteNonNeg(content?.top),
    right: finiteNonNeg(os?.right) + finiteNonNeg(content?.right),
    bottom: finiteNonNeg(os?.bottom) + finiteNonNeg(content?.bottom),
    left: finiteNonNeg(os?.left) + finiteNonNeg(content?.left),
  };
}

export function getEffectiveViewportHeight(): number {
  const wa = getTelegramWebApp();
  if (wa && isInTelegramMiniApp()) {
    const stable = wa.viewportStableHeight;
    const current = wa.viewportHeight;
    if (typeof stable === 'number' && Number.isFinite(stable) && stable > 100) {
      return Math.round(stable);
    }
    if (typeof current === 'number' && Number.isFinite(current) && current > 100) {
      return Math.round(current);
    }
  }
  return typeof window !== 'undefined' ? window.innerHeight : 760;
}

function syncCssLayoutVars(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const insets = readTelegramSafeInsets();
  root.style.setProperty('--tg-safe-top', `${insets.top}px`);
  root.style.setProperty('--tg-safe-right', `${insets.right}px`);
  root.style.setProperty('--tg-safe-bottom', `${insets.bottom}px`);
  root.style.setProperty('--tg-safe-left', `${insets.left}px`);

  const wa = getTelegramWebApp();
  if (wa && isInTelegramMiniApp()) {
    const h = wa.viewportStableHeight || wa.viewportHeight;
    if (typeof h === 'number' && Number.isFinite(h) && h > 100) {
      root.style.setProperty('--tg-viewport-height', `${Math.round(h)}px`);
    }
  }

  window.dispatchEvent(new Event('tg-layout-changed'));
}

/**
 * Initializes Telegram Mini App UI integration (theme color, expansion, safe areas, viewport).
 * Returns a cleanup callback to detach event listeners.
 */
export function initTelegramMiniApp(): () => void {
  const wa = getTelegramWebApp();
  if (!wa || !isInTelegramMiniApp()) {
    return () => {};
  }

  try {
    wa.ready?.();
    wa.expand?.();
    wa.setHeaderColor?.(PEACH_BG);
    wa.setBackgroundColor?.(PEACH_BG);
    wa.setBottomBarColor?.(PEACH_BG);
  } catch {
    // Older Telegram clients may omit newer color/viewport APIs.
  }

  syncCssLayoutVars();

  const onUpdate = () => syncCssLayoutVars();
  wa.onEvent?.('viewportChanged', onUpdate);
  wa.onEvent?.('safeAreaChanged', onUpdate);
  wa.onEvent?.('contentSafeAreaChanged', onUpdate);

  return () => {
    wa.offEvent?.('viewportChanged', onUpdate);
    wa.offEvent?.('safeAreaChanged', onUpdate);
    wa.offEvent?.('contentSafeAreaChanged', onUpdate);
  };
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Opens an external link (such as LeetCode) outside the Telegram Mini App WebView
 * when running inside Telegram. Returns true if handled via Telegram.WebApp.openLink.
 */
export function openExternalInTelegram(url: string): boolean {
  if (!isSafeHttpUrl(url)) return false;
  const wa = getTelegramWebApp();
  if (wa && isInTelegramMiniApp() && typeof wa.openLink === 'function') {
    wa.openLink(url);
    return true;
  }
  return false;
}
