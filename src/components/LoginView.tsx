import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { api } from '../lib/api.ts';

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
    <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] px-4 py-10">
      <div className="w-full max-w-sm rounded-xl border border-[#E4E7EC] bg-white p-7">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#0F172A] text-white">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[#111827]">LeetCode Coach</h1>
            <p className="text-xs text-[#6B7280]">
              {needsSetup ? 'First-run passphrase setup' : 'Private study workspace'}
            </p>
          </div>
        </div>

        <p className="mt-5 text-sm leading-relaxed text-[#4B5563]">
          {needsSetup
            ? 'Create a passphrase to protect your study plan, sync history, and chat on this instance. Setting APP_PASSPHRASE in server secrets will override this.'
            : 'Enter your passphrase to unlock Today, Progress, Settings, and Chat.'}
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div>
            <label htmlFor="passphrase" className="block text-sm font-medium text-[#374151]">
              {needsSetup ? 'New passphrase' : 'Passphrase'}
            </label>
            <input
              id="passphrase"
              type="password"
              autoComplete={needsSetup ? 'new-password' : 'current-password'}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder={needsSetup ? 'Minimum 6 characters' : 'Enter passphrase'}
              className="mt-1.5 block min-h-[44px] w-full rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              autoFocus
            />
          </div>

          {needsSetup && (
            <div>
              <label
                htmlFor="confirm-passphrase"
                className="block text-sm font-medium text-[#374151]"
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
                className="mt-1.5 block min-h-[44px] w-full rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm text-[#B91C1C]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[44px] w-full rounded-lg bg-[#0F172A] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E293B] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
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

        <div className="mt-5 flex items-center justify-center gap-4 border-t border-[#ECEEF2] pt-4 text-center">
          <a
            href="/?preview=bunny"
            className="text-sm font-medium text-[#C25A1A] hover:underline whitespace-nowrap"
          >
            Open 3D Bunny Preview
          </a>
          <span className="text-[#D1D5DB]" aria-hidden="true">·</span>
          <a
            href="/avatar-demo.html"
            className="text-xs font-medium text-[#6B7280] hover:underline whitespace-nowrap"
          >
            Earlier Demos
          </a>
        </div>
      </div>
    </div>
  );
}
