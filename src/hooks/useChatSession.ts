import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentRole,
  ChatMessage,
  ChatRequestRecord,
  ChatRoutingInfo,
  PatternLessonInfo,
  ProblemStatementRecord,
  TutorThread,
} from '../../shared/types.ts';
import { HINT_REQUEST_MARKER, PATTERN_LESSON_MARKER } from '../../shared/tutor-pedagogy.ts';
import { api, streamChatMessage, type StreamErrorMeta } from '../lib/api.ts';

export interface FailedChatAttempt {
  message: string;
  mutated: boolean;
  changedEntities: string[];
  userSaved: boolean;
  agentRole: AgentRole;
  problemSlug: string | null;
}

export interface ChatSessionState {
  messages: ChatMessage[];
  loading: boolean;
  input: string;
  setInput: (value: string) => void;
  streaming: boolean;
  draftText: string;
  draftChanges: string[];
  phase: 'thinking' | 'checking' | 'writing';
  error: string | null;
  failedAttempt: FailedChatAttempt | null;
  canStop: boolean;
  activeAgent: AgentRole;
  activeThread: TutorThread | null;
  activeStatement: ProblemStatementRecord | null;
  statementError: string | null;
  patternLesson: PatternLessonInfo | null;
  foldedMessages: ChatMessage[];
  revisionFolded: boolean;
  tutorThreads: TutorThread[];
  handoffNotice: string | null;
  openTutorChat: (slug: string) => Promise<void>;
  switchToMainChat: () => Promise<void>;
  saveProblemStatement: (slug: string, statementText: string) => Promise<boolean>;
  requestHint: () => Promise<void>;
  requestPatternLesson: () => Promise<void>;
  sendMessage: (textToSend?: string) => Promise<void>;
  stopGeneration: () => Promise<void>;
  retryLast: () => void;
  clearChat: () => Promise<void>;
  refreshHistory: () => Promise<void>;
}

const CLIENT_CHAT_TIMEOUT_MS = 45_000;
const RUNNING_POLL_INTERVAL_MS = 1_500;

function makeClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `req_${crypto.randomUUID()}`;
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function deriveUnansweredRetry(
  messages: ChatMessage[],
  latestRequest: ChatRequestRecord | null | undefined,
  agentRole: AgentRole,
  problemSlug: string | null
): FailedChatAttempt | null {
  if (messages.length === 0) return null;
  const last = messages[messages.length - 1];
  if (last.role !== 'user') return null;
  const matchedLatest =
    latestRequest &&
    (latestRequest.userMessageId === last.id ||
      latestRequest.userMessage.trim() === last.content.trim());
  const changed = matchedLatest ? latestRequest.changedEntities : [];
  return {
    message: last.content,
    mutated: changed.length > 0,
    changedEntities: changed,
    userSaved: true,
    agentRole,
    problemSlug,
  };
}

function upsertThreadList(prev: TutorThread[], updated: TutorThread): TutorThread[] {
  const rest = prev.filter((t) => t.problemSlug !== updated.problemSlug);
  return [updated, ...rest].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
}

/**
 * Lifted chat session kept above individual screens so switching tabs never drops
 * an active reply or loses the typed draft. Supports Main chat (Algorythm) and
 * per-problem Tutor question chats with separate histories and revision folding.
 */
export function useChatSession(options: {
  enabled: boolean;
  onDataChanged: () => Promise<void>;
}): ChatSessionState {
  const { enabled, onDataChanged } = options;

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [foldedMessages, setFoldedMessages] = useState<ChatMessage[]>([]);
  const [revisionFolded, setRevisionFolded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftChanges, setDraftChanges] = useState<string[]>([]);
  const [phase, setPhase] = useState<'thinking' | 'checking' | 'writing'>('thinking');
  const [error, setError] = useState<string | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<FailedChatAttempt | null>(null);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);

  const [activeAgent, setActiveAgent] = useState<AgentRole>('main');
  const [activeThread, setActiveThread] = useState<TutorThread | null>(null);
  const [activeStatement, setActiveStatement] = useState<ProblemStatementRecord | null>(null);
  const [statementError, setStatementError] = useState<string | null>(null);
  const [patternLesson, setPatternLesson] = useState<PatternLessonInfo | null>(null);
  const [tutorThreads, setTutorThreads] = useState<TutorThread[]>([]);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeStreamRef = useRef(false);
  const activeRequestIdRef = useRef<string | null>(null);
  const activeAgentRef = useRef<AgentRole>('main');
  const activeProblemSlugRef = useRef<string | null>(null);
  const openingThreadRef = useRef(false);
  const onDataChangedRef = useRef(onDataChanged);

  useEffect(() => {
    onDataChangedRef.current = onDataChanged;
  }, [onDataChanged]);

  useEffect(() => {
    activeAgentRef.current = activeAgent;
    activeProblemSlugRef.current = activeThread?.problemSlug ?? null;
  }, [activeAgent, activeThread]);

  const clearRequestTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const applyMainServerSnapshot = useCallback(
    (res: {
      messages: ChatMessage[];
      activeRequest?: ChatRequestRecord | null;
      latestRequest?: ChatRequestRecord | null;
      tutorThreads?: TutorThread[];
    }) => {
      if (Array.isArray(res.tutorThreads)) {
        setTutorThreads(res.tutorThreads);
      }
      if (activeAgentRef.current !== 'main') return false;

      setMessages(res.messages);
      setFoldedMessages([]);
      setRevisionFolded(false);
      const running =
        res.activeRequest?.status === 'running' && (res.activeRequest.agentRole ?? 'main') === 'main'
          ? res.activeRequest
          : null;
      if (running) {
        activeRequestIdRef.current = running.requestId;
        setActiveRequestId(running.requestId);
        setStreaming(true);
        setDraftChanges(running.changedEntities ?? []);
        setError(null);
        setFailedAttempt(null);
        return true;
      }
      if (!activeStreamRef.current) {
        activeRequestIdRef.current = null;
        setActiveRequestId(null);
        setStreaming(false);
        const retry = deriveUnansweredRetry(res.messages, res.latestRequest, 'main', null);
        setFailedAttempt(retry);
        if (retry && res.latestRequest?.status === 'error' && res.latestRequest.errorMessage) {
          setError(res.latestRequest.errorMessage);
        } else if (retry && res.latestRequest?.status === 'cancelled') {
          setError('Reply was stopped before finishing. Tap Retry to try again.');
        } else {
          setError(null);
        }
      }
      return false;
    },
    []
  );

  const loadThreadDetail = useCallback(async (slug: string, markOpen: boolean) => {
    const detail = markOpen ? await api.openTutorThread(slug) : await api.getTutorThread(slug);
    setActiveAgent('tutor');
    activeAgentRef.current = 'tutor';
    setActiveThread(detail.thread);
    activeProblemSlugRef.current = detail.thread.problemSlug;
    setActiveStatement(detail.statement ?? null);
    setStatementError(detail.statementError ?? null);
    setPatternLesson(detail.patternLesson ?? null);
    setMessages(detail.messages);
    setFoldedMessages(detail.foldedMessages);
    setRevisionFolded(detail.revisionFolded);
    setTutorThreads((prev) => upsertThreadList(prev, detail.thread));
    setError(null);
    setFailedAttempt(null);
  }, []);

  const startPollingIfRunning = useCallback(() => {
    stopPolling();
    pollTimerRef.current = setInterval(() => {
      if (activeStreamRef.current) {
        stopPolling();
        return;
      }
      void api
        .getChat()
        .then((res) => {
          const stillRunning = applyMainServerSnapshot(res);
          if (!stillRunning) {
            stopPolling();
            if ((res.latestRequest?.changedEntities?.length ?? 0) > 0) {
              void onDataChangedRef.current();
            }
          }
        })
        .catch(() => {
          // Keep polling quietly on transient network blips
        });
    }, RUNNING_POLL_INTERVAL_MS);
  }, [applyMainServerSnapshot, stopPolling]);

  const refreshHistory = useCallback(async () => {
    if (!enabled || activeStreamRef.current || openingThreadRef.current) return;
    try {
      if (activeAgentRef.current === 'tutor' && activeProblemSlugRef.current) {
        await loadThreadDetail(activeProblemSlugRef.current, false);
        const listRes = await api.listTutorThreads().catch(() => null);
        if (listRes?.threads) setTutorThreads(listRes.threads);
        return;
      }
      const res = await api.getChat();
      const stillRunning = applyMainServerSnapshot(res);
      if (stillRunning) {
        startPollingIfRunning();
      } else {
        stopPolling();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load chat history.');
    } finally {
      setLoading(false);
    }
  }, [applyMainServerSnapshot, enabled, loadThreadDetail, startPollingIfRunning, stopPolling]);

  const openTutorChat = useCallback(
    async (slug: string) => {
      const cleanSlug = slug.trim();
      if (!cleanSlug) return;
      openingThreadRef.current = true;
      activeAgentRef.current = 'tutor';
      activeProblemSlugRef.current = cleanSlug;
      setActiveAgent('tutor');
      setLoading(true);
      setError(null);
      setHandoffNotice(null);
      try {
        await loadThreadDetail(cleanSlug, true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not open tutor chat for this problem.');
      } finally {
        openingThreadRef.current = false;
        setLoading(false);
      }
    },
    [loadThreadDetail]
  );

  const switchToMainChat = useCallback(async () => {
    setLoading(true);
    setError(null);
    setHandoffNotice(null);
    setActiveAgent('main');
    activeAgentRef.current = 'main';
    setActiveThread(null);
    activeProblemSlugRef.current = null;
    setActiveStatement(null);
    setStatementError(null);
    setPatternLesson(null);
    try {
      const res = await api.getChat();
      applyMainServerSnapshot(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load main chat.');
    } finally {
      setLoading(false);
    }
  }, [applyMainServerSnapshot]);

  useEffect(() => {
    if (!enabled) {
      stopPolling();
      setLoading(false);
      return;
    }
    void refreshHistory();
    return () => {
      stopPolling();
    };
  }, [enabled, refreshHistory, stopPolling]);

  useEffect(() => {
    return () => {
      clearRequestTimer();
      stopPolling();
    };
  }, [clearRequestTimer, stopPolling]);

  const applyRoutingTransition = useCallback(
    (routing?: ChatRoutingInfo) => {
      if (!routing) return;
      if (routing.handoffNote) {
        setHandoffNotice(routing.handoffNote);
      }
      if (routing.switched) {
        if (routing.activeAgent === 'main') {
          setActiveAgent('main');
          activeAgentRef.current = 'main';
          setActiveThread(null);
          activeProblemSlugRef.current = null;
          setFoldedMessages([]);
          setRevisionFolded(false);
        } else if (routing.activeAgent === 'tutor' && routing.activeProblemSlug) {
          setActiveAgent('tutor');
          activeAgentRef.current = 'tutor';
          activeProblemSlugRef.current = routing.activeProblemSlug;
        }
      }
    },
    []
  );

  const executeSend = useCallback(
    async (
      clean: string,
      retryOpts?: {
        readOnlyRetry: boolean;
        alreadyChanged: string[];
        skipAppendUser: boolean;
        agentRole?: AgentRole;
        problemSlug?: string | null;
      }
    ) => {
      if (!clean || activeStreamRef.current) return;

      stopPolling();
      const isRetry = Boolean(retryOpts);
      const requestId = makeClientRequestId();
      const optimisticId = `tmp_${Date.now()}`;
      const sendRole: AgentRole = retryOpts?.agentRole ?? activeAgentRef.current;
      const sendSlug: string | null =
        retryOpts?.problemSlug !== undefined ? retryOpts.problemSlug : activeProblemSlugRef.current;

      activeStreamRef.current = true;
      activeRequestIdRef.current = requestId;
      setActiveRequestId(requestId);
      setError(null);
      setHandoffNotice(null);
      setFailedAttempt(null);
      if (!isRetry) setInput('');
      setStreaming(true);
      setDraftText('');
      setDraftChanges(retryOpts?.alreadyChanged ? [...retryOpts.alreadyChanged] : []);
      setPhase('thinking');

      if (!isRetry) {
        const optimisticMsg: ChatMessage = {
          id: optimisticId,
          role: 'user',
          content: clean,
          toolEvents: [],
          changedEntities: [],
          origin: 'user',
          mood: null,
          agentRole: sendRole,
          problemSlug: sendSlug,
          createdAt: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, optimisticMsg]);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      let timedOutLocally = false;
      let stoppedByUser = false;
      let userSaved = Boolean(retryOpts?.skipAppendUser);
      let mutated = Boolean(retryOpts?.alreadyChanged && retryOpts.alreadyChanged.length > 0);
      const localChanges: string[] = [...(retryOpts?.alreadyChanged ?? [])];
      let settled = false;
      let switchedToSlug: string | null = null;
      let switchedToMain = false;

      const armTimer = () => {
        clearRequestTimer();
        timerRef.current = setTimeout(() => {
          timedOutLocally = true;
          controller.abort();
        }, CLIENT_CHAT_TIMEOUT_MS);
      };
      armTimer();

      const finish = () => {
        clearRequestTimer();
        activeStreamRef.current = false;
        activeRequestIdRef.current = null;
        setActiveRequestId(null);
        setStreaming(false);
        setDraftText('');
        setPhase('thinking');
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      };

      const recordFailure = (msg: string, meta?: StreamErrorMeta) => {
        if (settled) return;
        settled = true;
        const effectiveMutated = Boolean(meta?.mutated) || mutated;
        const effectiveChanges =
          meta?.changedEntities && meta.changedEntities.length > 0
            ? meta.changedEntities
            : localChanges;
        const effectiveUserSaved = Boolean(meta?.userSaved) || userSaved;

        finish();
        setError(msg);
        setFailedAttempt({
          message: clean,
          mutated: effectiveMutated,
          changedEntities: effectiveChanges,
          userSaved: effectiveUserSaved,
          agentRole: sendRole,
          problemSlug: sendSlug,
        });
        if (effectiveMutated) {
          void onDataChangedRef.current();
        }
      };

      try {
        await streamChatMessage(
          clean,
          {
            onRequestId: (id) => {
              activeRequestIdRef.current = id;
              setActiveRequestId(id);
            },
            onRouting: (routing) => {
              if (routing.switched && routing.activeAgent === 'tutor' && routing.activeProblemSlug) {
                switchedToSlug = routing.activeProblemSlug;
                switchedToMain = false;
              } else if (routing.switched && routing.activeAgent === 'main') {
                switchedToMain = true;
                switchedToSlug = null;
              }
              applyRoutingTransition(routing);
            },
            onThreadUpdated: (thread) => {
              setTutorThreads((prev) => upsertThreadList(prev, thread));
              if (
                activeAgentRef.current === 'tutor' &&
                (activeProblemSlugRef.current === thread.problemSlug || switchedToSlug === thread.problemSlug)
              ) {
                setActiveThread(thread);
                setRevisionFolded(thread.revisionFolded);
              }
            },
            onStatus: (nextPhase) => {
              armTimer();
              setPhase(nextPhase);
            },
            onUserSaved: (savedMsg) => {
              armTimer();
              userSaved = true;
              setMessages((prev) => {
                if (prev.some((m) => m.id === savedMsg.id)) return prev;
                const hasTmp = prev.some((m) => m.id === optimisticId);
                if (hasTmp) {
                  return prev.map((m) => (m.id === optimisticId ? savedMsg : m));
                }
                return [...prev, savedMsg];
              });
            },
            onDelta: (chunk) => {
              armTimer();
              setPhase('writing');
              setDraftText((prev) => prev + chunk);
            },
            onToolStart: () => {
              armTimer();
              setPhase('checking');
            },
            onToolEnd: (_ev, changed) => {
              armTimer();
              if (changed) {
                mutated = true;
                localChanges.push(changed);
                setDraftChanges([...localChanges]);
              }
            },
            onDone: (assistantMsg, doneRouting) => {
              if (settled) return;
              settled = true;
              finish();
              if (doneRouting) {
                applyRoutingTransition(doneRouting);
              }
              setMessages((prev) =>
                prev.some((m) => m.id === assistantMsg.id) ? prev : [...prev, assistantMsg]
              );
              setDraftChanges([]);
              setFailedAttempt(null);
              if (switchedToMain) {
                void api
                  .getChat()
                  .then((res) => applyMainServerSnapshot(res))
                  .catch(() => {});
              } else if (switchedToSlug) {
                void loadThreadDetail(switchedToSlug, false).catch(() => {});
              }
              if (mutated || assistantMsg.changedEntities.length > 0) {
                void onDataChangedRef.current();
              }
            },
            onError: (msg, meta) => {
              if (meta?.aborted) stoppedByUser = true;
              recordFailure(msg, meta);
            },
          },
          controller.signal,
          {
            requestId,
            agentRole: sendRole,
            problemSlug: sendSlug,
            ...(retryOpts ?? {}),
          }
        );

        if (!settled) {
          recordFailure(
            mutated
              ? 'Connection dropped before the reply finished. Any changes shown above are already saved—tap Retry to finish without repeating them.'
              : 'Connection dropped before the reply finished. Tap Retry to try again.'
          );
        }
      } catch (err) {
        if (settled) return;
        if (stoppedByUser || (err instanceof Error && err.name === 'AbortError' && !timedOutLocally)) {
          recordFailure(
            mutated
              ? 'Stopped. Any changes shown above are already saved—tap Retry to finish without repeating them.'
              : 'Reply stopped. Tap Retry to try again.',
            { aborted: true }
          );
        } else if (timedOutLocally) {
          recordFailure(
            mutated
              ? 'Algorythm took too long to finish replying. Any changes shown above are already saved—tap Retry to finish without repeating them.'
              : 'Algorythm took too long to reply. Tap Retry to try again.'
          );
        } else {
          recordFailure(
            err instanceof Error ? err.message : 'Something went wrong. Tap Retry to try again.'
          );
        }
      } finally {
        if (!settled) {
          finish();
        }
      }
    },
    [applyMainServerSnapshot, applyRoutingTransition, clearRequestTimer, loadThreadDetail, stopPolling]
  );

  const sendMessage = useCallback(
    async (textToSend?: string) => {
      const clean = (textToSend ?? input).trim();
      if (!clean || activeStreamRef.current || streaming) return;
      await executeSend(clean);
    },
    [executeSend, input, streaming]
  );

  const stopGeneration = useCallback(async () => {
    const reqId = activeRequestIdRef.current ?? activeRequestId;
    if (reqId) {
      await api.stopChat(reqId).catch(() => {});
    }
    abortRef.current?.abort();
    stopPolling();
    if (!activeStreamRef.current && reqId) {
      setStreaming(false);
      setActiveRequestId(null);
      activeRequestIdRef.current = null;
      await refreshHistory();
    }
  }, [activeRequestId, refreshHistory, stopPolling]);

  const retryLast = useCallback(() => {
    if (!failedAttempt || activeStreamRef.current || streaming) return;
    if (failedAttempt.mutated) {
      void executeSend(failedAttempt.message, {
        readOnlyRetry: true,
        alreadyChanged: failedAttempt.changedEntities,
        skipAppendUser: true,
        agentRole: failedAttempt.agentRole,
        problemSlug: failedAttempt.problemSlug,
      });
    } else if (failedAttempt.userSaved) {
      void executeSend(failedAttempt.message, {
        readOnlyRetry: false,
        alreadyChanged: [],
        skipAppendUser: true,
        agentRole: failedAttempt.agentRole,
        problemSlug: failedAttempt.problemSlug,
      });
    } else {
      setMessages((prev) => prev.filter((m) => !m.id.startsWith('tmp_')));
      void executeSend(failedAttempt.message, {
        readOnlyRetry: false,
        alreadyChanged: [],
        skipAppendUser: false,
        agentRole: failedAttempt.agentRole,
        problemSlug: failedAttempt.problemSlug,
      });
    }
  }, [executeSend, failedAttempt, streaming]);

  const clearChat = useCallback(async () => {
    try {
      if (activeRequestIdRef.current) {
        await api.stopChat(activeRequestIdRef.current).catch(() => {});
      }
      clearRequestTimer();
      stopPolling();
      abortRef.current?.abort();
      activeStreamRef.current = false;
      activeRequestIdRef.current = null;
      setActiveRequestId(null);
      setStreaming(false);
      if (activeAgentRef.current === 'main') {
        await api.clearChat();
      }
      setMessages([]);
      setError(null);
      setFailedAttempt(null);
      setDraftChanges([]);
      setDraftText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear history.');
    }
  }, [clearRequestTimer, stopPolling]);

  const saveProblemStatement = useCallback(async (slug: string, statementText: string) => {
    const trimmed = statementText.trim();
    if (trimmed.length < 10) {
      setError('Please paste the full problem statement (at least 10 characters).');
      return false;
    }
    try {
      const res = await api.saveTutorStatement(slug, { statementText: trimmed });
      setActiveStatement(res.statement);
      setStatementError(null);
      setError(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save problem statement.');
      return false;
    }
  }, []);

  const requestHint = useCallback(async () => {
    if (activeAgentRef.current !== 'tutor' || !activeProblemSlugRef.current) return;
    await executeSend(`${HINT_REQUEST_MARKER} Give me the next hint step.`);
  }, [executeSend]);

  const requestPatternLesson = useCallback(async () => {
    if (activeAgentRef.current !== 'tutor' || !activeProblemSlugRef.current) return;
    const pat = patternLesson?.patternName ? ` on ${patternLesson.patternName}` : '';
    await executeSend(`${PATTERN_LESSON_MARKER} Give me the quick under-2-minute lesson${pat}.`);
  }, [executeSend, patternLesson]);

  return {
    messages,
    loading,
    input,
    setInput,
    streaming,
    draftText,
    draftChanges,
    phase,
    error,
    failedAttempt,
    canStop: streaming && Boolean(activeRequestId),
    activeAgent,
    activeThread,
    activeStatement,
    statementError,
    patternLesson,
    foldedMessages,
    revisionFolded,
    tutorThreads,
    handoffNotice,
    openTutorChat,
    switchToMainChat,
    saveProblemStatement,
    requestHint,
    requestPatternLesson,
    sendMessage,
    stopGeneration,
    retryLast,
    clearChat,
    refreshHistory,
  };
}
