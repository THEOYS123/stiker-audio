import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  AdminAccessDiagnostics,
  HealthStatusLevel,
  SystemHealthSnapshot,
  SystemUpdateState,
  UpdateHistoryRecord,
} from '../shared/types';

interface UpdateCenterPanelProps {
  token: string;
  onRefreshOverview: () => Promise<void>;
}

function statusColor(level: HealthStatusLevel): string {
  if (level === 'HEALTHY') return 'text-emerald-400';
  if (level === 'DEGRADED') return 'text-amber-400';
  return 'text-rose-400';
}

function formatTs(iso: string | null | undefined): string {
  if (!iso) return 'Belum ada';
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

export const UpdateCenterPanel: React.FC<UpdateCenterPanelProps> = ({ token, onRefreshOverview }) => {
  const [state, setState] = useState<SystemUpdateState | null>(null);
  const [history, setHistory] = useState<UpdateHistoryRecord[]>([]);
  const [qualityGate, setQualityGate] = useState<Awaited<ReturnType<typeof api.getUpdates>>['qualityGate'] | null>(null);
  const [health, setHealth] = useState<SystemHealthSnapshot | null>(null);
  const [diagnostics, setDiagnostics] = useState<AdminAccessDiagnostics | null>(null);
  const [busy, setBusy] = useState<'check' | 'rollback' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [updRes, healthRes, diagRes] = await Promise.all([
        api.getUpdates(token),
        api.getSystemHealth(token),
        api.getAdminDiagnostics(token),
      ]);
      setState(updRes.state);
      setHistory(updRes.history);
      setQualityGate(updRes.qualityGate);
      setHealth(healthRes.health);
      setDiagnostics(diagRes.diagnostics);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat Update Center & System Health.');
    }
  }, [token]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCheckUpdates = async () => {
    setBusy('check');
    setError(null);
    setNotice(null);
    try {
      const res = await api.checkUpdates(token);
      setNotice(
        `Pengecekan selesai (${res.state.updateStatus}): ${res.policy.reason}`
      );
      await loadAll();
      await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memeriksa update Baileys.');
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async () => {
    setBusy('rollback');
    setError(null);
    setNotice(null);
    try {
      const res = await api.rollbackUpdates(token, 'Manual safe rollback triggered from Update Center');
      if (!res.ok) {
        setError(res.message);
      } else {
        setNotice(res.message);
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menjalankan safe rollback.');
    } finally {
      setBusy(null);
    }
  };

  if (!state || !health) {
    return <div className="p-8 text-center text-xs text-slate-400">Memuat Update Center & Health Monitor...</div>;
  }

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

      {/* A. Update Center */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-base font-semibold text-white">Baileys Update Center & WA Web Compatibility</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Pemeriksaan rilis Baileys, validasi kompatibilitas WhatsApp Web, dan rollback aman non-destruktif.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCheckUpdates}
              disabled={busy !== null}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'check' ? 'animate-spin' : ''}`} />
              {busy === 'check' ? 'Memeriksa...' : 'Cek Update Sekarang'}
            </button>
            <button
              type="button"
              onClick={handleRollback}
              disabled={busy !== null}
              className="px-3.5 py-2 rounded-lg border border-amber-500/50 text-amber-300 hover:bg-amber-500/10 disabled:opacity-50 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {busy === 'rollback' ? 'Memulihkan...' : 'Rollback Aman'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 text-xs">
          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800">
            <div className="text-slate-400">Versi Aplikasi & Baileys</div>
            <div className="mt-1.5 text-lg font-mono font-semibold text-white tabular-nums">
              v{state.currentAppVersion} · {state.currentBaileysVersion}
            </div>
            <div className="mt-1 text-[11px] text-slate-400 font-mono">
              Lockfile: {state.lockfileBaileysVersion || 'n/a'}
            </div>
          </div>

          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800">
            <div className="text-slate-400">Rilis Baileys Terbaru</div>
            <div className="mt-1.5 text-lg font-mono font-semibold text-cyan-300 tabular-nums">
              {state.latestBaileysVersion || 'Belum dicek'}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              Status: {state.updateStatus} ({state.updateTier})
            </div>
          </div>

          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800">
            <div className="text-slate-400">WA Web Compatibility</div>
            <div className="mt-1.5 text-base font-mono font-semibold text-emerald-400 tabular-nums">
              {state.waWebVersion || 'Auto'}
            </div>
            <div className="mt-1 text-[11px] text-slate-400 truncate">
              {state.compatibilityStatus} · {state.waWebSource || '-'}
            </div>
          </div>

          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800">
            <div className="text-slate-400">Quality Gate</div>
            <div className={`mt-1.5 text-base font-semibold flex items-center gap-1.5 ${qualityGate?.passed ? 'text-emerald-400' : 'text-rose-400'}`}>
              <CheckCircle2 className="w-4 h-4" />
              {qualityGate?.passed ? 'LULUS' : 'PERLU PERHATIAN'}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              Cek terakhir: {formatTs(state.lastUpdateCheck)}
            </div>
          </div>
        </div>

        <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800/80 text-xs text-slate-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <span className="text-slate-400">Kebijakan Aktif:</span>{' '}
            <span className="font-mono text-cyan-300">{state.policySummary}</span>
            {state.compatibilityNote && (
              <div className="text-[11px] text-slate-400 mt-1">{state.compatibilityNote}</div>
            )}
          </div>
          {qualityGate && (
            <div className="text-[11px] font-mono text-slate-400 shrink-0">
              Node {qualityGate.nodeVersion} · F134 {qualityGate.nativeSoundStickerOk ? 'OK' : 'NO'} · Media {qualityGate.mediaEngineReady ? 'OK' : 'NO'} · DB {qualityGate.databaseIntegrityOk ? 'OK' : 'ERR'}
            </div>
          )}
        </div>
      </section>

      {/* B. System Health */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 space-y-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
          <div>
            <h2 className="text-base font-semibold text-white">Smart System Health Monitoring</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Kondisi WhatsApp socket, antrean worker FFmpeg, media engine, dan integritas SQLite secara real-time.
            </p>
          </div>
          <span className={`text-xs font-mono font-semibold ${statusColor(health.overall)}`}>
            OVERALL: {health.overall}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 text-xs">
          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between font-medium text-white">
              <span className="flex items-center gap-1.5"><Smartphone className="w-3.5 h-3.5 text-emerald-400" /> WhatsApp</span>
              <span className={`font-mono ${statusColor(health.whatsapp.status)}`}>{health.whatsapp.status}</span>
            </div>
            <div className="text-slate-400">State: <span className="text-slate-200 font-mono">{health.whatsapp.connectionState}</span></div>
            <div className="text-slate-400">Reconnect: <span className="text-slate-200 font-mono tabular-nums">{health.whatsapp.reconnectAttempts}</span></div>
            <div className="text-slate-400">Pesan terakhir: <span className="text-slate-300">{formatTs(health.whatsapp.lastIncomingMessageAt)}</span></div>
          </div>

          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between font-medium text-white">
              <span className="flex items-center gap-1.5"><Activity className="w-3.5 h-3.5 text-cyan-400" /> Workers & Queue</span>
              <span className={`font-mono ${statusColor(health.processing.status)}`}>{health.processing.status}</span>
            </div>
            <div className="text-slate-400">Workers: <span className="text-slate-200 font-mono tabular-nums">{health.processing.activeWorkers}/{health.processing.maxWorkers}</span></div>
            <div className="text-slate-400">Antrean: <span className="text-slate-200 font-mono tabular-nums">{health.processing.queuedJobs}/{health.processing.maxQueueSize}</span></div>
            <div className="text-slate-400">Rata-rata: <span className="text-slate-300 font-mono tabular-nums">{health.processing.averageDurationMs} ms · Stuck: {health.processing.stuckJobsCount}</span></div>
          </div>

          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between font-medium text-white">
              <span className="flex items-center gap-1.5"><Cpu className="w-3.5 h-3.5 text-cyan-400" /> Media Engine</span>
              <span className={`font-mono ${statusColor(health.mediaEngine.status)}`}>{health.mediaEngine.status}</span>
            </div>
            <div className="text-slate-400">FFmpeg/Probe: <span className="text-slate-200 font-mono">{health.mediaEngine.ffmpegAvailable ? 'OK' : 'NO'} / {health.mediaEngine.ffprobeAvailable ? 'OK' : 'NO'}</span></div>
            <div className="text-slate-400">Opus/Sharp: <span className="text-slate-200 font-mono">{health.mediaEngine.libopus ? 'OK' : 'NO'} / {health.mediaEngine.sharpAvailable ? 'OK' : 'NO'}</span></div>
            <div className="text-slate-400">Temp: <span className="text-slate-300 font-mono tabular-nums">{health.mediaEngine.tempFileCount} files{health.mediaEngine.diskFreeMb != null ? ` · ${health.mediaEngine.diskFreeMb} MB free` : ''}</span></div>
          </div>

          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between font-medium text-white">
              <span className="flex items-center gap-1.5"><Database className="w-3.5 h-3.5 text-emerald-400" /> Database SQLite</span>
              <span className={`font-mono ${statusColor(health.database.status)}`}>{health.database.status}</span>
            </div>
            <div className="text-slate-400">Integritas: <span className="text-slate-200 font-mono">{health.database.integrityOk ? 'OK' : 'FAIL'} · {health.database.writable ? 'Writable' : 'Read-only'}</span></div>
            <div className="text-slate-400">Ukuran DB: <span className="text-slate-200 font-mono tabular-nums">{(health.database.dbSizeBytes / 1024).toFixed(1)} KB · Err: {health.database.queryErrorCount}</span></div>
            <div className="text-slate-400">Backup akhir: <span className="text-slate-300">{formatTs(health.database.lastBackupAt)}</span></div>
          </div>
        </div>

        {health.alerts.length > 0 && (
          <div className="pt-2 space-y-2">
            <div className="text-xs font-medium text-amber-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5" /> Alert Kesehatan Sistem Terbaru
            </div>
            <div className="space-y-1.5">
              {health.alerts.slice(0, 5).map((al) => (
                <div
                  key={al.id}
                  className="px-3 py-2 rounded-lg bg-[#070B14] border border-slate-800 text-xs flex items-center justify-between gap-3"
                >
                  <span className="text-slate-200">
                    <span className={`font-mono mr-2 ${al.severity === 'CRITICAL' ? 'text-rose-400' : 'text-amber-400'}`}>
                      [{al.severity}]
                    </span>
                    {al.message}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">{formatTs(al.createdAt)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* C. Admin Access Diagnostics (Non-sensitive) */}
      {diagnostics && (
        <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" /> Admin Access Diagnostics (PN & LID)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Owner: {diagnostics.ownerPhone || 'Belum diset'} · Aktif: {diagnostics.activeAdmins}/{diagnostics.totalAdmins} · LID Mapped: {diagnostics.lidMappedAdmins} · Cache PN↔LID: {diagnostics.knownPnLidMappingsCount}
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Peran</th>
                  <th className="py-2.5 px-4 font-medium">Nomor</th>
                  <th className="py-2.5 px-4 font-medium">PN JID</th>
                  <th className="py-2.5 px-4 font-medium">LID JID</th>
                  <th className="py-2.5 px-4 font-medium text-right">Izin</th>
                  <th className="py-2.5 px-4 font-medium">Terakhir Resolved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {diagnostics.permissionsSummary.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-semibold">
                      <span className={item.role === 'OWNER' ? 'text-emerald-400' : 'text-cyan-400'}>{item.role}</span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-white tabular-nums">{item.phone}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-300">{item.hasPnJid ? 'Terhubung' : '-'}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-300">{item.hasLidJid ? 'Tersinkron' : 'Belum dilihat'}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">{item.permissionCount}</td>
                    <td className="py-2.5 px-4 text-slate-400">{formatTs(item.lastResolvedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {diagnostics.lastAuthFailure && (
            <div className="px-6 py-3 bg-[#070B14]/60 border-t border-slate-800/80 text-[11px] text-slate-400 font-mono">
              Penolakan akses terakhir: {diagnostics.lastAuthFailure.action} ({diagnostics.lastAuthFailure.actorJid}) ·{' '}
              {formatTs(diagnostics.lastAuthFailure.createdAt)}
            </div>
          )}
        </section>
      )}

      {/* D. Update History */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">Riwayat Pengecekan & Update Baileys</h2>
          <span className="text-xs text-slate-400 tabular-nums">{history.length} entri</span>
        </div>
        {history.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            Belum ada riwayat pemeriksaan update. Klik &ldquo;Cek Update Sekarang&rdquo; di atas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Waktu</th>
                  <th className="py-2.5 px-4 font-medium">Baileys</th>
                  <th className="py-2.5 px-4 font-medium">Tipe</th>
                  <th className="py-2.5 px-4 font-medium">Tes</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Hasil</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {history.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-mono text-slate-400 tabular-nums">{formatTs(h.createdAt)}</td>
                    <td className="py-2.5 px-4 font-mono text-white">
                      {h.previousBaileysVersion} → {h.targetBaileysVersion}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-cyan-300">{h.updateType}</td>
                    <td className="py-2.5 px-4 font-mono text-emerald-400">{h.testStatus}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-300">{h.deploymentStatus}</td>
                    <td className="py-2.5 px-4 text-slate-300 max-w-md truncate">{h.finalResult}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
