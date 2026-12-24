import { useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import type { AvatarMood } from '../../shared/types.ts';
import { AlgorythmBunnySlot } from './AlgorythmBunnySlot.tsx';

const MOODS: Array<{ id: AvatarMood; label: string; hint: string }> = [
  { id: 'waiting', label: 'Waiting', hint: 'Gentle breathing and soft ear sway' },
  { id: 'thinking', label: 'Thinking', hint: 'Curious tilt and calm hover' },
  { id: 'solved', label: 'Solved', hint: 'Happy bounce and ear wiggle' },
  { id: 'nudge', label: 'Nudge', hint: 'Friendly double lean-in' },
];

export function AlgorythmBunnyPreview() {
  const [mood, setMood] = useState<AvatarMood>('waiting');
  const [dockOpen, setDockOpen] = useState(true);
  const [resetSignal, setResetSignal] = useState(0);

  const activeInfo = MOODS.find((m) => m.id === mood) ?? MOODS[0];

  const handleBackToApp = () => {
    window.location.href = '/';
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#FBE9DA] text-[#3B2112]">
      {/* Full unobstructed 3D viewport */}
      <AlgorythmBunnySlot mood={mood} resetSignal={resetSignal} />

      {/* Minimal top-left identity */}
      <div className="pointer-events-none absolute left-5 top-5 select-none sm:left-7 sm:top-6">
        <h1 className="font-display text-lg font-semibold tracking-tight text-[#3B2112] sm:text-xl">
          Algorythm
        </h1>
        <p className="mt-0.5 text-xs text-[#7B4D31]">3D Bunny · {activeInfo.label}</p>
      </div>

      {/* Minimal top-right return link */}
      <div className="absolute right-5 top-5 sm:right-7 sm:top-6">
        <button
          type="button"
          onClick={handleBackToApp}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E7C6AC] bg-[#FFF4EB]/92 px-3 py-1.5 text-xs font-medium text-[#5A311A] transition-colors hover:bg-[#FFF9F4] whitespace-nowrap"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to app
        </button>
      </div>

      {/* Collapsible bottom control dock (solid translucent peach, no backdrop-filter over WebGL) */}
      <div className="absolute bottom-5 left-1/2 z-10 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 sm:bottom-6">
        <div className="rounded-xl border border-[#E7C6AC] bg-[#FFF5EC]/95 shadow-sm">
          <button
            type="button"
            onClick={() => setDockOpen((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-[#5A311A]"
            aria-expanded={dockOpen}
          >
            <span>Motion · {activeInfo.hint}</span>
            {dockOpen ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-[#8D5939]" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-4 w-4 shrink-0 text-[#8D5939]" aria-hidden="true" />
            )}
          </button>

          {dockOpen && (
            <div className="flex flex-wrap items-center gap-2 border-t border-[#EED3BC] px-3 py-3">
              <div className="grid flex-1 grid-cols-4 gap-1.5" role="group" aria-label="Bunny motion">
                {MOODS.map((m) => {
                  const active = mood === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setMood(m.id)}
                      className={`min-h-[38px] rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[#E56D23] text-white'
                          : 'bg-[#FBE7D6] text-[#5A311A] hover:bg-[#F6D7BD]'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setResetSignal((n) => n + 1)}
                title="Reset camera"
                aria-label="Reset camera"
                className="inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-lg bg-[#FBE7D6] text-[#5A311A] transition-colors hover:bg-[#F6D7BD]"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
