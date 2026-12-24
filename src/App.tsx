import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  CalendarCheck,
  MessageSquare,
  RefreshCw,
  Settings,
  WifiOff,
} from 'lucide-react';
import { AlgorythmBunnyPreview } from './components/AlgorythmBunnyPreview.tsx';
import { BunnyStaticMark } from './components/AlgorythmBunnySlot.tsx';
import { ChatView } from './components/ChatView.tsx';
import { LoginView } from './components/LoginView.tsx';
import { ProgressView } from './components/ProgressView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { TodayView } from './components/TodayView.tsx';
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import { api, type AppSummaryResponse, type AuthStatus } from './lib/api.ts';

type Screen = 'today' | 'chat' | 'progress' | 'settings';

function readInitialScreen(): Screen {
  const param = new URLSearchParams(window.location.search).get('screen');
  if (param === 'chat' || param === 'progress' || param === 'settings' || param === 'today') {
    return param;
  }
  return 'today';
}

const NAV_ITEMS: Array<{ id: Screen; label: string; icon: typeof CalendarCheck }> = [
  { id: 'today', label: 'Today', icon: CalendarCheck },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'progress', label: 'Progress', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

function isBunnyPreview(): boolean {
  return new URLSearchParams(window.location.search).get('preview') === 'bunny';
}

export default function App() {
  if (isBunnyPreview()) {
    return <AlgorythmBunnyPreview />;
  }
  return <CoachApp />;
}

function CoachApp() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [screen, setScreen] = useState<Screen>(() => readInitialScreen());
  const [summary, setSummary] = useState<AppSummaryResponse | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [recentSolveBoost, setRecentSolveBoost] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isOnline = useOnlineStatus();

  const navigate = (next: Screen) => {
    setScreen(next);
    const url = new URL(window.location.href);
    url.searchParams.set('screen', next);
    window.history.replaceState({}, '', url.toString());
  };

  const loadSummary = useCallback(async () => {
    setLoadingData(true);
    setError(null);
    try {
      const data = await api.summary();
      setSummary((prev) => {
        if (prev) {
          const prevSolved = prev.today.filter((a) => a.status === 'solved').length;
          const nextSolved = data.today.filter((a) => a.status === 'solved').length;
          if (nextSolved > prevSolved) {
            setRecentSolveBoost(true);
            window.setTimeout(() => setRecentSolveBoost(false), 6500);
          }
        }
        return data;
      });
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401) {
        setAuth((prev) => (prev ? { ...prev, authenticated: false } : null));
      } else {
        setError(err instanceof Error ? err.message : 'Unable to load workspace data.');
      }
    } finally {
      setLoadingData(false);
    }
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.authStatus();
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

  // Refresh app view on window focus so updates from another device show cleanly.
  useEffect(() => {
    const onFocus = () => {
      if (auth?.authenticated) {
        void loadSummary();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [auth?.authenticated, loadSummary]);

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const syncRes = await api.syncNow();
      if (syncRes.newlyMarkedSolved.length > 0) {
        setRecentSolveBoost(true);
        window.setTimeout(() => setRecentSolveBoost(false), 6500);
      }
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setSummary(null);
    await checkAuth();
  };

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
    <div className="flex min-h-screen bg-[#FBE9DA] text-[#3B2112]">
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
          <a
            href="/?preview=bunny"
            className="mt-2 inline-block text-xs font-medium text-[#BF490E] hover:underline whitespace-nowrap"
          >
            3D Bunny Preview
          </a>
        </div>
      </aside>

      {/* Main shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact mobile top bar */}
        <header className="sticky top-0 z-30 flex h-[54px] items-center justify-between border-b border-[#EBD1B8] bg-[#FFF9F4]/95 px-4 lg:hidden">
          <span className="inline-flex items-center gap-2 font-display text-base font-bold tracking-tight text-[#3B2112] whitespace-nowrap">
            <BunnyStaticMark className="h-7 w-7 shrink-0 rounded-lg" />
            Algorythm
          </span>
          <div className="flex items-center gap-1 shrink-0">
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

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-5 pb-24 sm:px-6 lg:px-10 lg:py-8 lg:pb-10">
          {error && (
            <div
              role="alert"
              className="mb-5 rounded-2xl bg-[#FCECEB] px-4 py-3 text-sm text-[#991B1B] shadow-[0_8px_24px_-14px_rgba(153,27,27,0.25)]"
            >
              {error}
            </div>
          )}

          {!summary && loadingData ? (
            <div className="space-y-4">
              <div className="h-8 w-48 rounded-2xl bg-[#F2D8C2]" />
              <div className="h-48 rounded-3xl bg-[#F5DECB]" />
              <div className="h-36 rounded-3xl bg-[#F5DECB]" />
            </div>
          ) : summary ? (
            <>
              {screen === 'today' && (
                <TodayView
                  data={summary}
                  onRefresh={loadSummary}
                  onSyncNow={handleSyncNow}
                  syncing={syncing}
                  recentSolveBoost={recentSolveBoost}
                  onOpenChat={() => navigate('chat')}
                  onNavigateSettings={() => navigate('settings')}
                />
              )}
              {screen === 'chat' && (
                <ChatView
                  geminiConfigured={summary.capabilities.geminiConfigured}
                  onDataChanged={loadSummary}
                />
              )}
              {screen === 'progress' && (
                <ProgressView data={summary} onRefresh={loadSummary} />
              )}
              {screen === 'settings' && (
                <SettingsView
                  data={summary}
                  onRefresh={loadSummary}
                  onSyncNow={handleSyncNow}
                  syncing={syncing}
                  onLogout={handleLogout}
                />
              )}
            </>
          ) : null}
        </main>

        {/* Mobile bottom tab bar */}
        <nav
          aria-label="Mobile navigation"
          className="fixed bottom-0 left-0 right-0 z-40 grid h-[62px] grid-cols-4 border-t border-[#EBD1B8] bg-[#FFF9F4]/95 pb-safe lg:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = screen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                  active ? 'text-[#BF490E]' : 'text-[#6E4327]'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
