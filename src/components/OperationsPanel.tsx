import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Ban, Globe, Layers, RefreshCw, Search } from 'lucide-react';
import { api } from '../lib/api';
import type {
  DashboardOverview,
  JobStatus,
  MediaSessionRecord,
  PlatformProviderId,
  ProviderStatusRecord,
  SessionState,
  StickerJobRecord,
} from '../shared/types';

interface OperationsPanelProps {
  token: string;
}

type SubView = 'sessions' | 'providers' | 'jobs';

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const OperationsPanel: React.FC<OperationsPanelProps> = ({ token }) => {
  const [subView, setSubView] = useState<SubView>('sessions');
  const [sessions, setSessions] = useState<MediaSessionRecord[]>([]);
  const [sessionSummary, setSessionSummary] = useState<DashboardOverview['sessionsSummary'] | null>(null);
  const [sessionFilter, setSessionFilter] = useState<SessionState | 'ACTIVE' | 'ALL'>('ACTIVE');

  const [providers, setProviders] = useState<ProviderStatusRecord[]>([]);

  const [jobs, setJobs] = useState<StickerJobRecord[]>([]);
  const [jobSearch, setJobSearch] = useState('');
  const [jobStatusFilter, setJobStatusFilter] = useState<JobStatus | 'ALL'>('ALL');
  const [jobInputFilter, setJobInputFilter] = useState<string>('ALL');

  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sessRes, provRes, jobsRes] = await Promise.all([
        api.listSessions(token, sessionFilter, 80),
        api.listProviders(token),
        api.listJobs(token, {
          search: jobSearch.trim() || undefined,
          status: jobStatusFilter,
          inputType: jobInputFilter,
          limit: 80,
        }),
      ]);
      setSessions(sessRes.sessions);
      setSessionSummary(sessRes.summary);
      setProviders(provRes.providers);
      setJobs(jobsRes.jobs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data operasional.');
    } finally {
      setLoading(false);
    }
  }, [token, sessionFilter, jobSearch, jobStatusFilter, jobInputFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCancelSession = async (sessionId: string) => {
    setError(null);
    setNotice(null);
    try {
      await api.cancelSession(token, sessionId);
      setNotice(`Sesi ${sessionId} dibatalkan dan media sementara dibersihkan.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membatalkan sesi.');
    }
  };

  const handleToggleProvider = async (providerId: PlatformProviderId, nextEnabled: boolean) => {
    setError(null);
    setNotice(null);
    try {
      const res = await api.toggleProvider(token, providerId, nextEnabled);
      setProviders((prev) => prev.map((p) => (p.provider === providerId ? res.provider : p)));
      setNotice(`Provider ${res.provider.displayName} ${nextEnabled ? 'diaktifkan' : 'dinonaktifkan'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status provider.');
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setError(null);
    setNotice(null);
    try {
      await api.cancelJob(token, jobId);
      setNotice(`Job ${jobId} berhasil dibatalkan.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membatalkan job.');
    }
  };

  const capabilityColor = (cap: ProviderStatusRecord['capability']): string => {
    if (cap === 'SUPPORTED') return 'text-emerald-400';
    if (cap === 'SUPPORTED_WITH_AUTH') return 'text-cyan-400';
    if (cap === 'METADATA_ONLY') return 'text-amber-400';
    return 'text-rose-400';
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Menunggu Pilihan (1/2/3)</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-white">
            {sessionSummary?.awaitingChoice ?? 0}
          </div>
        </div>
        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Menunggu Audio Baru</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-cyan-400">
            {sessionSummary?.awaitingAudio ?? 0}
          </div>
        </div>
        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Sedang Diproses / Antrean</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-emerald-400">
            {(sessionSummary?.processing ?? 0) + (sessionSummary?.queued ?? 0)}
          </div>
        </div>
        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Provider Aktif / Total</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-white">
            {providers.filter((p) => p.enabled).length} / {providers.length}
          </div>
        </div>
      </div>

      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSubView('sessions')}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 whitespace-nowrap border ${
              subView === 'sessions'
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                : 'bg-[#0D1322] text-slate-400 border-slate-800 hover:text-white'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Session Monitoring
          </button>
          <button
            type="button"
            onClick={() => setSubView('providers')}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 whitespace-nowrap border ${
              subView === 'providers'
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                : 'bg-[#0D1322] text-slate-400 border-slate-800 hover:text-white'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            Platform Providers
          </button>
          <button
            type="button"
            onClick={() => setSubView('jobs')}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 whitespace-nowrap border ${
              subView === 'jobs'
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                : 'bg-[#0D1322] text-slate-400 border-slate-800 hover:text-white'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Job Management
          </button>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg bg-[#0D1322] border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Muat Ulang
        </button>
      </div>

      {/* View 1: Session Monitoring */}
      {subView === 'sessions' && (
        <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Sesi Media Persisten (SQLite)</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Pantau sesi konfirmasi media, sesi menunggu audio baru, dan batalkan jika macet.
              </p>
            </div>
            <select
              aria-label="Filter status sesi"
              value={sessionFilter}
              onChange={(e) => setSessionFilter(e.target.value as SessionState | 'ACTIVE' | 'ALL')}
              className="px-3 py-1.5 bg-[#070B14] border border-slate-700 rounded-lg text-xs text-white"
            >
              <option value="ACTIVE">Sesi Aktif</option>
              <option value="AWAITING_MEDIA_CHOICE">Awaiting Choice</option>
              <option value="AWAITING_AUDIO">Awaiting Audio</option>
              <option value="STUDIO_IMAGE_CHOICE">Studio: Image Choice</option>
              <option value="STUDIO_SOURCE_CHOICE">Studio: Source Choice</option>
              <option value="STUDIO_AWAITING_MEDIA">Studio: Awaiting Audio/Media</option>
              <option value="STUDIO_AUDIO_EDIT">Studio: Audio Editor</option>
              <option value="STUDIO_PREVIEW">Studio: Preview</option>
              <option value="BATCH_COLLECTING">Batch Collecting</option>
              <option value="PROCESSING">Processing</option>
              <option value="EXPIRED">Expired</option>
              <option value="ALL">Semua Sesi</option>
            </select>
          </div>

          {sessions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Tidak ada sesi pada filter ini. Sesi akan muncul otomatis saat pengguna mengirim gambar, video, atau link.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                  <tr>
                    <th className="py-3 px-4 font-medium">Session ID</th>
                    <th className="py-3 px-4 font-medium">Pengguna</th>
                    <th className="py-3 px-4 font-medium">Input & Sumber</th>
                    <th className="py-3 px-4 font-medium">State & Mode</th>
                    <th className="py-3 px-4 font-medium">Opsi (Crop/Qual/Trim)</th>
                    <th className="py-3 px-4 font-medium">Kedaluwarsa</th>
                    <th className="py-3 px-4 font-medium text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {sessions.map((s) => {
                    const isTerminal = ['COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(s.sessionState);
                    return (
                      <tr key={s.sessionId} className="hover:bg-slate-800/30">
                        <td className="py-2.5 px-4 font-mono text-slate-300">{s.sessionId}</td>
                        <td className="py-2.5 px-4 text-slate-200">
                          {s.userPushName || s.userPhone || s.userId}
                        </td>
                        <td className="py-2.5 px-4 text-slate-300">
                          {s.inputMediaType} · {s.sourcePlatform}
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="font-mono text-cyan-300">{s.sessionState}</div>
                          {s.selectedMode && <div className="text-slate-400 text-[11px]">{s.selectedMode}</div>}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-400">
                          {s.cropMode} · {s.qualityPreset}
                          {s.trimStart != null && s.trimEnd != null ? ` · ${s.trimStart}s-${s.trimEnd}s` : ''}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-400">
                          {formatDateTime(s.expiresAt)}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {!isTerminal ? (
                            <button
                              type="button"
                              onClick={() => void handleCancelSession(s.sessionId)}
                              className="px-2.5 py-1 rounded border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              <Ban className="w-3 h-3" />
                              Batalkan
                            </button>
                          ) : (
                            <span className="text-slate-500 text-[11px]">Selesai</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* View 2: Provider Monitoring */}
      {subView === 'providers' && (
        <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80">
            <h2 className="text-sm font-semibold text-white">Multi-Platform URL Providers</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Status kapabilitas platform dilaporkan secara jujur tanpa login/DRM bypass.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-3 px-4 font-medium">Platform</th>
                  <th className="py-3 px-4 font-medium">Kapabilitas</th>
                  <th className="py-3 px-4 font-medium">Fitur & Catatan</th>
                  <th className="py-3 px-4 font-medium text-right">Sukses / Error</th>
                  <th className="py-3 px-4 font-medium">Terakhir Dicek</th>
                  <th className="py-3 px-4 font-medium text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {providers.map((p) => (
                  <tr key={p.provider} className="hover:bg-slate-800/30">
                    <td className="py-3 px-4">
                      <div className="font-medium text-white">{p.displayName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{p.provider}</div>
                    </td>
                    <td className={`py-3 px-4 font-mono font-medium ${capabilityColor(p.capability)}`}>
                      {p.capability}
                    </td>
                    <td className="py-3 px-4 text-slate-300 max-w-md">
                      <div>{p.supportedFeatures.join(' · ')}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{p.notes}</div>
                      {p.lastError && (
                        <div className="text-[11px] text-rose-400/90 mt-0.5 truncate">Error: {p.lastError}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                      <span className="text-emerald-400">{p.successCount}</span> /{' '}
                      <span className="text-rose-400">{p.errorCount}</span>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-400">
                      {formatDateTime(p.lastChecked)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => void handleToggleProvider(p.provider, !p.enabled)}
                        className={`px-3 py-1 rounded border text-[11px] font-medium whitespace-nowrap ${
                          p.enabled
                            ? 'border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10'
                            : 'border-slate-700 text-slate-400 hover:text-white'
                        }`}
                      >
                        {p.enabled ? 'Aktif (Nonaktifkan)' : 'Nonaktif (Aktifkan)'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* View 3: Job Management */}
      {subView === 'jobs' && (
        <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-white">Manajemen Job Pemrosesan Stiker</h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={jobSearch}
                  onChange={(e) => setJobSearch(e.target.value)}
                  placeholder="Cari Job ID / nomor..."
                  className="pl-8 pr-3 py-1.5 bg-[#070B14] border border-slate-700 rounded-lg text-xs text-white placeholder-slate-500"
                />
              </div>
              <select
                aria-label="Filter status job"
                value={jobStatusFilter}
                onChange={(e) => setJobStatusFilter(e.target.value as JobStatus | 'ALL')}
                className="px-2.5 py-1.5 bg-[#070B14] border border-slate-700 rounded-lg text-xs text-white"
              >
                <option value="ALL">Semua Status</option>
                <option value="SUCCESS">SUCCESS</option>
                <option value="FAILED">FAILED</option>
                <option value="PROCESSING">PROCESSING</option>
                <option value="QUEUED">QUEUED</option>
                <option value="CANCELLED">CANCELLED</option>
              </select>
              <select
                aria-label="Filter tipe input"
                value={jobInputFilter}
                onChange={(e) => setJobInputFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-[#070B14] border border-slate-700 rounded-lg text-xs text-white"
              >
                <option value="ALL">Semua Input</option>
                <option value="video">Video</option>
                <option value="video_audio">Video + Audio Baru</option>
                <option value="image">Gambar</option>
                <option value="image_audio">Gambar + Audio</option>
                <option value="tiktok">TikTok</option>
                <option value="url">Link Media (URL)</option>
              </select>
            </div>
          </div>

          {jobs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Tidak ada job stiker yang cocok dengan filter pencarian saat ini.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                  <tr>
                    <th className="py-3 px-4 font-medium">Job ID</th>
                    <th className="py-3 px-4 font-medium">Pengguna</th>
                    <th className="py-3 px-4 font-medium">Input → Output</th>
                    <th className="py-3 px-4 font-medium">Audio Mode & Opsi</th>
                    <th className="py-3 px-4 font-medium text-right">Ukuran / Waktu</th>
                    <th className="py-3 px-4 font-medium">Status & Error</th>
                    <th className="py-3 px-4 font-medium text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {jobs.map((j) => {
                    const active = ['QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING'].includes(j.status);
                    return (
                      <tr key={j.jobId} className="hover:bg-slate-800/30">
                        <td className="py-2.5 px-4 font-mono text-slate-300">{j.jobId}</td>
                        <td className="py-2.5 px-4 text-slate-200">
                          {j.userPushName || j.userPhone || j.userId}
                        </td>
                        <td className="py-2.5 px-4 text-slate-300">
                          {j.inputType} → {j.outputType}
                          {j.sourcePlatform ? ` (${j.sourcePlatform})` : ''}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-400">
                          {j.audioMode || 'none'}
                          {j.cropMode ? ` · ${j.cropMode}` : ''}
                          {j.qualityPreset ? ` · ${j.qualityPreset}` : ''}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                          {formatBytes(j.outputFileSize)} · {j.processingTimeMs != null ? `${j.processingTimeMs}ms` : '-'}
                        </td>
                        <td className="py-2.5 px-4">
                          <div
                            className={
                              j.status === 'SUCCESS'
                                ? 'text-emerald-400 font-medium'
                                : j.status === 'FAILED'
                                  ? 'text-rose-400 font-medium'
                                  : j.status === 'CANCELLED'
                                    ? 'text-slate-500'
                                    : 'text-cyan-400'
                            }
                          >
                            {j.status}
                          </div>
                          {j.errorMessage && (
                            <div className="text-[11px] text-rose-400/80 max-w-xs truncate">{j.errorMessage}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {active ? (
                            <button
                              type="button"
                              onClick={() => void handleCancelJob(j.jobId)}
                              className="px-2.5 py-1 rounded border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-[11px] whitespace-nowrap"
                            >
                              Batalkan
                            </button>
                          ) : (
                            <span className="text-slate-500 text-[11px]">{formatDateTime(j.createdAt)}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
