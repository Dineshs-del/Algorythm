import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  DownloadCloud,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { formatIstTimestamp } from '../../shared/timezone.ts';
import { api, urlBase64ToUint8Array, type AppSummaryResponse } from '../lib/api.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface SettingsViewProps {
  data: AppSummaryResponse;
  onRefresh: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  syncing: boolean;
  onLogout: () => Promise<void>;
}

export function SettingsView({
  data,
  onRefresh,
  onSyncNow,
  syncing,
  onLogout,
}: SettingsViewProps) {
  const { settings, topics, capabilities, lastSync } = data;
  const [topicOrder, setTopicOrder] = useState<string[]>(settings.topicOrder);
  const [dailyTarget, setDailyTarget] = useState<2 | 3>(settings.dailyTarget);
  const [morningTime, setMorningTime] = useState(settings.morningReminderTime);
  const [eveningTime, setEveningTime] = useState(settings.eveningReminderTime);
  const [sundayTime, setSundayTime] = useState(settings.sundaySummaryTime);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const topicMap = new Map(topics.map((t) => [t.topicSlug, t.name]));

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
        morningReminderTime: morningTime,
        eveningReminderTime: eveningTime,
        sundaySummaryTime: sundayTime,
      });
      setStatusMsg('Settings saved.');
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
          <h1 className="text-2xl font-semibold tracking-tight text-[#111827] sm:text-3xl">
            Settings
          </h1>
          <p className="mt-1 text-sm text-[#6B7280]">
            Time zone: Asia/Kolkata (IST) · All secrets live exclusively on the server
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] hover:bg-[#F9FAFB] whitespace-nowrap shrink-0"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          role="status"
          className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-3 text-sm text-[#1E3A8A]"
        >
          {statusMsg}
        </div>
      )}

      {/* Sync status */}
      <section className="rounded-xl border border-[#E4E7EC] bg-white p-6">
        <h2 className="text-base font-semibold text-[#111827]">LeetCode sync</h2>
        <div className="mt-3 space-y-1.5 text-sm text-[#4B5563]">
          <p>
            Last successful sync:{' '}
            <span className="font-medium text-[#111827]">{capabilities.lastSuccessfulSyncLabel}</span>
          </p>
          <p>
            Account:{' '}
            <span className="font-medium text-[#111827]">
              {settings.leetcodeUsername ?? (capabilities.leetcodeConfigured ? 'Pending first sync' : 'Not configured')}
            </span>
          </p>
          {lastSync && (
            <p>
              Latest run: <span className="font-medium text-[#111827]">{lastSync.mode}</span> ·{' '}
              {lastSync.status} · {formatIstTimestamp(lastSync.finishedAt ?? lastSync.startedAt)}
              {lastSync.errorMessage ? ` · ${lastSync.errorMessage}` : ''}
            </p>
          )}
        </div>

        <div className="mt-5 flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void onSyncNow()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={() => void handleFullImport()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-4 py-2 text-sm font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
          >
            <DownloadCloud className="h-4 w-4" aria-hidden="true" />
            {importing ? 'Importing batch…' : settings.importCursorSkip > 0 ? `Resume import (skip ${settings.importCursorSkip})` : 'Run full import batch'}
          </button>
        </div>
      </section>

      {/* Reminders & Daily target */}
      <section className="rounded-xl border border-[#E4E7EC] bg-white p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#111827]">Reminders &amp; daily target</h2>
            <p className="mt-0.5 text-sm text-[#6B7280]">
              Times are evaluated in Asia/Kolkata (IST) and sent once per slot.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleEnablePush()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              Enable notifications ({capabilities.pushDeviceCount})
            </button>
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleTestPush()}
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D0D5DD] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-50 whitespace-nowrap"
            >
              Send test
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="daily-target" className="block text-sm font-medium text-[#374151]">
              Problems per day
            </label>
            <select
              id="daily-target"
              value={dailyTarget}
              onChange={(e) => setDailyTarget(Number(e.target.value) === 2 ? 2 : 3)}
              className="mt-1.5 min-h-[42px] w-full rounded-lg border border-[#D0D5DD] bg-white px-3 py-2 text-sm text-[#111827]"
            >
              <option value={2}>2 problems</option>
              <option value={3}>3 problems</option>
            </select>
          </div>

          <div>
            <label htmlFor="morning-time" className="block text-sm font-medium text-[#374151]">
              Morning reminder (IST)
            </label>
            <input
              id="morning-time"
              type="time"
              value={morningTime}
              onChange={(e) => setMorningTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-lg border border-[#D0D5DD] bg-white px-3 py-2 font-mono text-sm text-[#111827]"
            />
          </div>

          <div>
            <label htmlFor="evening-time" className="block text-sm font-medium text-[#374151]">
              Evening check (IST)
            </label>
            <input
              id="evening-time"
              type="time"
              value={eveningTime}
              onChange={(e) => setEveningTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-lg border border-[#D0D5DD] bg-white px-3 py-2 font-mono text-sm text-[#111827]"
            />
          </div>

          <div>
            <label htmlFor="sunday-time" className="block text-sm font-medium text-[#374151]">
              Sunday summary (IST)
            </label>
            <input
              id="sunday-time"
              type="time"
              value={sundayTime}
              onChange={(e) => setSundayTime(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-lg border border-[#D0D5DD] bg-white px-3 py-2 font-mono text-sm text-[#111827]"
            />
          </div>
        </div>
      </section>

      {/* Topic rotation order */}
      <section className="rounded-xl border border-[#E4E7EC] bg-white p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#111827]">Weekly topic order</h2>
            <p className="mt-0.5 text-sm text-[#6B7280]">
              Tap up or down to reorder your rotation. Starts with Strings by default.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-[42px] rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>

        <ol className="mt-4 divide-y divide-[#F0F2F5] border-t border-[#F0F2F5]">
          {topicOrder.map((slug, idx) => (
            <li key={slug} className="flex items-center justify-between py-2.5">
              <span className="text-sm text-[#111827]">
                <span className="mr-3 font-mono text-xs tabular-nums text-[#6B7280]">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                {topicMap.get(slug) ?? slug}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={`Move ${topicMap.get(slug) ?? slug} up`}
                  disabled={idx === 0}
                  onClick={() => moveTopic(idx, -1)}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#E4E7EC] text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-30"
                >
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${topicMap.get(slug) ?? slug} down`}
                  disabled={idx === topicOrder.length - 1}
                  onClick={() => moveTopic(idx, 1)}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#E4E7EC] text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-30"
                >
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* AI & MCP summary */}
      <section className="rounded-xl border border-[#E4E7EC] bg-white p-6">
        <h2 className="text-base font-semibold text-[#111827]">Server configuration</h2>
        <dl className="mt-3 divide-y divide-[#F0F2F5] text-sm">
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-[#4B5563]">Gemini chat model</dt>
            <dd className="font-mono text-xs text-[#111827]">
              {capabilities.geminiModel} ({capabilities.geminiConfigured ? 'configured' : 'missing key'})
            </dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-[#4B5563]">Remote MCP endpoint</dt>
            <dd className="font-mono text-xs text-[#111827]">
              /mcp ({capabilities.mcpConfigured ? 'token set' : 'token unset'})
            </dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-[#4B5563]">Web Push (VAPID)</dt>
            <dd className="text-xs text-[#111827]">
              {capabilities.pushConfigured ? 'Ready' : 'Keys not configured'}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
