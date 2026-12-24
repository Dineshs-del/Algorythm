import { Suspense, lazy } from 'react';
import type { AvatarMood } from '../../shared/types.ts';
import type { BunnyMode } from '../lib/bunny-layout.ts';

const LazyBunny3D = lazy(() => import('./AlgorythmBunny3D.tsx'));

interface AlgorythmBunnySlotProps {
  mood: AvatarMood;
  resetSignal?: number;
  embedded?: boolean;
  mode?: BunnyMode | 'preview';
  interactive?: boolean;
  className?: string;
}

export function BunnyStaticMark({ className = 'h-10 w-10' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      role="img"
      aria-label="Algorythm bunny"
      className={className}
    >
      <rect width="128" height="128" rx="32" fill="#FBE9DA" />
      <ellipse cx="64.5" cy="102" rx="33.5" ry="5.5" fill="#C47646" fillOpacity="0.24" />
      <g transform="rotate(28 76.5 58)">
        <rect x="66.5" y="23.5" width="19.5" height="43.5" rx="9.75" fill="#E06018" />
      </g>
      <g transform="rotate(16 60.5 56)">
        <rect x="49.5" y="18.5" width="19.5" height="46.5" rx="9.75" fill="#E8691E" />
      </g>
      <path d="M29 81.5 A34.5 34.5 0 0 1 98 81.5 C98 96 91 102 63.5 102 C36 102 29 96 29 81.5 Z" fill="#E8691E" />
      <ellipse cx="46.5" cy="75.5" rx="4.1" ry="6.25" fill="#100E0C" />
      <ellipse cx="45.2" cy="73.2" rx="1.15" ry="1.7" fill="#FFFFFF" />
      <ellipse cx="59.5" cy="76" rx="4.25" ry="6.4" fill="#100E0C" />
      <ellipse cx="58.1" cy="73.6" rx="1.2" ry="1.75" fill="#FFFFFF" />
    </svg>
  );
}

export function AlgorythmBunnySlot({
  mood,
  resetSignal = 0,
  embedded = false,
  mode,
  interactive,
  className = '',
}: AlgorythmBunnySlotProps) {
  const effectiveMode = mode ?? (embedded ? 'large' : 'preview');
  const fallbackSize =
    effectiveMode === 'header' || effectiveMode === 'compact'
      ? 'h-full w-full p-1'
      : effectiveMode === 'large'
        ? 'h-24 w-24 sm:h-32 sm:w-32'
        : 'h-40 w-40';

  return (
    <Suspense
      fallback={
        <div className={`flex h-full w-full items-center justify-center ${className}`}>
          <BunnyStaticMark className={fallbackSize} />
        </div>
      }
    >
      <LazyBunny3D
        mood={mood}
        resetSignal={resetSignal}
        embedded={embedded}
        mode={effectiveMode}
        interactive={interactive}
        className={className}
      />
    </Suspense>
  );
}
