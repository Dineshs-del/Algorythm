import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  DownloadCloud,
  LogOut,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { formatIstTimestamp } from '../../shared/timezone.ts';
import type { LearnerNote, LearnerNoteCategory } from '../../shared/types.ts';
import { api, urlBase64ToUint8Array, type AppSummaryResponse } from '../lib/api.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface SettingsViewProps {
  data: AppSummaryResponse;
  onRefresh: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  syncing: boolean;
  onLogout: () => Promise<void>;
  onOpenSetup: () => void;
}

export function SettingsView({
  data,
  onRefresh,
  onSyncNow,
  syncing,
  onLogout,
  onOpenSetup,
}: SettingsViewProps) {
  const { settings, topics, capabilities, lastSync } = data;
  const [topicOrder, setTopicOrder] = useState<string[]>(settings.topicOrder);
  const [dailyTarget, setDailyTarget] = useState<number>(settings.dailyTarget);
  const [leetcodeUsername, setLeetcodeUsername] = useState(settings.leetcodeUsername ?? '');
  const [morningTime, setMorningTime] = useState(settings.morningReminderTime);
  const [eveningPlanTime, setEveningPlanTime] = useState(settings.eveningPlanTime || '18:30');
  const [eveningTime, setEveningTime] = useState(settings.eveningReminderTime);
  const [quietStartTime, setQuietStartTime] = useState(settings.quietStartTime || '22:00');
  const [quietEndTime, setQuietEndTime] = useState(settings.quietEndTime || '07:30');
  const [mondayTime, setMondayTime] = useState(settings.mondaySummaryTime);
  const [examEnabled, setExamEnabled] = useState(Boolean(settings.examMode?.enabled));
  const [examStartDate, setExamStartDate] = useState(settings.examMode?.startDate ?? '');
  const [examEndDate, setExamEndDate] = useState(settings.examMode?.endDate ?? '');
  const [examLabel, setExamLabel] = useState(settings.examMode?.label ?? '');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [notes, setNotes] = useState<LearnerNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  const topicMap = new Map(topics.map((t) => [t.topicSlug, t.name]));

  useEffect(() => {
    let active = true;
    void api
      .listNotes()
      .then((res) => {
        if (active) setNotes(res.notes);
      })
      .catch(() => {
        if (active) setNotes([]);
      })
      .finally(() => {
        if (active) setNotesLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleDeleteNote = async (id: string) => {
    setDeletingNoteId(id);
    setStatusMsg(null);
    try {
      await api.deleteNote(id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not delete note.');
    } finally {
      setDeletingNoteId(null);
    }
  };

  const noteCategoryLabel: Record<LearnerNoteCategory, string> = {
    goal: 'Goal',
    weak_spot: 'Weak spot',
    stuck_reason: 'Got stuck',
    general: 'Note',
  };

  const moveTopic = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= topicOrder.length) return;
    const copy = [...topicOrder];
    const tmp = copy[idx];
    copy[idx] = copy[nextIdx];
    copy[nextIdx] = tmp;
    setTopicOrder(copy);
  };

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      await api.updateSettings({
        topicOrder,
        dailyTarget,
        leetcodeUsername: leetcodeUsername.trim() || null,
        morningReminderTime: morningTime,
        eveningPlanTime,
        eveningReminderTime: eveningTime,
        quietStartTime,
        quietEndTime,
        mondaySummaryTime: mondayTime,
        examMode: {
          enabled: examEnabled,
          startDate: examStartDate || null,
          endDate: examEndDate || null,
          label: examLabel.trim() || null,
        },
      });
      setStatusMsg('Settings saved. Today’s plan updated.');
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleFullImport = async () => {
    setImporting(true);
    setStatusMsg(null);
    try {
      const res = await api.fullImportBatch(false);
      setStatusMsg(res.message);
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Full import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleEnablePush = async () => {
    setPushBusy(true);
    setStatusMsg(null);
    try {
      if (!capabilities.vapidPublicKey) {
        setStatusMsg(
          'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured in server secrets yet.'
        );
        return;
      }
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        setStatusMsg('This browser does not support Web Push notifications.');
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setStatusMsg('Notification permission was declined.');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const appServerKey = urlBase64ToUint8Array(capabilities.vapidPublicKey);
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey.buffer as ArrayBuffer,
      });
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('Browser returned an incomplete push subscription.');
      }
      await api.subscribePush({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        deviceLabel: navigator.userAgent.includes('Android') ? 'Android phone' : 'Desktop browser',
      });
      setStatusMsg('Notifications enabled for this device.');
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not enable notifications.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async () => {
    setPushBusy(true);
    setStatusMsg(null);
    try {
      const res = await api.testPush();
      if (!res.configured) {
        setStatusMsg('Configure VAPID keys in server secrets to send Web Push notifications.');
      } else {
        setStatusMsg(`Sent test notification to ${res.sent} device(s).`);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to send test push.');
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#3B2112] sm:text-3xl">
            Settings
          </h1>
          <p className="mt-1 text-sm text-[#6E4327]">
            Time zone: Asia/Kolkata (IST) · All secrets stay exclusively on the server
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenSetup}
            className="inline-flex min-h-[42px] items-center rounded-2xl bg-[#FCEEE1] px-4 py-2 text-sm font-semibold text-[#9A3808] hover:bg-[#F5D8BD] whitespace-nowrap shrink-0"
          >
            Edit level &amp; setup
          </button>
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-4 py-2 text-sm font-medium text-[#3B2112] hover:bg-[#F7E5D5] whitespace-nowrap shrink-0"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </div>

      {statusMsg && (
        <div role="status" className="rounded-2xl bg-[#FFF2E2] px-4 py-3 text-sm text-[#6E3611]">
          {statusMsg}
        </div>
      )}

      {/* Sync status */}
      <section className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
        <h2 className="text-base font-semibold text-[#3B2112]">LeetCode sync</h2>
        <div className="mt-3 space-y-1.5 text-sm text-[#6E4327]">
          <p>
            Last successful sync:{' '}
            <span className="font-medium text-[#3B2112]">{capabilities.lastSuccessfulSyncLabel}</span>
          </p>
          <p>
            Account:{' '}
            <span className="font-medium text-[#3B2112]">
              {settings.leetcodeUsername ?? (capabilities.leetcodeConfigured ? 'Pending first sync' : 'Not configured')}
            </span>
          </p>
          {lastSync && (
            <p>
              Latest run: <span className="font-medium text-[#3B2112]">{lastSync.mode}</span> ·{' '}
              {lastSync.status} · {formatIstTimestamp(lastSync.finishedAt ?? lastSync.startedAt)}
              {lastSync.errorMessage ? ` · ${lastSync.errorMessage}` : ''}
            </p>
          )}
        </div>

        <div className="mt-4 max-w-sm">
          <label htmlFor="leetcode-username" className="block text-sm font-medium text-[#3B2112]">
            LeetCode username (public sync)
          </label>
          <input
            id="leetcode-username"
            type="text"
            value={leetcodeUsername}
            onChange={(e) => setLeetcodeUsername(e.target.value)}
            placeholder="e.g. your_handle"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 text-sm text-[#3B2112] placeholder:text-[#A47958]"
          />
          <p className="mt-1.5 text-xs text-[#6E4327]">
            Regular sync checks your latest 20 public submissions with just your username. The{' '}
            <code className="font-mono">LEETCODE_SESSION</code> cookie is only needed for full history import.
          </p>
        </div>

        <div className="mt-5 flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void onSyncNow()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A63D0A] disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
          <button
            type="button"
            disabled={importing || capabilities.fullImportConfigured === false}
            onClick={() => void handleFullImport()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-4 py-2 text-sm font-medium text-[#3B2112] hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap"
          >
            <DownloadCloud className="h-4 w-4" aria-hidden="true" />
            {importing
              ? 'Importing batch…'
              : settings.importCursorSkip > 0
                ? `Resume import (skip ${settings.importCursorSkip})`
                : 'Run full import batch'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex min-h-[42px] items-center rounded-2xl border border-[#E6C7AC] bg-white px-4 py-2 text-sm font-medium text-[#3B2112] hover:bg-[#F7E5D5] disabled:opacity-50 whitespace-nowrap"
          >
            {saving ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      </section>

      {/* Reminders & Daily target */}
      <section className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#3B2112]">Reminders &amp; daily target</h2>
            <p className="mt-0.5 text-sm text-[#6E4327]">
              Times are evaluated in Asia/Kolkata (IST) and sent once per slot.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleEnablePush()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-2xl bg-[#F6DEC8] px-3.5 py-2 text-sm font-medium text-[#3B2112] hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              Enable notifications ({capabilities.pushDeviceCount})
            </button>
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleTestPush()}
              className="inline-flex min-h-[40px] items-center rounded-2xl bg-[#F6DEC8] px-3.5 py-2 text-sm font-medium text-[#3B2112] hover:bg-[#F0CFB1] disabled:opacity-50 whitespace-nowrap"
            >
              Send test
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="daily-target" className="block text-sm font-medium text-[#3B2112]">
              Problems per day
            </label>
            <select
              id="daily-target"
              value={dailyTarget}
              onChange={(e) => setDailyTarget(Math.max(1, Math.min(6, Number(e.target.value) || 2)))}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 text-sm text-[#3B2112]"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? '1 problem (alternates new/old)' : `${n} problems`}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="evening-plan-time" className="block text-sm font-medium text-[#3B2112]">
              Evening plan (IST)
            </label>
            <input
              id="evening-plan-time"
              type="time"
              value={eveningPlanTime}
              onChange={(e) => setEveningPlanTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>

          <div>
            <label htmlFor="evening-time" className="block text-sm font-medium text-[#3B2112]">
              Unfinished check (IST)
            </label>
            <input
              id="evening-time"
              type="time"
              value={eveningTime}
              onChange={(e) => setEveningTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>

          <div>
            <label htmlFor="quiet-start-time" className="block text-sm font-medium text-[#3B2112]">
              Quiet hours start (IST)
            </label>
            <input
              id="quiet-start-time"
              type="time"
              value={quietStartTime}
              onChange={(e) => setQuietStartTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>

          <div>
            <label htmlFor="quiet-end-time" className="block text-sm font-medium text-[#3B2112]">
              Quiet hours end (IST)
            </label>
            <input
              id="quiet-end-time"
              type="time"
              value={quietEndTime}
              onChange={(e) => setQuietEndTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>

          <div>
            <label htmlFor="morning-time" className="block text-sm font-medium text-[#3B2112]">
              Morning reminder (IST)
            </label>
            <input
              id="morning-time"
              type="time"
              value={morningTime}
              onChange={(e) => setMorningTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>

          <div>
            <label htmlFor="monday-time" className="block text-sm font-medium text-[#3B2112]">
              Monday summary (IST)
            </label>
            <input
              id="monday-time"
              type="time"
              value={mondayTime}
              onChange={(e) => setMondayTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>
        </div>
      </section>

      {/* Exam mode */}
      <section className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#3B2112]">Exam mode</h2>
            <p className="mt-0.5 text-sm text-[#6E4327]">
              Pause daily plans, warnings, reminders, and streak loss between two dates.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-[#3B2112]">
            <input
              type="checkbox"
              checked={examEnabled}
              onChange={(e) => setExamEnabled(e.target.checked)}
              className="h-4 w-4 accent-[#BF490E]"
            />
            {examEnabled ? 'Enabled' : 'Off'}
          </label>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="exam-start" className="block text-sm font-medium text-[#3B2112]">
              Start date
            </label>
            <input
              id="exam-start"
              type="date"
              value={examStartDate}
              onChange={(e) => setExamStartDate(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>
          <div>
            <label htmlFor="exam-end" className="block text-sm font-medium text-[#3B2112]">
              End date
            </label>
            <input
              id="exam-end"
              type="date"
              value={examEndDate}
              onChange={(e) => setExamEndDate(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
            />
          </div>
          <div>
            <label htmlFor="exam-label" className="block text-sm font-medium text-[#3B2112]">
              Label (optional)
            </label>
            <input
              id="exam-label"
              type="text"
              value={examLabel}
              onChange={(e) => setExamLabel(e.target.value)}
              placeholder="e.g. Semester finals"
              className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 text-sm text-[#3B2112]"
            />
          </div>
        </div>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-[40px] rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A63D0A] disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save schedule & exam mode'}
          </button>
        </div>
      </section>

      {/* Topic rotation order */}
      <section className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#3B2112]">Weekly topic order</h2>
            <p className="mt-0.5 text-sm text-[#6E4327]">
              Tap up or down to reorder your rotation. Starts with Strings by default.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-[42px] rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A63D0A] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>

        <ol className="mt-4 divide-y divide-[#F1DEC9] border-t border-[#F1DEC9]">
          {topicOrder.map((slug, idx) => (
            <li key={slug} className="flex items-center justify-between py-2.5">
              <span className="text-sm text-[#3B2112]">
                <span className="mr-3 font-mono text-xs tabular-nums text-[#6E4327]">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                {topicMap.get(slug) ?? slug}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label={`Move ${topicMap.get(slug) ?? slug} up`}
                  disabled={idx === 0}
                  onClick={() => moveTopic(idx, -1)}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#F6DEC8] text-[#3B2112] hover:bg-[#F0CFB1] disabled:opacity-30"
                >
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${topicMap.get(slug) ?? slug} down`}
                  disabled={idx === topicOrder.length - 1}
                  onClick={() => moveTopic(idx, 1)}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#F6DEC8] text-[#3B2112] hover:bg-[#F0CFB1] disabled:opacity-30"
                >
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* Learner notes */}
      <section className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
        <h2 className="text-base font-semibold text-[#3B2112]">Learner notes</h2>
        <p className="mt-0.5 text-sm text-[#6E4327]">
          Goals, weak spots, and reasons you got stuck that Algorythm remembers. Secrets are blocked and never stored.
        </p>

        {notesLoading ? (
          <p className="mt-4 text-sm text-[#6E4327]">Loading notes…</p>
        ) : notes.length === 0 ? (
          <p className="mt-4 text-sm text-[#6E4327]">
            No notes saved yet. Share a goal or stuck point in Chat and Algorythm will keep track of it here.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-[#F1DEC9] border-t border-[#F1DEC9]">
            {notes.map((note) => (
              <li key={note.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#9A3808]">
                    <span>{noteCategoryLabel[note.category]}</span>
                    {note.topic && <span className="text-[#6E4327]">· {note.topic}</span>}
                    <span className="text-[#A47958]">· {formatIstTimestamp(note.updatedAt)}</span>
                  </div>
                  <p className="mt-1 break-words text-sm text-[#3B2112]">{note.content}</p>
                </div>
                <button
                  type="button"
                  disabled={deletingNoteId === note.id}
                  onClick={() => void handleDeleteNote(note.id)}
                  aria-label={`Delete note: ${note.content.slice(0, 30)}`}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F6DEC8] text-[#6E4327] hover:bg-[#FCECEB] hover:text-[#991B1B] disabled:opacity-40"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Server configuration summary */}
      <section className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
        <h2 className="text-base font-semibold text-[#3B2112]">Server configuration</h2>
        <dl className="mt-3 divide-y divide-[#F1DEC9] text-sm">
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-[#6E4327]">Chat brain</dt>
            <dd className="text-xs font-medium text-[#3B2112]">
              {capabilities.geminiConfigured ? 'Ready' : 'Not configured (reminders still work)'}
            </dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-[#6E4327]">Remote MCP endpoint</dt>
            <dd className="font-mono text-xs text-[#3B2112]">
              /mcp ({capabilities.mcpConfigured ? 'token set' : 'token unset'})
            </dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-[#6E4327]">Web Push (VAPID)</dt>
            <dd className="text-xs text-[#3B2112]">
              {capabilities.pushConfigured ? 'Ready' : 'Keys not configured'}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
