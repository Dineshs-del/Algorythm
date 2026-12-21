import type { CoachStore } from '../shared/db-interface.ts';
import {
  DEFAULT_IMPORT_BATCH_SIZE,
  runFullImportBatchCore,
  runIncrementalSyncCore,
} from '../shared/leetcode-core.ts';
import type { SyncResult } from '../shared/types.ts';
import { sendPushToAll } from './push.ts';

function getEnvCreds() {
  return {
    session: process.env.LEETCODE_SESSION?.trim() || null,
    csrf: process.env.LEETCODE_CSRF_TOKEN?.trim() || null,
  };
}

export function isLeetCodeConfigured(): boolean {
  return Boolean(process.env.LEETCODE_SESSION?.trim());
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
      body: 'Sync paused because LEETCODE_SESSION expired or was blocked. Existing solved data is preserved.',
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
  return runIncrementalSyncCore(store, getEnvCreds(), mode, {
    onAuthFailure: (msg) => handleAuthFailure(store, msg),
  });
}
