import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  CalendarCheck,
  CheckCircle2,
  MessageSquare,
  RefreshCw,
  Settings,
  WifiOff,
} from 'lucide-react';
import { getIstMinutesOfDay } from '../shared/timezone.ts';
import type { AvatarMood, DailyAssignment } from '../shared/types.ts';
import { BunnyStaticMark } from './components/AlgorythmBunnySlot.tsx';
import { ChatView } from './components/ChatView.tsx';
import { FloatingBunny, type AppScreen } from './components/FloatingBunny.tsx';
import { LoginView } from './components/LoginView.tsx';
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { ProgressView, type ProgressSubTab } from './components/ProgressView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { SolvedView } from './components/SolvedView.tsx';
import { TodayView } from './components/TodayView.tsx';
import { useChatSession } from './hooks/useChatSession.ts';
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import { api, setSessionToken, type AppSummaryResponse, type AuthStatus } from './lib/api.ts';
import {
  AUTO_SYNC_STORAGE_KEY,
  shouldAutoSync,
} from './lib/bunny-layout.ts';
import { getTelegramInitData, initTelegramMiniApp } from './lib/telegram-miniapp.ts';

function readInitialScreen(): AppScreen {
  const param = new URLSearchParams(window.location.search).get('screen');
  if (
    param === 'chat' ||
    param === 'progress' ||
    param === 'solved' ||
    param === 'settings' ||
    param === 'today'
  ) {
    return param;
  }
  return 'today';
}

function readStoredLastSyncMs(): number {
  try {
    const raw = window.localStorage.getItem(AUTO_SYNC_STORAGE_KEY);
    const num = raw ? Number(raw) : 0;
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
}

function storeLastSyncMs(ms: number): void {
  try {
    window.localStorage.setItem(AUTO_SYNC_STORAGE_KEY, String(ms));
  } catch {
    // ignore storage errors
  }
}

function deriveBuddyState(params: {
  today: DailyAssignment[];
  syncing: boolean;
  importing: boolean;
  importInterrupted: boolean;
  importPending: boolean;
  recentSolveBoost: boolean;
  screen: AppScreen;
  chatMood: AvatarMood;
  examModeActive?: boolean;
}): { mood: AvatarMood; line: string; bubble: string | null } {
  const {
    today,
    syncing,
    importing,
    importInterrupted,
    importPending,
    recentSolveBoost,
    screen,
    chatMood,
    examModeActive,
  } = params;
  const activeItems = today.filter((a) => a.status !== 'skipped');
  const pendingCount = activeItems.filter((a) => a.status === 'pending').length;
  const hasCarryOver = activeItems.some((a) => a.status === 'pending' && a.source === 'carry_over');
  const istMinutes = getIstMinutesOfDay(new Date());

  if (screen === 'chat' && !syncing && !importing && !recentSolveBoost) {
    return {
      mood: chatMood,
      line: '',
      bubble: null,
    };
  }

  if (examModeActive) {
    return {
      mood: 'waiting',
      line: 'Exam mode is on — plans, nudges, and streak loss are paused. Good luck!',
      bubble: 'Exam mode',
    };
  }

  if (importing) {
    return {
      mood: 'thinking',
      line: 'Importing your LeetCode history so I skip what you already solved…',
      bubble: 'Importing history…',
    };
  }

  if (importPending && activeItems.length === 0) {
    return {
      mood: importInterrupted ? 'nudge' : 'waiting',
      line: importInterrupted
        ? 'History import paused—tap Resume and I will pick up where we left off.'
        : 'Once your LeetCode history is imported, I will line up fresh unsolved problems.',
      bubble: importInterrupted ? 'Import paused' : null,
    };
  }

  if (syncing) {
    return {
      mood: 'thinking',
      line: 'Checking your latest LeetCode submissions…',
      bubble: 'Syncing LeetCode…',
    };
  }

  if (recentSolveBoost) {
    return {
      mood: 'solved',
      line: 'Nice solve! Saw your accepted run come through.',
      bubble: 'Nice solve!',
    };
  }

  if (activeItems.length > 0 && pendingCount === 0) {
    return {
      mood: 'solved',
      line: 'All done for today. Take a well-earned breather!',
      bubble: null,
    };
  }

  if (pendingCount > 0 && (istMinutes >= 17 * 60 || hasCarryOver)) {
    return {
      mood: 'nudge',
      line:
        pendingCount === 1
          ? 'Just 1 problem left whenever you have a moment.'
          : `${pendingCount} left on today's list. Ping me for a first hint.`,
      bubble: pendingCount === 1 ? '1 left today' : `${pendingCount} left today`,
    };
  }

  return {
    mood: 'waiting',
    line:
      pendingCount === 0
        ? "Today's plan is clear. Ask me anything anytime."
        : `${pendingCount} lined up today. Solve on LeetCode—no rush.`,
    bubble: null,
  };
}

const NAV_ITEMS: Array<{ id: AppScreen; label: string; icon: typeof CalendarCheck }> = [
  { id: 'today', label: 'Today', icon: CalendarCheck },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'solved', label: 'Solved', icon: CheckCircle2 },
  { id: 'progress', label: 'Progress', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  return <CoachApp />;
}

function CoachApp() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [screen, setScreen] = useState<AppScreen>(() => readInitialScreen());
  const [summary, setSummary] = useState<AppSummaryResponse | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [importState, setImportState] = useState<{
    running: boolean;
    imported: number;
    total: number | null;
    error: string | null;
    statusMessage: string | null;
    interrupted: boolean;
  }>({
    running: false,
    imported: 0,
    total: null,
    error: null,
    statusMessage: null,
    interrupted: false,
  });
  const [recentSolveBoost, setRecentSolveBoost] = useState(false);
  const [chatMood, setChatMood] = useState<AvatarMood>('waiting');
  const [solvedRefreshKey, setSolvedRefreshKey] = useState(0);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [progressSubTab, setProgressSubTab] = useState<ProgressSubTab>('overview');
  const [progressSubTabNonce, setProgressSubTabNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const isOnline = useOnlineStatus();

  const todayBunnyAnchorRef = useRef<HTMLDivElement | null>(null);
  const chatBunnyAnchorRef = useRef<HTMLDivElement | null>(null);
  const lastSyncAttemptMsRef = useRef<number>(readStoredLastSyncMs());
  const syncingRef = useRef(false);
  const solveBoostTimerRef = useRef<number>(0);
  const tgAutoLoginAttemptedRef = useRef(false);
  const autoImportActiveRef = useRef(false);
  const autoImportStoppedByErrorRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    return initTelegramMiniApp();
  }, []);

  const triggerSolveBoost = useCallback(() => {
    setRecentSolveBoost(true);
    if (solveBoostTimerRef.current) {
      window.clearTimeout(solveBoostTimerRef.current);
    }
    solveBoostTimerRef.current = window.setTimeout(() => {
      setRecentSolveBoost(false);
      solveBoostTimerRef.current = 0;
    }, 6500);
  }, []);

  useEffect(() => {
    return () => {
      if (solveBoostTimerRef.current) {
        window.clearTimeout(solveBoostTimerRef.current);
      }
    };
  }, []);

  const navigate = useCallback((next: AppScreen) => {
    setScreen(next);
    const url = new URL(window.location.href);
    url.searchParams.set('screen', next);
    window.history.replaceState({}, '', url.toString());
  }, []);

  const loadSummary = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = opts?.silent ?? false;
      if (!silent) {
        setLoadingData(true);
        setError(null);
      }
      try {
        const data = await api.summary();
        setSummary((prev) => {
          if (prev) {
            const prevSolved = prev.today.filter((a) => a.status === 'solved').length;
            const nextSolved = data.today.filter((a) => a.status === 'solved').length;
            if (nextSolved > prevSolved) {
              triggerSolveBoost();
            }
          }
          return data;
        });
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 401) {
          setAuth((prev) => (prev ? { ...prev, authenticated: false } : null));
        } else if (!silent) {
          setError(err instanceof Error ? err.message : 'Unable to load workspace data.');
        }
      } finally {
        if (!silent) {
          setLoadingData(false);
        }
      }
    },
    [triggerSolveBoost]
  );

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.authStatus();
      if (!status.authenticated && !tgAutoLoginAttemptedRef.current) {
        const initData = getTelegramInitData();
        if (initData) {
          tgAutoLoginAttemptedRef.current = true;
          try {
            const tgRes = await api.loginWithTelegram(initData);
            if (tgRes.ok) {
              if (tgRes.sessionToken) {
                setSessionToken(tgRes.sessionToken);
              }
              setAuth({ ...status, authenticated: true });
              await loadSummary();
              return;
            }
          } catch (err) {
            setError(
              err instanceof Error
                ? err.message
                : 'Could not verify your Telegram session. Sign in with your passphrase instead.'
            );
          }
        }
      }
      setAuth(status);
      if (status.authenticated) {
        await loadSummary();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to server.');
    }
  }, [loadSummary]);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  const handleSyncNow = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = opts?.silent ?? false;
      if (syncingRef.current) return;
      syncingRef.current = true;
      const attemptMs = Date.now();
      lastSyncAttemptMsRef.current = attemptMs;
      storeLastSyncMs(attemptMs);
      setSyncing(true);
      try {
        const syncRes = await api.syncNow();
        if (syncRes.newlyMarkedSolved.length > 0) {
          triggerSolveBoost();
        }
        setSolvedRefreshKey((k) => k + 1);
        await loadSummary({ silent });
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Sync failed.');
        }
      } finally {
        syncingRef.current = false;
        setSyncing(false);
      }
    },
    [loadSummary, triggerSolveBoost]
  );

  const runFullImportLoop = useCallback(async (opts?: { resetFirst?: boolean }) => {
    if (autoImportActiveRef.current) return;
    autoImportActiveRef.current = true;
    autoImportStoppedByErrorRef.current = false;

    setImportState((prev) => ({
      ...prev,
      running: true,
      imported: opts?.resetFirst ? 0 : prev.imported,
      error: null,
      interrupted: false,
      statusMessage: opts?.resetFirst
        ? 'Restarting full LeetCode history import…'
        : 'Starting LeetCode history import…',
    }));

    try {
      let keepGoing = true;
      let shouldReset = Boolean(opts?.resetFirst);
      while (keepGoing && mountedRef.current) {
        const res = await api.fullImportBatch(shouldReset);
        shouldReset = false;
        if (!mountedRef.current) break;

        if (!res.ok) {
          autoImportStoppedByErrorRef.current = true;
          setImportState((prev) => ({
            ...prev,
            running: false,
            error: res.message || 'Import paused due to an error.',
            interrupted: true,
            statusMessage: null,
          }));
          return;
        }

        const total =
          typeof res.totalSolved === 'number' && res.totalSolved >= 0
            ? res.totalSolved
            : null;
        const imported = res.hasMore ? res.cursorSkip : (total ?? res.cursorSkip);

        setImportState({
          running: res.hasMore,
          imported,
          total,
          error: null,
          statusMessage: res.message,
          interrupted: false,
        });

        setSolvedRefreshKey((k) => k + 1);
        setSummary((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            settings: {
              ...prev.settings,
              importCursorSkip: res.hasMore ? res.cursorSkip : 0,
              importCompleted: !res.hasMore,
              profileTotalSolved: total ?? prev.settings.profileTotalSolved,
            },
          };
        });

        if (res.hasMore) {
          await new Promise((resolve) => window.setTimeout(resolve, 400));
        } else {
          keepGoing = false;
        }
      }

      if (mountedRef.current) {
        setSolvedRefreshKey((k) => k + 1);
        await loadSummary({ silent: false });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      autoImportStoppedByErrorRef.current = true;
      setImportState((prev) => ({
        ...prev,
        running: false,
        error: err instanceof Error ? err.message : 'Import was interrupted. Tap Resume to continue.',
        interrupted: true,
        statusMessage: null,
      }));
    } finally {
      autoImportActiveRef.current = false;
    }
  }, [loadSummary]);

  // After login, automatically run resumable full-import batches only when LEETCODE_SESSION cookie is configured.
  const canFullImport = Boolean(summary?.capabilities.fullImportConfigured);
  useEffect(() => {
    if (
      !auth?.authenticated ||
      !summary ||
      summary.settings.importCompleted ||
      !canFullImport ||
      !isOnline ||
      autoImportActiveRef.current ||
      autoImportStoppedByErrorRef.current
    ) {
      return;
    }
    void runFullImportLoop();
  }, [
    auth?.authenticated,
    summary?.settings.importCompleted,
    canFullImport,
    isOnline,
    runFullImportLoop,
  ]);

  // When returning to the app, refresh summary and auto-sync LeetCode at most once every 5 minutes
  // without blocking the screen. Skip while initial full import is still pending.
  useEffect(() => {
    if (!auth?.authenticated || !summary?.settings.importCompleted) return;
    let debounceTimer = 0;

    const onReturn = () => {
      if (document.hidden) return;
      if (debounceTimer) return;
      debounceTimer = window.setTimeout(() => {
        debounceTimer = 0;
        if (document.hidden) return;
        const canSync = shouldAutoSync({
          nowMs: Date.now(),
          lastAttemptMs: lastSyncAttemptMsRef.current,
          lastSuccessfulSyncIso: summary?.settings.lastSuccessfulSyncAt ?? null,
          isAuthenticated: Boolean(auth?.authenticated),
          isOnline,
          leetcodeConfigured: Boolean(summary?.capabilities.leetcodeConfigured),
          isSyncing: syncingRef.current,
        });
        if (canSync) {
          void handleSyncNow({ silent: true });
        } else {
          void loadSummary({ silent: true });
        }
      }, 150);
    };

    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [
    auth?.authenticated,
    isOnline,
    summary?.settings.importCompleted,
    summary?.capabilities.leetcodeConfigured,
    summary?.settings.lastSuccessfulSyncAt,
    handleSyncNow,
    loadSummary,
  ]);

  const handleChatDataChanged = useCallback(async () => {
    await loadSummary({ silent: true });
  }, [loadSummary]);

  const chatSession = useChatSession({
    enabled: Boolean(auth?.authenticated && summary),
    onDataChanged: handleChatDataChanged,
  });

  const handleLogout = async () => {
    tgAutoLoginAttemptedRef.current = true;
    autoImportStoppedByErrorRef.current = true;
    await api.logout();
    setSummary(null);
    await checkAuth();
  };

  const buddy = useMemo(
    () =>
      deriveBuddyState({
        today: summary?.today ?? [],
        syncing,
        importing: importState.running,
        importInterrupted: importState.interrupted,
        importPending: Boolean(summary && !summary.settings.importCompleted),
        recentSolveBoost,
        screen,
        chatMood,
        examModeActive: summary?.examModeActive,
      }),
    [
      summary?.today,
      summary?.settings.importCompleted,
      summary?.examModeActive,
      syncing,
      importState.running,
      importState.interrupted,
      recentSolveBoost,
      screen,
      chatMood,
    ]
  );

  if (!auth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FBE9DA] text-sm text-[#6E4327]">
        Loading…
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <LoginView
        needsSetup={auth.needsSetup}
        onAuthenticated={() => {
          void checkAuth();
        }}
      />
    );
  }

  return (
    <div className="flex min-h-[var(--tg-viewport-height,100dvh)] bg-[#FBE9DA] text-[#3B2112]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[248px] lg:shrink-0 lg:flex-col lg:border-r lg:border-[#EBD1B8] lg:bg-[#FFF9F4]">
        <div className="px-6 py-6">
          <a
            href="/?screen=today"
            onClick={(e) => {
              e.preventDefault();
              navigate('today');
            }}
            className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-[#3B2112] whitespace-nowrap"
          >
            <BunnyStaticMark className="h-8 w-8 shrink-0 rounded-lg" />
            Algorythm
          </a>
        </div>

        <nav aria-label="Primary" className="flex-1 space-y-1 px-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = screen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`flex min-h-[42px] w-full items-center gap-3 rounded-2xl px-3.5 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#FBE2CC] text-[#9A3808]'
                    : 'text-[#6E4327] hover:bg-[#F7E5D5] hover:text-[#3B2112]'
                }`}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#F0DCC9] px-6 py-4 text-xs text-[#6E4327]">
          {summary && (
            <>
              <p className="font-medium text-[#3B2112]">{summary.progress.weekPlan.topicName}</p>
              <p className="mt-0.5 tabular-nums">
                {summary.progress.streakDays}-day streak · Asia/Kolkata
              </p>
            </>
          )}
        </div>
      </aside>

      {/* Main shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact mobile top bar */}
        <header className="sticky top-0 z-30 flex h-[calc(54px+var(--tg-safe-top,0px))] items-center justify-between border-b border-[#EBD1B8] bg-[#FFF9F4] px-4 pt-[var(--tg-safe-top,0px)] lg:hidden">
          <span className="inline-flex items-center gap-2 font-display text-base font-bold tracking-tight text-[#3B2112] whitespace-nowrap">
            <BunnyStaticMark className="h-7 w-7 shrink-0 rounded-lg" />
            Algorythm
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncNow()}
              aria-label="Sync with LeetCode"
              className="inline-flex h-[42px] w-[42px] items-center justify-center rounded-xl text-[#6E4327] hover:bg-[#F7E5D5] disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </div>
        </header>

        {!isOnline && (
          <div className="flex items-center justify-center gap-2 bg-[#FCE5C9] px-4 py-2 text-xs font-medium text-[#6E3611]">
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            Offline — showing cached data
          </div>
        )}

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-3 pb-[calc(8rem+max(env(safe-area-inset-bottom,0px),var(--tg-safe-bottom,0px)))] sm:px-6 sm:py-5 lg:px-10 lg:py-8 lg:pb-10">
          {error && (
            <div
              role="alert"
              className="mb-4 rounded-2xl bg-[#FCECEB] px-4 py-3 text-sm text-[#991B1B] shadow-[0_8px_24px_-14px_rgba(153,27,27,0.25)]"
            >
              {error}
            </div>
          )}

          {!summary && loadingData ? (
            <div className="space-y-4">
              <div className="h-8 w-48 rounded-2xl bg-[#F2D8C2]" />
              <div className="h-36 rounded-3xl bg-[#F5DECB]" />
              <div className="h-36 rounded-3xl bg-[#F5DECB]" />
            </div>
          ) : summary ? (
            <>
              {screen === 'today' && (
                <TodayView
                  data={summary}
                  buddyMood={buddy.mood}
                  buddyLine={buddy.line}
                  bunnyAnchorRef={todayBunnyAnchorRef}
                  importState={importState}
                  onResumeImport={() => {
                    autoImportStoppedByErrorRef.current = false;
                    void runFullImportLoop();
                  }}
                  onRefresh={() => loadSummary()}
                  onSyncNow={() => handleSyncNow()}
                  syncing={syncing}
                  onOpenChat={() => navigate('chat')}
                  onOpenProblemHelp={(slug) => {
                    void chatSession.openTutorChat(slug);
                    navigate('chat');
                  }}
                  onOpenQuiz={() => {
                    setProgressSubTab('quiz');
                    setProgressSubTabNonce((n) => n + 1);
                    navigate('progress');
                  }}
                  onNavigateSettings={() => navigate('settings')}
                />
              )}
              {screen === 'chat' && (
                <ChatView
                  geminiConfigured={summary.capabilities.geminiConfigured}
                  bunnyAnchorRef={chatBunnyAnchorRef}
                  onMoodChange={setChatMood}
                  session={chatSession}
                />
              )}
              {screen === 'solved' && (
                <SolvedView
                  topics={summary.topics}
                  leetcodeConfigured={summary.capabilities.leetcodeConfigured}
                  importState={importState}
                  onReimportAll={() => {
                    autoImportStoppedByErrorRef.current = false;
                    void runFullImportLoop({ resetFirst: true });
                  }}
                  onOpenProblemHelp={(slug) => {
                    void chatSession.openTutorChat(slug);
                    navigate('chat');
                  }}
                  refreshKey={solvedRefreshKey}
                />
              )}
              {screen === 'progress' && (
                <ProgressView
                  data={summary}
                  onRefresh={() => loadSummary()}
                  initialSubTab={progressSubTab}
                  subTabNonce={progressSubTabNonce}
                />
              )}
              {screen === 'settings' && (
                <SettingsView
                  data={summary}
                  onRefresh={() => loadSummary()}
                  onSyncNow={() => handleSyncNow()}
                  syncing={syncing}
                  onLogout={handleLogout}
                  onOpenSetup={() => setSetupOpen(true)}
                />
              )}
            </>
          ) : null}
        </main>

        {summary && (setupOpen || (!summary.settings.onboardingCompleted && !setupDismissed)) && (
          <OnboardingWizard
            topics={summary.topics}
            solvedCount={summary.progress.totals.profileTotalSolved ?? summary.progress.totals.solved}
            initialProfile={summary.settings.onboardingProfile ?? null}
            canClose={setupOpen}
            onComplete={async () => {
              setSetupOpen(false);
              setSetupDismissed(true);
              await loadSummary();
            }}
            onClose={() => {
              setSetupOpen(false);
              setSetupDismissed(true);
            }}
          />
        )}

        {/* Single persistent shared 3D bunny across Today, Chat, Progress, and Settings */}
        {summary && (
          <FloatingBunny
            screen={screen}
            mood={buddy.mood}
            bubbleText={buddy.bubble}
            todayAnchorRef={todayBunnyAnchorRef}
            chatAnchorRef={chatBunnyAnchorRef}
            onOpenChat={() => navigate('chat')}
          />
        )}

        {/* Mobile bottom tab bar */}
        <nav
          aria-label="Mobile navigation"
          className="fixed bottom-0 left-0 right-0 z-40 grid h-[calc(62px+max(env(safe-area-inset-bottom,0px),var(--tg-safe-bottom,0px)))] grid-cols-5 border-t border-[#EBD1B8] bg-[#FFF9F4] px-0.5 pb-tg-safe lg:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = screen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`flex min-h-[44px] min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-medium leading-none transition-colors ${
                  active ? 'text-[#BF490E]' : 'text-[#6E4327]'
                }`}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                <span className="max-w-full truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
