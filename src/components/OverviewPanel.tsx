import React, { useState } from 'react';
import {
  Activity,
  Cpu,
  FlaskConical,
  HardDrive,
  Link2,
  Phone,
  QrCode,
  RefreshCw,
  Server,
  ShieldAlert,
  Smartphone,
  Unplug,
  Volume2,
} from 'lucide-react';
import { api } from '../lib/api';
import type { DashboardOverview, StickerJobRecord } from '../shared/types';

interface OverviewPanelProps {
  token: string;
  overview: DashboardOverview;
  recentJobs: StickerJobRecord[];
  onRefresh: () => Promise<void>;
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}j ${m}m ${s}d`;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimeStamp(iso: string | null): string {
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

export const OverviewPanel: React.FC<OverviewPanelProps> = ({ token, overview, recentJobs, onRefresh }) => {
  const [phoneInput, setPhoneInput] = useState(overview.whatsapp.pairingPhone || '');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const wa = overview.whatsapp;
  const telemetry = overview.nativeSoundStickerTelemetry;
  const connColors: Record<string, string> = {
    connected: 'text-emerald-400',
    connecting: 'text-cyan-400',
    reconnecting: 'text-amber-400',
    disconnected: 'text-rose-400',
  };

  const handleRequestPairing = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!phoneInput.trim()) {
      setFeedback({ type: 'err', text: 'Masukkan nomor WhatsApp dengan kode negara (contoh: 6281234567890).' });
      return;
    }
    setBusyAction('pair');
    try {
      const res = await api.requestPairingCode(token, phoneInput.trim());
      setFeedback({
        type: 'ok',
        text: res.pairingCode
          ? `Pairing code berhasil dibuat: ${res.pairingCode}`
          : 'Permintaan pairing dikirim. Cek kode atau QR di panel.',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Gagal membuat pairing code.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleQrFallback = async () => {
    setFeedback(null);
    setBusyAction('qr');
    try {
      await api.switchQrFallback(token);
      setFeedback({ type: 'ok', text: 'Mode QR Code cadangan diaktifkan. Tunggu beberapa detik hingga QR muncul.' });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Gagal mengaktifkan QR fallback.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReconnect = async () => {
    setBusyAction('reconnect');
    setFeedback(null);
    try {
      await api.reconnectWhatsApp(token);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Gagal menghubungkan ulang.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async (clearAuth: boolean) => {
    setBusyAction(clearAuth ? 'logout' : 'disconnect');
    setFeedback(null);
    try {
      await api.disconnectWhatsApp(token, clearAuth);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Gagal memutus koneksi.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunSelfTest = async () => {
    setBusyAction('selftest');
    setFeedback(null);
    try {
      const res = await api.runSoundStickerSelfTest(token);
      await onRefresh();
      setFeedback({
        type: res.telemetry.lastTestOk ? 'ok' : 'err',
        text: res.telemetry.lastTestOk
          ? `Self-test Native Sound Sticker lulus: ${res.telemetry.lastTestDetails}`
          : `Self-test gagal: ${res.telemetry.lastTestDetails}`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Gagal menjalankan self-test.' });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top KPI Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>Status WhatsApp</span>
            <Smartphone className="w-4 h-4 text-emerald-400" />
          </div>
          <div className={`text-xl font-semibold capitalize ${connColors[wa.connectionState] || 'text-slate-200'}`}>
            {wa.connectionState}
          </div>
          <div className="mt-1.5 text-xs text-slate-400 tabular-nums">
            {wa.connectedPhone ? `+${wa.connectedPhone}` : 'Belum tertaut'} · {wa.pairingMethod.replace('_', ' ')}
          </div>
        </div>

        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>Stiker Berhasil</span>
            <Activity className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="text-2xl font-semibold text-white tabular-nums font-mono">
            {overview.processing.totalSuccess}
          </div>
          <div className="mt-1.5 text-xs text-slate-400 tabular-nums">
            Gagal: {overview.processing.totalFailed} · Sesi aktif: {overview.sessionsSummary.totalActive} · Antrean:{' '}
            {overview.processing.queued}
          </div>
        </div>

        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>Pengguna & Provider</span>
            <Server className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-semibold text-white tabular-nums font-mono">
            {overview.administration.userCount}
          </div>
          <div className="mt-1.5 text-xs text-slate-400 tabular-nums">
            Aktif 7h: {overview.administration.activeUsers7d} · Admin: {overview.administration.adminCount} · Provider:{' '}
            {overview.providersSummary.enabled}/{overview.providersSummary.total}
          </div>
        </div>

        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>Laporan & Pengumuman</span>
            <ShieldAlert className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="text-2xl font-semibold text-white tabular-nums font-mono">
            {overview.administration.openBugCount}
          </div>
          <div className="mt-1.5 text-xs text-slate-400 tabular-nums">
            Bug terbuka dari {overview.administration.bugReportCount} · Broadcast:{' '}
            {overview.administration.broadcastCount}
          </div>
        </div>
      </div>

      {/* Pairing Control & System Status Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Pairing Code Priority Panel */}
        <section className="lg:col-span-7 bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-3 pb-4 border-b border-slate-800/80">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-white">Koneksi & Pairing Code WhatsApp</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Prioritas Pairing Code nomor telepon. QR Code tersedia sebagai cadangan.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleReconnect}
                  disabled={busyAction !== null}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-600 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'reconnect' ? 'animate-spin' : ''}`} />
                  Reconnect
                </button>
                {wa.connectionState === 'connected' && (
                  <button
                    type="button"
                    onClick={() => handleDisconnect(true)}
                    disabled={busyAction !== null}
                    className="px-3 py-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Unplug className="w-3.5 h-3.5" />
                    Putus & Reset Auth
                  </button>
                )}
              </div>
            </div>

            {feedback && (
              <div
                className={`mt-4 p-3 rounded-lg text-xs border ${
                  feedback.type === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <form onSubmit={handleRequestPairing} className="mt-5 flex flex-col sm:flex-row gap-3">
              <div className="flex-1">
                <label htmlFor="wa-phone-input" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Nomor WhatsApp Bot (Format Internasional)
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="wa-phone-input"
                    type="text"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="6281234567890"
                    className="w-full pl-9 pr-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
              <div className="flex items-end gap-2">
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Link2 className="w-4 h-4" />
                  {busyAction === 'pair' ? 'Meminta Kode...' : 'Generate Pairing Code'}
                </button>
                <button
                  type="button"
                  onClick={handleQrFallback}
                  disabled={busyAction !== null}
                  className="px-3.5 py-2.5 rounded-lg bg-[#070B14] border border-slate-700 hover:border-cyan-500/60 text-xs font-medium text-cyan-300 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <QrCode className="w-4 h-4" />
                  QR Fallback
                </button>
              </div>
            </form>

            {/* Pairing Code or QR Display */}
            <div className="mt-5 p-4 rounded-lg bg-[#070B14] border border-slate-800/80">
              {wa.connectionState === 'connected' ? (
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-emerald-400">Perangkat WhatsApp Tertaut & Aktif</div>
                    <div className="text-xs text-slate-400 mt-1 font-mono">
                      Nomor: +{wa.connectedPhone || '-'} · Auth tersimpan di volume persisten
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDisconnect(false)}
                    className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:text-white whitespace-nowrap"
                  >
                    Pause Socket
                  </button>
                </div>
              ) : wa.pairingCode ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="text-xs text-cyan-400 font-medium">Pairing Code Aktif</div>
                    <div className="mt-1 text-2xl font-mono font-bold tracking-[0.22em] text-white tabular-nums">
                      {wa.pairingCode}
                    </div>
                    <p className="text-xs text-slate-400 mt-2">
                      Buka WhatsApp → Perangkat Tertaut → Tautkan Perangkat → Tautkan dengan nomor telepon.
                    </p>
                  </div>
                </div>
              ) : wa.qrDataUrl ? (
                <div className="flex flex-col sm:flex-row items-center gap-5">
                  <img
                    src={wa.qrDataUrl}
                    alt="QR Code Cadangan WhatsApp"
                    className="w-40 h-40 rounded-lg bg-white p-2 shrink-0"
                  />
                  <div>
                    <div className="text-sm font-medium text-cyan-300">QR Code Cadangan</div>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                      Pindai QR ini melalui menu Perangkat Tertaut di WhatsApp apabila Pairing Code tidak tersedia.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-400 leading-relaxed">
                  {wa.connectionState === 'connecting' || wa.connectionState === 'reconnecting'
                    ? `Menghubungkan ke server WhatsApp (percobaan #${wa.reconnectAttempts + 1})...`
                    : 'Masukkan nomor WhatsApp lalu klik "Generate Pairing Code" untuk memulai penautan perangkat.'}
                  {wa.lastDisconnectReason && (
                    <div className="mt-1.5 text-rose-400/90 font-mono">Alasan terakhir: {wa.lastDisconnectReason}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Bot, Media Engine & Sound Sticker Compatibility + Telemetry */}
        <section className="lg:col-span-5 bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 space-y-4">
          <div className="pb-3 border-b border-slate-800/80 flex items-center justify-between">
            <h2 className="text-base font-semibold text-white">Sistem & Native Sound Sticker</h2>
            <span className="text-xs font-mono text-slate-400">v{overview.appVersion}</span>
          </div>

          <dl className="space-y-2 text-xs">
            <div className="flex justify-between gap-4">
              <dt className="text-slate-400 shrink-0 whitespace-nowrap">Nama Bot</dt>
              <dd className="text-slate-100 font-medium text-right truncate">
                {overview.botConfig.botName} · Konfirmasi: {overview.botConfig.mediaConfirmationEnabled ? 'ON' : 'OFF'}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-400 shrink-0 whitespace-nowrap">Uptime Proses</dt>
              <dd className="text-slate-100 font-mono tabular-nums">{formatDuration(overview.uptimeSeconds)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-400 shrink-0 whitespace-nowrap flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-cyan-400" /> Media Engine
              </dt>
              <dd className={`text-right ${overview.system.mediaEngine === 'ready' ? 'text-emerald-400' : 'text-amber-400'}`}>
                {overview.mediaCapabilities.ffmpegAvailable
                  ? `FFmpeg ${(overview.mediaCapabilities.ffmpegVersion || '').split('-')[0]} · Opus: ${overview.mediaCapabilities.libopus ? 'Ya' : 'Tidak'} · WebP: ${overview.mediaCapabilities.libwebpAnim ? 'Ya' : 'Tidak'}`
                  : 'FFmpeg tidak ditemukan'}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-400 shrink-0 whitespace-nowrap flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-emerald-400" /> Penyimpanan Volume
              </dt>
              <dd className="text-slate-200 font-mono tabular-nums text-right truncate">
                {overview.system.storage.dataDir} ({formatBytes(overview.system.storage.dbSizeBytes)})
              </dd>
            </div>
          </dl>

          <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-cyan-300 flex items-center gap-1.5">
                <Volume2 className="w-3.5 h-3.5" /> Sound Sticker Engine
              </span>
              <button
                type="button"
                onClick={handleRunSelfTest}
                disabled={busyAction !== null}
                className="px-2.5 py-1 rounded border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/10 text-[11px] flex items-center gap-1 whitespace-nowrap"
              >
                <FlaskConical className="w-3 h-3" />
                {busyAction === 'selftest' ? 'Menguji...' : 'Run Self-Test'}
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
              <div className="px-2 py-1 rounded bg-[#070B14] border border-slate-800 flex items-center justify-between">
                <span className="text-slate-400">F134</span>
                <span className={overview.soundStickerCompatibility.nativeProtoField134 ? 'text-emerald-400' : 'text-rose-400'}>
                  {overview.soundStickerCompatibility.nativeProtoField134 ? 'OK' : 'NO'}
                </span>
              </div>
              <div className="px-2 py-1 rounded bg-[#070B14] border border-slate-800 flex items-center justify-between">
                <span className="text-slate-400">F26</span>
                <span className={overview.soundStickerCompatibility.stickerAudioField26 ? 'text-emerald-400' : 'text-rose-400'}>
                  {overview.soundStickerCompatibility.stickerAudioField26 ? 'OK' : 'NO'}
                </span>
              </div>
              <div className="px-2 py-1 rounded bg-[#070B14] border border-slate-800 flex items-center justify-between">
                <span className="text-slate-400">RT</span>
                <span className={overview.soundStickerCompatibility.roundTripVerified ? 'text-emerald-400' : 'text-rose-400'}>
                  {overview.soundStickerCompatibility.roundTripVerified ? 'OK' : 'NO'}
                </span>
              </div>
            </div>

            <dl className="space-y-1.5 text-[11px] pt-1">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Mode aktif</dt>
                <dd className="font-mono text-emerald-400">{overview.soundStickerCompatibility.activeMode}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Sukses kirim terakhir</dt>
                <dd className="font-mono text-slate-200 truncate">
                  {telemetry.lastSuccessAt
                    ? `${formatTimeStamp(telemetry.lastSuccessAt)} (${telemetry.lastSuccessJobId})`
                    : 'Belum ada'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Gagal kirim terakhir</dt>
                <dd className="font-mono text-rose-300/90 truncate">
                  {telemetry.lastFailureAt
                    ? `${formatTimeStamp(telemetry.lastFailureAt)} · ${telemetry.lastFailureReason || ''}`
                    : 'Belum ada'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Hasil self-test terakhir</dt>
                <dd className={`font-mono truncate ${telemetry.lastTestOk ? 'text-emerald-400' : 'text-slate-400'}`}>
                  {telemetry.lastTestAt
                    ? `${telemetry.lastTestOk ? 'PASS' : 'FAIL'} · ${formatTimeStamp(telemetry.lastTestAt)}`
                    : 'Belum dijalankan'}
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </div>

      {/* Recent Processing Activity */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">Aktivitas Pemrosesan Stiker Terbaru</h2>
          <span className="text-xs text-slate-400 tabular-nums">{recentJobs.length} entri terakhir</span>
        </div>
        {recentJobs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            Belum ada aktivitas stiker. Kirim gambar, video, atau link TikTok ke bot WhatsApp untuk melihat riwayat proses nyata di sini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-3 px-4 font-medium">Job ID</th>
                  <th className="py-3 px-4 font-medium">Pengguna</th>
                  <th className="py-3 px-4 font-medium">Input → Output</th>
                  <th className="py-3 px-4 font-medium">Suara</th>
                  <th className="py-3 px-4 font-medium text-right">Ukuran</th>
                  <th className="py-3 px-4 font-medium text-right">Durasi Proses</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {recentJobs.map((job) => (
                  <tr key={job.jobId} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-mono text-slate-300">{job.jobId}</td>
                    <td className="py-2.5 px-4 text-slate-200">
                      {job.userPushName || job.userPhone || job.userId}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">
                      {job.inputType} → {job.outputType}
                    </td>
                    <td className="py-2.5 px-4 text-slate-400">{job.audioInfo || (job.soundEnabled ? 'Ya' : '-')}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                      {formatBytes(job.outputFileSize)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-400">
                      {job.processingTimeMs != null ? `${job.processingTimeMs} ms` : '-'}
                    </td>
                    <td className="py-2.5 px-4">
                      <span
                        className={
                          job.status === 'SUCCESS'
                            ? 'text-emerald-400 font-medium'
                            : job.status === 'FAILED'
                              ? 'text-rose-400 font-medium'
                              : 'text-cyan-400'
                        }
                      >
                        {job.status}
                      </span>
                    </td>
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
