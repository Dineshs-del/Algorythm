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
      setSummary(data);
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

  // Refresh on window focus so changes from another device show immediately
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
      await api.syncNow();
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
      <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] text-sm text-[#6B7280]">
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
    <div className="flex min-h-screen bg-[#F7F8FA] text-[#111827]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[248px] lg:shrink-0 lg:flex-col lg:border-r lg:border-[#E4E7EC] lg:bg-white">
        <div className="px-6 py-6">
          <a
            href="/?screen=today"
            onClick={(e) => {
              e.preventDefault();
              navigate('today');
            }}
            className="font-display text-lg font-bold tracking-tight text-[#111827] whitespace-nowrap"
          >
            LeetCode Coach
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
                className={`flex min-h-[42px] w-full items-center gap-3 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#F0F4FF] text-[#1D4ED8]'
                    : 'text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#111827]'
                }`}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#ECEEF2] px-6 py-4 text-xs text-[#6B7280]">
          {summary && (
            <>
              <p className="font-medium text-[#374151]">{summary.progress.weekPlan.topicName}</p>
              <p className="mt-0.5 tabular-nums">
                {summary.progress.streakDays}-day streak · Asia/Kolkata
              </p>
            </>
          )}
          <a
            href="/?preview=bunny"
            className="mt-2 inline-block text-xs font-medium text-[#C25A1A] hover:underline whitespace-nowrap"
          >
            3D Bunny Preview
          </a>
        </div>
      </aside>

      {/* Main shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact mobile top bar */}
        <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between border-b border-[#E4E7EC] bg-white/95 px-4 backdrop-blur-sm lg:hidden">
          <span className="font-display text-base font-bold tracking-tight text-[#111827] whitespace-nowrap">
            LeetCode Coach
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href="/?preview=bunny"
              className="rounded-lg px-2.5 py-2 text-xs font-medium text-[#C25A1A] hover:bg-[#FFF5EC] whitespace-nowrap shrink-0"
            >
              3D Bunny
            </a>
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncNow()}
              aria-label="Sync with LeetCode"
              className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg text-[#374151] hover:bg-[#F3F4F6] disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </div>
        </header>

        {!isOnline && (
          <div className="flex items-center justify-center gap-2 bg-[#FEF3C7] px-4 py-2 text-xs font-medium text-[#92400E]">
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            Offline — showing cached data
          </div>
        )}

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 pb-24 sm:px-6 lg:px-10 lg:py-8 lg:pb-10">
          {error && (
            <div
              role="alert"
              className="mb-5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]"
            >
              {error}
            </div>
          )}

          {!summary && loadingData ? (
            <div className="space-y-4">
              <div className="h-8 w-48 rounded-lg bg-[#E4E7EC]" />
              <div className="h-36 rounded-xl bg-[#ECEEF2]" />
              <div className="h-36 rounded-xl bg-[#ECEEF2]" />
            </div>
          ) : summary ? (
            <>
              {screen === 'today' && (
                <TodayView
                  data={summary}
                  onRefresh={loadSummary}
                  onSyncNow={handleSyncNow}
                  syncing={syncing}
                  onNavigateSettings={() => navigate('settings')}
                />
              )}
              {screen === 'chat' && (
                <ChatView
                  geminiConfigured={summary.capabilities.geminiConfigured}
                  geminiModel={summary.capabilities.geminiModel}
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
          className="fixed bottom-0 left-0 right-0 z-40 grid h-[60px] grid-cols-4 border-t border-[#E4E7EC] bg-white/95 backdrop-blur-sm pb-safe lg:hidden"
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
                  active ? 'text-[#1D4ED8]' : 'text-[#6B7280]'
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
