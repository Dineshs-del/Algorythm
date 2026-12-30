import type { CoachStore } from '../shared/db-interface.ts';
import {
  DEFAULT_IMPORT_BATCH_SIZE,
  runFullImportBatchCore,
  runIncrementalSyncCore,
} from '../shared/leetcode-core.ts';
import type { SyncResult } from '../shared/types.ts';
import { sendPushToAll } from './push.ts';

export function getEnvLeetCodeCreds() {
  return {
    session: process.env.LEETCODE_SESSION?.trim() || null,
    csrf: process.env.LEETCODE_CSRF_TOKEN?.trim() || null,
  };
}
const getEnvCreds = getEnvLeetCodeCreds;

export function isFullImportConfigured(): boolean {
  return Boolean(process.env.LEETCODE_SESSION?.trim());
}

export function isLeetCodeConfigured(savedUsername?: string | null): boolean {
  return isFullImportConfigured() || Boolean(savedUsername?.trim());
}

async function handleAuthFailure(store: CoachStore, message: string): Promise<void> {
  const settings = await store.getSettings();
  await store.updateSettings({ authWarning: message.slice(0, 300) });

  const lastNotified = settings.lastCookieWarningNotifiedAt
    ? new Date(settings.lastCookieWarningNotifiedAt).getTime()
    : 0;
  if (Date.now() - lastNotified > 12 * 60 * 60 * 1000) {
    await sendPushToAll(store, {
      title: 'LeetCode cookie needs refresh',
      body: settings.leetcodeUsername
        ? 'Full-import cookie expired. Regular sync continues using your public username.'
        : 'Sync paused because LEETCODE_SESSION expired or was blocked. Existing solved data is preserved.',
      url: '/?screen=settings',
      tag: 'leetcode-auth-warning',
    });
    await store.updateSettings({ lastCookieWarningNotifiedAt: new Date().toISOString() });
  }
}

export async function runFullImportBatch(
  store: CoachStore,
  batchSize = DEFAULT_IMPORT_BATCH_SIZE,
  resetCursor = false
): Promise<SyncResult> {
  return runFullImportBatchCore(store, getEnvCreds(), {
    batchSize,
    resetCursor,
    callbacks: { onAuthFailure: (msg) => handleAuthFailure(store, msg) },
  });
}

export async function runIncrementalSync(
  store: CoachStore,
  mode: 'incremental' | 'manual' = 'incremental'
): Promise<SyncResult> {
  const settings = await store.getSettings();
  return runIncrementalSyncCore(
    store,
    { ...getEnvCreds(), username: settings.leetcodeUsername },
    mode,
    {
      onAuthFailure: (msg) => handleAuthFailure(store, msg),
    }
  );
}
