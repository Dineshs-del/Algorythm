import * as webpush from 'web-push';
import type { CoachStore } from '../shared/db-interface.ts';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

function getVapidKeys(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:coach@example.com';
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

export function getPublicVapidKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

export function isPushConfigured(): boolean {
  return Boolean(getVapidKeys());
}

export async function sendPushToAll(
  store: CoachStore,
  payload: PushPayload
): Promise<{ sent: number; failed: number; removed: number; configured: boolean }> {
  const keys = getVapidKeys();
  if (!keys) {
    return { sent: 0, failed: 0, removed: 0, configured: false };
  }
  webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
  const subs = await store.listPushSubscriptions();
  if (subs.length === 0) {
    return { sent: 0, failed: 0, removed: 0, configured: true };
  }

  let sent = 0;
  let failed = 0;
  let removed = 0;
  const serialized = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url ?? '/?screen=today',
    tag: payload.tag ?? 'leetcode-coach',
  });

  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        serialized,
        { TTL: 60 * 60 * 6 }
      );
      sent++;
      await store.upsertPushSubscription({
        ...sub,
        lastUsedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await store.deletePushSubscription(sub.endpoint);
        removed++;
      } else {
        failed++;
      }
    }
  }

  return { sent, failed, removed, configured: true };
}
