import { getIstMinutesOfDay } from './timezone.ts';
import type {
  AvatarMood,
  ChatMessage,
  Problem,
  RevisionItem,
  SolvedRecord,
} from './types.ts';

export const ALGORYTHM_NAME = 'Algorythm';
export const ALGORYTHM_PROACTIVE_DAILY_CAP = 4;

// Quiet hours: 22:00 IST to 07:30 IST (proactive nudges stay silent unless user configured a reminder slot)
const QUIET_START_MINUTES = 22 * 60;
const QUIET_END_MINUTES = 7 * 60 + 30;
const IST_OFFSET_MS = 330 * 60 * 1000;

export function getIstDayStartIso(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - IST_OFFSET_MS).toISOString();
}

export function isQuietHoursIst(now: Date = new Date()): boolean {
  const mins = getIstMinutesOfDay(now);
  return mins >= QUIET_START_MINUTES || mins < QUIET_END_MINUTES;
}

export function isProactiveNotificationKey(key: string): boolean {
  return (
    key.startsWith('morning:') ||
    key.startsWith('evening:') ||
    key.startsWith('sunday_summary:') ||
    key.startsWith('solved:') ||
    key.startsWith('stuck_hint:')
  );
}

export function countProactiveKeysForDay(keys: string[], dateKey: string): number {
  let count = 0;
  for (const key of keys) {
    if (isProactiveNotificationKey(key) && key.includes(dateKey)) {
      count++;
    }
  }
  return count;
}

export function canSendProactiveUpdate(
  recentKeys: string[],
  dedupeKey: string,
  dateKey: string,
  cap: number = ALGORYTHM_PROACTIVE_DAILY_CAP
): boolean {
  if (recentKeys.includes(dedupeKey)) return false;
  return countProactiveKeysForDay(recentKeys, dateKey) < cap;
}

export interface PatternStruggleEntry {
  pattern: string;
  score: number;
  failedAttempts: number;
  pendingRevisions: number;
  sampleSlugs: string[];
}

export interface PatternStruggleSummary {
  topPatterns: PatternStruggleEntry[];
  summaryText: string;
}

/**
 * Computes which DSA patterns the user currently struggles with, derived purely
 * from failed submissions and active spaced-repetition items.
 */
export function buildPatternStruggleSummary(
  problems: Problem[],
  solvedRecords: SolvedRecord[],
  revisions: RevisionItem[]
): PatternStruggleSummary {
  const problemBySlug = new Map(problems.map((p) => [p.slug, p]));
  const buckets = new Map<string, PatternStruggleEntry>();

  const getLabel = (slug: string): string => {
    const p = problemBySlug.get(slug);
    if (!p) return 'General';
    return p.curatedPattern || p.topicTags[0] || p.curatedTopic || 'General';
  };

  const ensureBucket = (pattern: string): PatternStruggleEntry => {
    let entry = buckets.get(pattern);
    if (!entry) {
      entry = { pattern, score: 0, failedAttempts: 0, pendingRevisions: 0, sampleSlugs: [] };
      buckets.set(pattern, entry);
    }
    return entry;
  };

  for (const rec of solvedRecords) {
    if (rec.failedAttempts <= 0) continue;
    const label = getLabel(rec.slug);
    const entry = ensureBucket(label);
    entry.failedAttempts += rec.failedAttempts;
    // Unsolved items with repeated failures carry higher weight than old solved ones
    entry.score += rec.status === 'solved' ? rec.failedAttempts : rec.failedAttempts * 2;
    if (entry.sampleSlugs.length < 3 && !entry.sampleSlugs.includes(rec.slug)) {
      entry.sampleSlugs.push(rec.slug);
    }
  }

  for (const rev of revisions) {
    if (rev.status !== 'pending' && rev.status !== 'assigned') continue;
    const label = getLabel(rev.slug);
    const entry = ensureBucket(label);
    entry.pendingRevisions += 1;
    entry.score += 2;
    if (entry.sampleSlugs.length < 3 && !entry.sampleSlugs.includes(rev.slug)) {
      entry.sampleSlugs.push(rev.slug);
    }
  }

  const topPatterns = Array.from(buckets.values())
    .sort((a, b) => b.score - a.score || b.failedAttempts - a.failedAttempts)
    .slice(0, 5);

  if (topPatterns.length === 0) {
    return { topPatterns: [], summaryText: '' };
  }

  const lines = topPatterns.map((entry) => {
    const parts: string[] = [];
    if (entry.failedAttempts > 0) parts.push(`${entry.failedAttempts} failed tries`);
    if (entry.pendingRevisions > 0) parts.push(`${entry.pendingRevisions} active revision(s)`);
    return `- ${entry.pattern}: ${parts.join(', ')}`;
  });

  return {
    topPatterns,
    summaryText: `Patterns worth extra gentle hints (based on recent retries and revisions):\n${lines.join('\n')}`,
  };
}

export type ProactiveEvent =
  | {
      kind: 'morning';
      topicName?: string | null;
      pendingTitles: string[];
    }
  | {
      kind: 'evening';
      pendingTitles: string[];
    }
  | {
      kind: 'solved';
      solvedTitles: string[];
    }
  | {
      kind: 'stuck_hint';
      title: string;
      slug: string;
      pattern?: string | null;
      failedAttempts: number;
    }
  | {
      kind: 'weekly_summary';
      summary: string;
      nextTopicName?: string | null;
    };

export interface ProactiveMessage {
  title: string;
  body: string;
  chatText: string;
  mood: AvatarMood;
  url: string;
}

/**
 * Deterministic, cheerful, guilt-free proactive messages in Algorythm's voice.
 * Works completely without an AI model configured.
 */
export function composeProactiveMessage(event: ProactiveEvent): ProactiveMessage {
  switch (event.kind) {
    case 'morning': {
      const count = event.pendingTitles.length;
      if (count === 0) {
        return {
          title: 'Good morning from Algorythm',
          body: "Today's plan is ready. Take a quick peek when you're up!",
          chatText: "Good morning! Today's plan is all set whenever you're ready.",
          mood: 'waiting',
          url: '/?screen=today',
        };
      }
      const list = event.pendingTitles.join(', ');
      const topicBit = event.topicName ? ` (${event.topicName})` : '';
      return {
        title: `Morning plan${topicBit}`,
        body: `${count} lined up today: ${list}.`,
        chatText: `Good morning! Here's today's ${count}${topicBit}: ${list}. Ready for one step at a time whenever you are.`,
        mood: 'waiting',
        url: '/?screen=today',
      };
    }

    case 'evening': {
      const count = event.pendingTitles.length;
      const list = event.pendingTitles.join(', ');
      return {
        title: count === 1 ? '1 quick one left today' : `${count} left on today's list`,
        body: `Still open: ${list}. No pressure—even one hint counts!`,
        chatText: `Hey! Just a friendly check-in—still open today: ${list}. No guilt if today is busy; ping me if you want a quick first hint.`,
        mood: 'nudge',
        url: '/?screen=today',
      };
    }

    case 'solved': {
      const count = event.solvedTitles.length;
      const first = event.solvedTitles[0] ?? 'a problem';
      if (count === 1) {
        return {
          title: `Nice solve: ${first}`,
          body: 'Saw your accepted submission come through. Good stuff!',
          chatText: `Woohoo, nice solve on ${first}! Saw the accepted run come in—want a quick recap or ready to move on?`,
          mood: 'solved',
          url: '/?screen=chat',
        };
      }
      const summary = event.solvedTitles.slice(0, 3).join(', ');
      const extra = count > 3 ? ` +${count - 3} more` : '';
      return {
        title: `${count} new solves logged!`,
        body: `${summary}${extra}. Keep that rhythm going!`,
        chatText: `Awesome momentum—${count} solves logged (${summary}${extra})! High five.`,
        mood: 'solved',
        url: '/?screen=chat',
      };
    }

    case 'stuck_hint': {
      const patternBit = event.pattern ? ` (${event.pattern})` : '';
      return {
        title: `Want a hint on ${event.title}?`,
        body: `Noticed a couple of tries on ${event.title}. Tap for a tiny first nudge.`,
        chatText: `Hey, spotted ${event.failedAttempts} tries on ${event.title}${patternBit}. Totally normal—want just a tiny first hint to unlock it?`,
        mood: 'nudge',
        url: '/?screen=chat',
      };
    }

    case 'weekly_summary': {
      const nextName = event.nextTopicName || 'next topic';
      return {
        title: `Week wrapped · Next: ${nextName}`,
        body: event.summary,
        chatText: `Weekly wrap-up! ${event.summary} Next up: ${nextName}. Proud of every rep you put in.`,
        mood: 'solved',
        url: '/?screen=progress',
      };
    }
  }
}

function makeProactiveId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `pro_${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `pro_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function makeProactiveChatMessage(
  content: string,
  mood: AvatarMood,
  createdAt: string = new Date().toISOString()
): ChatMessage {
  return {
    id: makeProactiveId(),
    role: 'assistant',
    content,
    toolEvents: [],
    changedEntities: [],
    origin: 'proactive',
    mood,
    createdAt,
  };
}
