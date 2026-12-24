import { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#A63D0A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BF490E] whitespace-nowrap shrink-0"
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        Install Algorythm
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-4 py-2 text-sm font-medium text-[#3B2112] transition-colors hover:bg-[#F7E5D5] whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Install on iOS
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2112]/40 p-4">
            <div className="w-full max-w-sm rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_18px_42px_-18px_rgba(59,33,18,0.35)]">
              <h3 className="text-base font-semibold text-[#3B2112]">Install Algorythm on iPhone or iPad</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#6E4327]">
                1. Tap the Share button in Safari.
                <br />
                2. Scroll down and select Add to Home Screen.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 min-h-[44px] w-full rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A63D0A]"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
