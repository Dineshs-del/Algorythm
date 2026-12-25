import type {
  ChatMessage,
  CoachSettings,
  DailyAssignment,
  LearnerNote,
  LearnerNoteCategory,
  ProgressSummary,
  SolvedOverviewResponse,
  SyncLogEntry,
  SyncResult,
  ToolEvent,
  TopicDefinition,
} from '../../shared/types.ts';

export interface AppCapabilities {
  geminiConfigured: boolean;
  geminiModel: string;
  leetcodeConfigured: boolean;
  pushConfigured: boolean;
  vapidPublicKey: string | null;
  mcpConfigured: boolean;
  telegramConfigured?: boolean;
  pushDeviceCount: number;
  lastSuccessfulSyncLabel: string;
}

export interface AppSummaryResponse {
  dateKey: string;
  today: DailyAssignment[];
  progress: ProgressSummary;
  settings: CoachSettings;
  topics: TopicDefinition[];
  lastSync: SyncLogEntry | null;
  syncLogs: SyncLogEntry[];
  capabilities: AppCapabilities;
}

export interface AuthStatus {
  authenticated: boolean;
  needsSetup: boolean;
  passphraseSource: 'env' | 'setup' | 'unset';
}

const DEFAULT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'LeetCodeCoach',
};

// Kept strictly in JS memory (never localStorage/sessionStorage) so Telegram WebView works even if cookies are restricted.
let inMemorySessionToken: string | null = null;

export function setSessionToken(token: string | null): void {
  inMemorySessionToken = token && token.trim() ? token.trim() : null;
}

function buildHeaders(extra?: HeadersInit): HeadersInit {
  const base: Record<string, string> = { ...DEFAULT_HEADERS };
  if (inMemorySessionToken) {
    base.Authorization = `Bearer ${inMemorySessionToken}`;
  }
  if (!extra) return base;
  return { ...base, ...(extra as Record<string, string>) };
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: buildHeaders(init?.headers),
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // keep fallback
    }
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return (await res.json()) as T;
}

export const api = {
  authStatus: () => apiJson<AuthStatus>('/api/auth/status'),
  setupPassphrase: (passphrase: string) =>
    apiJson<{ ok: boolean }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ passphrase }),
    }),
  login: (passphrase: string) =>
    apiJson<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ passphrase }),
    }),
  loginWithTelegram: (initData: string) =>
    apiJson<{ ok: boolean; sessionToken?: string }>('/api/auth/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData }),
    }),
  logout: async () => {
    try {
      return await apiJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setSessionToken(null);
    }
  },

  summary: () => apiJson<AppSummaryResponse>('/api/state/summary'),
  solved: (params?: { q?: string; topic?: string; difficulty?: string }) => {
    const search = new URLSearchParams();
    if (params?.q) search.set('q', params.q);
    if (params?.topic) search.set('topic', params.topic);
    if (params?.difficulty) search.set('difficulty', params.difficulty);
    const qs = search.toString();
    return apiJson<SolvedOverviewResponse>(qs ? `/api/solved?${qs}` : '/api/solved');
  },

  markHard: (id: string) =>
    apiJson<{ ok: boolean; today: DailyAssignment[] }>(`/api/today/${encodeURIComponent(id)}/hard`, {
      method: 'POST',
    }),
  swapProblem: (id: string) =>
    apiJson<{ ok: boolean; today: DailyAssignment[]; added: DailyAssignment | null }>(
      `/api/today/${encodeURIComponent(id)}/swap`,
      { method: 'POST' }
    ),
  skipProblem: (id: string) =>
    apiJson<{ ok: boolean; today: DailyAssignment[] }>(`/api/today/${encodeURIComponent(id)}/skip`, {
      method: 'POST',
    }),
  skipAllToday: () =>
    apiJson<{ ok: boolean; skippedCount: number; today: DailyAssignment[] }>('/api/today/skip-all', {
      method: 'POST',
    }),

  setWeekTopic: (topic: string) =>
    apiJson<{ ok: boolean; today: DailyAssignment[] }>('/api/week/topic', {
      method: 'POST',
      body: JSON.stringify({ topic }),
    }),

  updateSettings: (patch: Partial<CoachSettings>) =>
    apiJson<{ ok: boolean; settings: CoachSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  syncNow: () => apiJson<SyncResult>('/api/sync', { method: 'POST' }),
  fullImportBatch: (reset = false) =>
    apiJson<SyncResult>('/api/sync/full-import', {
      method: 'POST',
      body: JSON.stringify({ reset }),
    }),

  subscribePush: (sub: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    deviceLabel?: string;
  }) =>
    apiJson<{ ok: boolean }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(sub),
    }),
  unsubscribePush: (endpoint: string) =>
    apiJson<{ ok: boolean }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),
  testPush: () =>
    apiJson<{ sent: number; failed: number; removed: number; configured: boolean }>(
      '/api/push/test',
      { method: 'POST' }
    ),

  getChat: () =>
    apiJson<{ messages: ChatMessage[]; geminiConfigured: boolean; geminiModel: string }>(
      '/api/chat'
    ),
  clearChat: () => apiJson<{ ok: boolean }>('/api/chat', { method: 'DELETE' }),

  listNotes: () => apiJson<{ notes: LearnerNote[] }>('/api/notes'),
  createNote: (note: { category: LearnerNoteCategory; content: string; topic?: string | null }) =>
    apiJson<{ ok: boolean; note: LearnerNote }>('/api/notes', {
      method: 'POST',
      body: JSON.stringify(note),
    }),
  deleteNote: (id: string) =>
    apiJson<{ ok: boolean; deleted: boolean }>(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

export interface StreamErrorMeta {
  timedOut?: boolean;
  aborted?: boolean;
  mutated?: boolean;
  changedEntities?: string[];
  userSaved?: boolean;
}

export interface StreamCallbacks {
  onStatus?: (phase: 'thinking' | 'checking' | 'writing') => void;
  onUserSaved?: (message: ChatMessage) => void;
  onDelta?: (text: string) => void;
  onToolStart?: (name: string) => void;
  onToolEnd?: (event: ToolEvent, changedEntity: string | null) => void;
  onDone?: (message: ChatMessage) => void;
  onError?: (message: string, meta?: StreamErrorMeta) => void;
}

export interface StreamChatOptions {
  readOnlyRetry?: boolean;
  alreadyChanged?: string[];
  skipAppendUser?: boolean;
}

export async function streamChatMessage(
  message: string,
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
  options?: StreamChatOptions
): Promise<void> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    credentials: 'include',
    headers: buildHeaders(),
    body: JSON.stringify({
      message,
      ...(options?.readOnlyRetry ? { readOnlyRetry: true } : {}),
      ...(options?.alreadyChanged && options.alreadyChanged.length > 0
        ? { alreadyChanged: options.alreadyChanged }
        : {}),
      ...(options?.skipAppendUser ? { skipAppendUser: true } : {}),
    }),
    signal,
  });

  if (!res.ok) {
    let msg = `Chat request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    callbacks.onError?.(msg);
    return;
  }

  const reader = res.body?.getReader();
  if (!reader) {
    callbacks.onError?.('Streaming response unavailable.');
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIdx: number;
      while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
        const rawBlock = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        const lines = rawBlock.split('\n');
        let eventType = 'message';
        let dataStr = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventType = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        try {
          const payload = JSON.parse(dataStr) as Record<string, unknown>;
          if (eventType === 'status') {
            const phase = String(payload.phase ?? '');
            if (phase === 'thinking' || phase === 'checking' || phase === 'writing') {
              callbacks.onStatus?.(phase);
            }
          } else if (eventType === 'user_saved') {
            callbacks.onUserSaved?.(payload.message as ChatMessage);
          } else if (eventType === 'delta') {
            callbacks.onDelta?.(String(payload.text ?? ''));
          } else if (eventType === 'tool_start') {
            callbacks.onToolStart?.(String(payload.name ?? ''));
          } else if (eventType === 'tool_end') {
            callbacks.onToolEnd?.(
              payload.event as ToolEvent,
              payload.changedEntity ? String(payload.changedEntity) : null
            );
          } else if (eventType === 'done') {
            callbacks.onDone?.(payload.message as ChatMessage);
          } else if (eventType === 'error') {
            callbacks.onError?.(String(payload.message ?? 'Unknown chat error'), {
              timedOut: Boolean(payload.timedOut),
              aborted: Boolean(payload.aborted),
              mutated: Boolean(payload.mutated),
              changedEntities: Array.isArray(payload.changedEntities)
                ? payload.changedEntities.map((c) => String(c))
                : undefined,
              userSaved: Boolean(payload.userSaved),
            });
          }
        } catch {
          // Ignore malformed SSE chunk
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}
