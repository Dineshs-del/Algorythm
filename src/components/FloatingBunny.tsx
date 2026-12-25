import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AvatarMood } from '../../shared/types.ts';
import {
  clampBunnyPosition,
  computeSafeInsets,
  pickNonOverlappingCorner,
  snapBunnyToNearestEdge,
  type BunnyMode,
  type SimpleRect,
} from '../lib/bunny-layout.ts';
import { getEffectiveViewportHeight, readTelegramSafeInsets } from '../lib/telegram-miniapp.ts';
import { AlgorythmBunnySlot } from './AlgorythmBunnySlot.tsx';

export type AppScreen = 'today' | 'chat' | 'progress' | 'solved' | 'settings';

interface SavedCornerPref {
  side: 'left' | 'right';
  yRatio: number; // 0..1 within safe vertical band
  userPlaced?: boolean;
}

const CORNER_STORAGE_KEY = 'algorythm_bunny_corner_v2';
const DRAG_THRESHOLD_PX = 6;

function readSavedCorner(viewportWidth: number): SavedCornerPref {
  try {
    const raw = window.localStorage.getItem(CORNER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedCornerPref>;
      if (
        (parsed.side === 'left' || parsed.side === 'right') &&
        typeof parsed.yRatio === 'number' &&
        Number.isFinite(parsed.yRatio)
      ) {
        return {
          side: parsed.side,
          yRatio: Math.min(1, Math.max(0, parsed.yRatio)),
          userPlaced: Boolean(parsed.userPlaced),
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  // On mobile default to top-right (open air beside page title); on desktop bottom-right.
  return viewportWidth < 1024
    ? { side: 'right', yRatio: 0.0, userPlaced: false }
    : { side: 'right', yRatio: 0.96, userPlaced: false };
}

function saveCorner(pref: SavedCornerPref): void {
  try {
    window.localStorage.setItem(CORNER_STORAGE_KEY, JSON.stringify(pref));
  } catch {
    // ignore storage errors
  }
}

function getCompactSize(viewportWidth: number): number {
  return viewportWidth >= 1024 ? 72 : 56;
}

function collectVisibleControlRects(): SimpleRect[] {
  const main = document.querySelector('main');
  if (!main) return [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const nodes = main.querySelectorAll('button, a[href], select, textarea, input');
  const rects: SimpleRect[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i] as HTMLElement;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
    rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
  return rects;
}

interface FloatingBunnyProps {
  screen: AppScreen;
  mood: AvatarMood;
  bubbleText: string | null;
  todayAnchorRef: React.RefObject<HTMLDivElement | null>;
  chatAnchorRef: React.RefObject<HTMLDivElement | null>;
  onOpenChat: () => void;
}

/**
 * One persistent shared 3D bunny canvas across the entire app:
 * - Large inside Today's hero card when at the top of Today
 * - Shrinks smoothly to a small draggable corner bunny when scrolled or on Progress/Settings
 * - Sits compactly at the top of Chat in the header anchor
 */
export function FloatingBunny({
  screen,
  mood,
  bubbleText,
  todayAnchorRef,
  chatAnchorRef,
  onOpenChat,
}: FloatingBunnyProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const cornerPrefRef = useRef<SavedCornerPref>(readSavedCorner(window.innerWidth));
  const modeRef = useRef<BunnyMode>(screen === 'chat' ? 'header' : screen === 'today' ? 'large' : 'compact');
  const [mode, setMode] = useState<BunnyMode>(modeRef.current);
  const [side, setSide] = useState<'left' | 'right'>(cornerPrefRef.current.side);
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [isVisible, setIsVisible] = useState(true);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  );

  // Dragging state stored in refs to avoid React re-renders during drag frames.
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    curX: number;
    curY: number;
  }>({
    active: false,
    moved: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    curX: 0,
    curY: 0,
  });

  const posRef = useRef({ x: 0, y: 0, w: 120, h: 120 });
  const animateNextRef = useRef(false);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Reset dismissal when a new message arrives.
  useEffect(() => {
    if (!bubbleText) {
      setDismissedText(null);
    } else if (dismissedText && dismissedText !== bubbleText) {
      setDismissedText(null);
    }
  }, [bubbleText, dismissedText]);

  const computeCompactTarget = useCallback(
    (vw: number, vh: number) => {
      const size = getCompactSize(vw);
      const insets = computeSafeInsets(vw, screen, readTelegramSafeInsets());
      const pref = cornerPrefRef.current;
      const minY = insets.top;
      const maxY = Math.max(minY, vh - insets.bottom - size);
      const rawX = pref.side === 'left' ? insets.left : vw - insets.right - size;
      const rawY = minY + (maxY - minY) * pref.yRatio;
      const clamped = clampBunnyPosition({
        x: rawX,
        y: rawY,
        size,
        viewportWidth: vw,
        viewportHeight: vh,
        insets,
      });

      if (pref.userPlaced) {
        return { x: clamped.x, y: clamped.y, w: size, h: size, side: pref.side };
      }

      const obstacles = collectVisibleControlRects();
      const picked = pickNonOverlappingCorner({
        preferred: { x: clamped.x, y: clamped.y, side: pref.side },
        size,
        viewportWidth: vw,
        viewportHeight: vh,
        insets,
        obstacles,
      });
      return { x: picked.x, y: picked.y, w: size, h: size, side: picked.side };
    },
    [screen]
  );

  const applyBoxToDom = useCallback(
    (box: { x: number; y: number; w: number; h: number }, withTransition: boolean) => {
      const el = hostRef.current;
      if (!el) return;
      posRef.current = box;
      const transition =
        withTransition && !prefersReducedMotion
          ? 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1), width 300ms cubic-bezier(0.22, 1, 0.36, 1), height 300ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 300ms ease, background-color 260ms ease, border-color 260ms ease, box-shadow 260ms ease'
          : 'none';
      el.style.transition = transition;
      el.style.width = `${box.w}px`;
      el.style.height = `${box.h}px`;
      el.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
    },
    [prefersReducedMotion]
  );

  const syncLayout = useCallback(() => {
    if (dragRef.current.active) return;

    const vw = window.innerWidth;
    const vh = getEffectiveViewportHeight();
    const tgInsets = readTelegramSafeInsets();
    let nextMode: BunnyMode = 'compact';
    let target: { x: number; y: number; w: number; h: number; side?: 'left' | 'right' };
    let visible = true;

    if (screen === 'chat') {
      const anchor = chatAnchorRef.current;
      if (anchor) {
        const r = anchor.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          nextMode = 'header';
          target = { x: r.left, y: r.top, w: r.width, h: r.height };
        } else {
          target = computeCompactTarget(vw, vh);
        }
      } else {
        target = computeCompactTarget(vw, vh);
        visible = false;
      }
    } else if (screen === 'today') {
      const anchor = todayAnchorRef.current;
      if (anchor) {
        const r = anchor.getBoundingClientRect();
        const topBarCutoff = vw >= 1024 ? tgInsets.top : 54 + tgInsets.top;
        if (r.width > 0 && r.height > 0 && r.bottom > topBarCutoff + 68 && r.top < vh) {
          nextMode = 'large';
          target = { x: r.left, y: r.top, w: r.width, h: r.height };
        } else {
          nextMode = 'compact';
          target = computeCompactTarget(vw, vh);
        }
      } else {
        nextMode = 'compact';
        target = computeCompactTarget(vw, vh);
      }
    } else {
      nextMode = 'compact';
      target = computeCompactTarget(vw, vh);
    }

    if (target.side && target.side !== side) {
      setSide(target.side);
    }

    const modeChanged = nextMode !== modeRef.current;
    if (modeChanged) {
      modeRef.current = nextMode;
      setMode(nextMode);
      animateNextRef.current = true;
    }

    const shouldTransition = modeChanged || animateNextRef.current;
    animateNextRef.current = false;
    setIsVisible(visible);
    applyBoxToDom(target, shouldTransition);
  }, [applyBoxToDom, chatAnchorRef, computeCompactTarget, screen, side, todayAnchorRef]);

  // Run layout sync on screen changes, scrolls, and resizes via rAF.
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        syncLayout();
      });
    };

    animateNextRef.current = true;
    syncLayout();
    const settleId = window.setTimeout(schedule, 30);

    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('tg-layout-changed', schedule);

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (ro) {
      if (todayAnchorRef.current) ro.observe(todayAnchorRef.current);
      if (chatAnchorRef.current) ro.observe(chatAnchorRef.current);
    }

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.clearTimeout(settleId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('tg-layout-changed', schedule);
      ro?.disconnect();
    };
  }, [screen, syncLayout, todayAnchorRef, chatAnchorRef]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement).closest('button[data-bubble-dismiss]')) return;

    dragRef.current = {
      active: modeRef.current === 'compact',
      moved: false,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: posRef.current.x,
      originY: posRef.current.y,
      curX: posRef.current.x,
      curY: posRef.current.y,
    };

    if (modeRef.current === 'compact') {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
      d.moved = true;
    }
    if (!d.moved) return;

    const vw = window.innerWidth;
    const vh = getEffectiveViewportHeight();
    const size = getCompactSize(vw);
    const insets = computeSafeInsets(vw, screen, readTelegramSafeInsets());
    const clamped = clampBunnyPosition({
      x: d.originX + dx,
      y: d.originY + dy,
      size,
      viewportWidth: vw,
      viewportHeight: vh,
      insets,
    });
    d.curX = clamped.x;
    d.curY = clamped.y;
    applyBoxToDom({ x: clamped.x, y: clamped.y, w: size, h: size }, false);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const wasCompact = modeRef.current === 'compact';
    if (wasCompact && d.active && d.pointerId === e.pointerId) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }

    const wasMoved = d.moved;
    dragRef.current.active = false;
    dragRef.current.moved = false;

    if (wasCompact && wasMoved) {
      const vw = window.innerWidth;
      const vh = getEffectiveViewportHeight();
      const size = getCompactSize(vw);
      const insets = computeSafeInsets(vw, screen, readTelegramSafeInsets());
      const snapped = snapBunnyToNearestEdge({
        x: d.curX,
        size,
        viewportWidth: vw,
        insets,
      });
      const minY = insets.top;
      const maxY = Math.max(minY, vh - insets.bottom - size);
      const yRatio = maxY > minY ? (d.curY - minY) / (maxY - minY) : 0;
      cornerPrefRef.current = { side: snapped.side, yRatio, userPlaced: true };
      setSide(snapped.side);
      saveCorner(cornerPrefRef.current);
      applyBoxToDom({ x: snapped.x, y: d.curY, w: size, h: size }, true);
      return;
    }

    if (screen !== 'chat' && !wasMoved) {
      onOpenChat();
    }
  };

  const showBubble =
    mode === 'compact' &&
    Boolean(bubbleText) &&
    dismissedText !== bubbleText;

  const isCompact = mode === 'compact';
  const zClass = isCompact ? 'z-30' : 'z-20';
  const shellClass = isCompact
    ? 'cursor-grab rounded-full border border-[#EBCAB0] bg-[#FFF6EE] shadow-[0_10px_24px_-8px_rgba(122,62,24,0.3)] active:cursor-grabbing'
    : mode === 'header'
      ? 'rounded-2xl border border-transparent bg-transparent pointer-events-none'
      : 'cursor-pointer rounded-3xl border border-transparent bg-transparent';

  return (
    <div
      ref={hostRef}
      role={screen === 'chat' ? undefined : 'button'}
      tabIndex={screen === 'chat' ? undefined : 0}
      aria-label={
        screen === 'chat'
          ? undefined
          : isCompact
            ? 'Algorythm bunny — tap to open chat or drag to move'
            : 'Tap Algorythm to open chat'
      }
      onKeyDown={(e) => {
        if (screen !== 'chat' && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpenChat();
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{
        touchAction: isCompact ? 'none' : 'auto',
        visibility: isVisible ? 'visible' : 'hidden',
      }}
      className={`fixed left-0 top-0 select-none ${zClass} ${shellClass}`}
    >
      <div className="h-full w-full overflow-hidden rounded-[inherit]">
        <AlgorythmBunnySlot mood={mood} mode={mode} interactive={false} />
      </div>

      {showBubble && bubbleText && (
        <div
          className={`pointer-events-auto absolute top-1/2 flex -translate-y-1/2 items-center gap-1 rounded-2xl border border-[#E9C8AC] bg-[#FFF9F4] px-2.5 py-1 text-[11px] font-medium leading-tight text-[#3B2112] shadow-[0_8px_20px_-8px_rgba(122,62,24,0.28)] whitespace-nowrap ${
            side === 'right' ? 'right-[calc(100%+6px)]' : 'left-[calc(100%+6px)]'
          }`}
        >
          <span>{bubbleText}</span>
          <button
            type="button"
            data-bubble-dismiss="true"
            aria-label="Dismiss bunny message"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setDismissedText(bubbleText);
            }}
            className="-mr-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[#8B5939] hover:bg-[#F5DECB] hover:text-[#3B2112]"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
