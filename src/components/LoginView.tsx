import React, { useState } from 'react';
import { api } from '../lib/api.ts';
import { BunnyStaticMark } from './AlgorythmBunnySlot.tsx';

interface LoginViewProps {
  needsSetup: boolean;
  onAuthenticated: () => void;
}

export function LoginView({ needsSetup, onAuthenticated }: LoginViewProps) {
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = passphrase.trim();
    if (!trimmed) {
      setError('Enter a passphrase.');
      return;
    }
    if (needsSetup) {
      if (trimmed.length < 6) {
        setError('Use at least 6 characters.');
        return;
      }
      if (trimmed !== confirmPassphrase.trim()) {
        setError('Passphrases do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (needsSetup) {
        await api.setupPassphrase(trimmed);
      } else {
        await api.login(trimmed);
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FBE9DA] px-4 py-10 text-[#3B2112]">
      <div className="w-full max-w-sm rounded-3xl bg-[#FFF9F4] p-7 shadow-[0_14px_38px_-16px_rgba(122,62,24,0.2)]">
        <div className="flex items-center gap-3.5">
          <BunnyStaticMark className="h-12 w-12 shrink-0 rounded-2xl" />
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[#3B2112]">Algorythm</h1>
            <p className="text-xs text-[#6E4327]">
              {needsSetup ? 'First-run passphrase setup' : 'Your private practice buddy'}
            </p>
          </div>
        </div>

        <p className="mt-5 text-sm leading-relaxed text-[#6E4327]">
          {needsSetup
            ? 'Create a passphrase to keep your study plan, sync history, and chat private on this server.'
            : 'Enter your passphrase to unlock Today, Chat, Progress, and Settings.'}
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div>
            <label htmlFor="passphrase" className="block text-sm font-medium text-[#3B2112]">
              {needsSetup ? 'New passphrase' : 'Passphrase'}
            </label>
            <input
              id="passphrase"
              type="password"
              autoComplete={needsSetup ? 'new-password' : 'current-password'}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder={needsSetup ? 'Minimum 6 characters' : 'Enter passphrase'}
              className="mt-1.5 block min-h-[44px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-4 py-2 text-sm text-[#3B2112] placeholder:text-[#A47958] focus:border-[#BF490E] focus:outline-none focus:ring-2 focus:ring-[#BF490E]/20"
              autoFocus
            />
          </div>

          {needsSetup && (
            <div>
              <label
                htmlFor="confirm-passphrase"
                className="block text-sm font-medium text-[#3B2112]"
              >
                Confirm passphrase
              </label>
              <input
                id="confirm-passphrase"
                type="password"
                autoComplete="new-password"
                value={confirmPassphrase}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
                placeholder="Re-enter passphrase"
                className="mt-1.5 block min-h-[44px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-4 py-2 text-sm text-[#3B2112] placeholder:text-[#A47958] focus:border-[#BF490E] focus:outline-none focus:ring-2 focus:ring-[#BF490E]/20"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm text-[#A12622]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[46px] w-full rounded-2xl bg-[#BF490E] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_8px_20px_-10px_rgba(191,73,14,0.55)] transition-colors hover:bg-[#A63D0A] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BF490E]"
          >
            {submitting
              ? needsSetup
                ? 'Saving...'
                : 'Unlocking...'
              : needsSetup
                ? 'Save passphrase & continue'
                : 'Unlock'}
          </button>
        </form>

        <div className="mt-5 border-t border-[#F0DCC9] pt-4 text-center">
          <a
            href="/?preview=bunny"
            className="text-sm font-medium text-[#BF490E] hover:underline whitespace-nowrap"
          >
            Open 3D Bunny Preview
          </a>
        </div>
      </div>
    </div>
  );
}
