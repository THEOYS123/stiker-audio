import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bug,
  Disc3,
  Layers,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  RefreshCw,
  Settings,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { AdminsPanel } from './components/AdminsPanel';
import { AuthGate } from './components/AuthGate';
import { BroadcastsPanel } from './components/BroadcastsPanel';
import { BugsPanel } from './components/BugsPanel';
import { OperationsPanel } from './components/OperationsPanel';
import { OverviewPanel } from './components/OverviewPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { StudioMonitorPanel } from './components/StudioMonitorPanel';
import { UpdateCenterPanel } from './components/UpdateCenterPanel';
import { UsersPanel } from './components/UsersPanel';
import { ApiError, api } from './lib/api';
import type { DashboardOverview, StickerJobRecord } from './shared/types';

type TabId = 'overview' | 'studio' | 'operations' | 'updates' | 'users' | 'admins' | 'broadcasts' | 'bugs' | 'settings';

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview & Pairing', icon: LayoutDashboard },
  { id: 'studio', label: 'Studio Monitor', icon: Disc3 },
  { id: 'operations', label: 'Sessions & Providers', icon: Layers },
  { id: 'updates', label: 'Updates & Health', icon: Activity },
  { id: 'users', label: 'User Management', icon: Users },
  { id: 'admins', label: 'Admins & Audit', icon: Shield },
  { id: 'broadcasts', label: 'Announcements', icon: Megaphone },
  { id: 'bugs', label: 'Bug Reports', icon: Bug },
  { id: 'settings', label: 'Bot Configuration', icon: Settings },
];

export function App() {
  const [token, setToken] = useState<string | null>(null);
  const [adminUser, setAdminUser] = useState<string>('');
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [recentJobs, setRecentJobs] = useState<StickerJobRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [ov, jobsRes] = await Promise.all([api.getOverview(token), api.listJobs(token, 15)]);
      setOverview(ov);
      setRecentJobs(jobsRes.jobs);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setToken(null);
        return;
      }
      setError(err instanceof Error ? err.message : 'Gagal memuat dashboard.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void loadDashboard();
    const timer = setInterval(() => {
      void loadDashboard();
    }, 15_000);
    return () => clearInterval(timer);
  }, [token, loadDashboard]);

  if (!token) {
    return (
      <AuthGate
        onAuthenticated={(newToken, username) => {
          setToken(newToken);
          setAdminUser(username);
        }}
      />
    );
  }

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-[#0A0F1D] border-r border-slate-800/80">
        <div className="px-5 py-5 border-b border-slate-800/80">
          <div className="text-sm font-bold tracking-normal text-white font-display">STICKER SOUND BOT</div>
          <div className="text-xs text-slate-400 mt-0.5 truncate">
            WhatsApp Admin Console
          </div>
        </div>

        <nav aria-label="Navigasi utama dashboard" className="flex-1 px-3 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/50 border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/80 text-xs flex items-center justify-between gap-2">
          <div className="truncate">
            <div className="text-slate-300 font-medium truncate">{adminUser}</div>
            <div className="text-slate-500 text-[11px]">Administrator</div>
          </div>
          <button
            type="button"
            aria-label="Keluar dari dashboard"
            onClick={() => {
              setToken(null);
              setOverview(null);
            }}
            className="p-2 rounded-lg border border-slate-800 text-slate-400 hover:text-rose-300 hover:border-rose-500/40"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/70" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative w-64 max-w-[80vw] bg-[#0A0F1D] border-r border-slate-800 flex flex-col z-10">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <span className="text-sm font-bold text-white">STICKER SOUND BOT</span>
              <button
                type="button"
                aria-label="Tutup menu navigasi"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav aria-label="Navigasi seluler" className="flex-1 px-3 py-4 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium ${
                      active ? 'bg-emerald-500/15 text-emerald-300' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setToken(null);
                  setMobileNavOpen(false);
                }}
                className="w-full py-2 px-3 rounded-lg border border-slate-700 text-xs text-slate-300 flex items-center justify-center gap-2"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 bg-[#070B14]/95 backdrop-blur border-b border-slate-800/80 px-5 lg:px-8 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Buka menu navigasi"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-800 text-slate-300"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-semibold text-white truncate">{activeNav.label}</h1>
              <div className="text-xs text-slate-400 truncate">
                {overview ? `WhatsApp: ${overview.whatsapp.connectionState}` : 'Memuat status...'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadDashboard()}
            disabled={loading}
            className="px-3.5 py-2 rounded-lg bg-[#0D1322] border border-slate-700/80 hover:border-emerald-500/60 text-xs font-medium text-slate-200 flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Segarkan
          </button>
        </header>

        <main className="flex-1 p-5 lg:p-8 max-w-[1440px] w-full mx-auto">
          {error && (
            <div className="mb-6 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}

          {activeTab === 'overview' && overview && (
            <OverviewPanel
              token={token}
              overview={overview}
              recentJobs={recentJobs}
              onRefresh={loadDashboard}
            />
          )}

          {activeTab === 'overview' && !overview && (
            <div className="py-16 text-center text-sm text-slate-400">Memuat ringkasan sistem...</div>
          )}

          {activeTab === 'studio' && <StudioMonitorPanel token={token} onRefreshOverview={loadDashboard} />}
          {activeTab === 'operations' && <OperationsPanel token={token} />}
          {activeTab === 'updates' && <UpdateCenterPanel token={token} onRefreshOverview={loadDashboard} />}
          {activeTab === 'users' && <UsersPanel token={token} />}
          {activeTab === 'admins' && <AdminsPanel token={token} />}
          {activeTab === 'broadcasts' && <BroadcastsPanel token={token} />}
          {activeTab === 'bugs' && <BugsPanel token={token} />}
          {activeTab === 'settings' && (
            <SettingsPanel token={token} onConfigUpdated={loadDashboard} />
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
