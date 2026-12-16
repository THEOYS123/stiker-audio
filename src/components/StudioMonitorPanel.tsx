import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Disc3, HardDrive, Layers, Play, Power, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import type { PlatformProviderId, StudioMonitorData } from '../shared/types';

interface StudioMonitorPanelProps {
  token: string;
  onRefreshOverview?: () => Promise<void>;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso: string | null | undefined): string {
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

export const StudioMonitorPanel: React.FC<StudioMonitorPanelProps> = ({ token, onRefreshOverview }) => {
  const [data, setData] = useState<StudioMonitorData | null>(null);
  const [loading, setLoading] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [testingEngine, setTestingEngine] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadMonitor = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getStudioMonitor(token);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data Sound Sticker Studio Monitor.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadMonitor();
    const timer = setInterval(() => {
      void loadMonitor();
    }, 15_000);
    return () => clearInterval(timer);
  }, [loadMonitor]);

  const handleToggleStudio = async () => {
    if (!data) return;
    setToggling(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.toggleStudio(token, !data.studioEnabled);
      setData((prev) => (prev ? { ...prev, studioEnabled: res.studioEnabled } : prev));
      setNotice(`Image + Sound Studio ${res.studioEnabled ? 'diaktifkan' : 'dinonaktifkan'}.`);
      if (onRefreshOverview) await onRefreshOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status Studio.');
    } finally {
      setToggling(false);
    }
  };

  const handleRunSelfTest = async () => {
    setTestingEngine(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.runSoundStickerSelfTest(token);
      setNotice(
        res.telemetry.lastTestOk
          ? `Audio & Native Engine Self-Test lulus: ${res.telemetry.lastTestDetails}`
          : `Self-Test mendeteksi kendala: ${res.telemetry.lastTestDetails || 'Cek dependensi media'}`
      );
      await loadMonitor();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menjalankan self-test engine.');
    } finally {
      setTestingEngine(false);
    }
  };

  const handleToggleProvider = async (providerId: PlatformProviderId, nextEnabled: boolean) => {
    setError(null);
    setNotice(null);
    try {
      const res = await api.toggleProvider(token, providerId, nextEnabled);
      setData((prev) =>
        prev
          ? {
              ...prev,
              providers: prev.providers.map((p) => (p.provider === providerId ? res.provider : p)),
            }
          : prev
      );
      setNotice(`Provider ${res.provider.displayName} ${nextEnabled ? 'diaktifkan' : 'dinonaktifkan'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui status provider.');
    }
  };

  if (!data && loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 rounded-xl bg-[#0D1322] border border-slate-800/80 animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-[#0D1322] border border-slate-800/80 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-8 text-center space-y-3">
        <div className="text-sm text-rose-300">{error || 'Data Studio Monitor belum tersedia.'}</div>
        <button
          type="button"
          onClick={() => void loadMonitor()}
          className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-white"
        >
          Coba Muat Ulang
        </button>
      </div>
    );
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

      {/* Top Studio Control Header */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-white tracking-wide uppercase">
              SOUND STICKER STUDIO MONITOR
            </h2>
            <span className="px-2 py-0.5 rounded border border-slate-700 bg-[#070B14] text-[11px] font-mono text-slate-300">
              v{data.appVersion}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Pemantauan real-time Image + Sound Studio, antrean FFmpeg/Opus, penyimpanan Volume, dan provider URL publik.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleToggleStudio()}
            disabled={toggling}
            className={`px-3.5 py-2 rounded-lg border text-xs font-semibold flex items-center gap-2 whitespace-nowrap ${
              data.studioEnabled
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-rose-500/10 border-rose-500/40 text-rose-300 hover:bg-rose-500/20'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            {data.studioEnabled ? 'Studio Aktif (Nonaktifkan)' : 'Studio Nonaktif (Aktifkan)'}
          </button>

          <button
            type="button"
            onClick={() => void handleRunSelfTest()}
            disabled={testingEngine}
            className="px-3.5 py-2 rounded-lg bg-[#070B14] border border-cyan-500/40 text-xs font-medium text-cyan-300 hover:bg-cyan-500/10 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            {testingEngine ? 'Menguji...' : 'Self-Test Engine'}
          </button>

          <button
            type="button"
            onClick={() => void loadMonitor()}
            disabled={loading}
            className="px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-200 hover:border-slate-500 flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Segarkan
          </button>
        </div>
      </section>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Image + Sound Jobs</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-white">
            {data.jobs.imagePlusSoundSuccess} / {data.jobs.imagePlusSoundTotal}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            Sukses / Total sesi gambar+audio
          </div>
        </div>

        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Native Field-134 Sukses</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-emerald-400">
            {data.jobs.nativeSoundStickerSuccess}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            Video+Sound: {data.jobs.videoPlusSoundTotal} · Gagal: {data.jobs.failedJobsTotal}
          </div>
        </div>

        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Sesi Studio & Batch Aktif</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-cyan-400">
            {data.sessions.activeStudioTotal} Studio · {data.sessions.activeBatchTotal} Batch
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            Awaiting Audio: {data.sessions.awaitingAudio} · Total: {data.sessions.activeTotal}
          </div>
        </div>

        <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
          <div className="text-xs text-slate-400">Rata-rata Waktu Proses</div>
          <div className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-white">
            {data.jobs.averageProcessingMs} ms
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            Workers: {data.queue.activeWorkers}/{data.queue.maxWorkers} · Antrean: {data.queue.queuedJobs}
          </div>
        </div>
      </div>

      {/* Audio Engine & Storage Health */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <Disc3 className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">Audio & Native Sticker Engine</h3>
            </div>
            <span
              className={`text-xs font-mono font-semibold ${
                data.audioEngine.healthy && data.audioEngine.nativeField134Ready
                  ? 'text-emerald-400'
                  : 'text-amber-400'
              }`}
            >
              {data.audioEngine.healthy && data.audioEngine.nativeField134Ready ? 'READY' : 'CHECK REQUIRED'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-[#070B14] border border-slate-800">
              <div className="text-slate-400">FFmpeg & FFprobe</div>
              <div className={`mt-1 font-mono ${data.audioEngine.ffmpegAvailable ? 'text-emerald-400' : 'text-rose-400'}`}>
                {data.audioEngine.ffmpegAvailable && data.audioEngine.ffprobeAvailable ? 'Siap' : 'Tidak Lengkap'}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#070B14] border border-slate-800">
              <div className="text-slate-400">Codec libopus / webp</div>
              <div className={`mt-1 font-mono ${data.audioEngine.libopus && data.audioEngine.libwebpAnim ? 'text-emerald-400' : 'text-rose-400'}`}>
                {data.audioEngine.libopus && data.audioEngine.libwebpAnim ? 'Opus + WebP' : 'Perlu Cek'}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#070B14] border border-slate-800">
              <div className="text-slate-400">Sharp & Field-134</div>
              <div className={`mt-1 font-mono ${data.audioEngine.sharpAvailable && data.audioEngine.nativeField134Ready ? 'text-emerald-400' : 'text-amber-400'}`}>
                {data.audioEngine.sharpAvailable && data.audioEngine.nativeField134Ready ? 'Terverifikasi' : 'Terbatas'}
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2 pt-1">
            <span>
              Self-Test Terakhir:{' '}
              <span className="font-mono text-slate-200">
                {data.audioEngine.lastTestOk === null
                  ? 'Belum dijalankan'
                  : data.audioEngine.lastTestOk
                    ? 'PASS'
                    : 'FAIL'}
              </span>
            </span>
            <span className="font-mono tabular-nums text-slate-500">
              {formatDateTime(data.audioEngine.lastTestAt)}
            </span>
          </div>
        </section>

        <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-white">Railway Volume & Favorites Storage</h3>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              Free: {data.storage.diskFreeMb != null ? `${data.storage.diskFreeMb} MB` : '-'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-[#070B14] border border-slate-800">
              <div className="text-slate-400">SQLite DB</div>
              <div className="mt-1 font-mono tabular-nums text-white">{formatBytes(data.storage.dbSizeBytes)}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#070B14] border border-slate-800">
              <div className="text-slate-400">Sound Favorites</div>
              <div className="mt-1 font-mono tabular-nums text-cyan-300">
                {data.storage.favoritesCount} ({formatBytes(data.storage.favoritesBytes)})
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#070B14] border border-slate-800">
              <div className="text-slate-400">Sticker Previews</div>
              <div className="mt-1 font-mono tabular-nums text-white">{formatBytes(data.storage.previewsBytes)}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#070B14] border border-slate-800">
              <div className="text-slate-400">Temp Files</div>
              <div className="mt-1 font-mono tabular-nums text-slate-300">{formatBytes(data.storage.tempBytes)}</div>
            </div>
          </div>

          <div className="text-[11px] font-mono text-slate-500 truncate">
            Path: {data.storage.dataDir}
          </div>
        </section>
      </div>

      {/* Platform URL Providers Control */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Sumber Link & Audio Ekstraktor ({data.providers.length})</h3>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {data.providers.filter((p) => p.enabled).length} aktif
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4">
          {data.providers.map((p) => (
            <div
              key={p.provider}
              className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800 flex items-start justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">{p.displayName}</div>
                <div className="text-[11px] font-mono text-slate-400 mt-0.5">{p.capability}</div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                  OK {p.successCount} · Err {p.errorCount}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleProvider(p.provider, !p.enabled)}
                className={`px-2.5 py-1 rounded border text-[11px] font-medium shrink-0 ${
                  p.enabled
                    ? 'border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10'
                    : 'border-slate-700 text-slate-400 hover:text-white'
                }`}
              >
                {p.enabled ? 'ON' : 'OFF'}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Recent Studio & Sound Sticker Jobs */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-white">Riwayat Job Studio & Sound Sticker Terbaru</h3>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            Update {formatDateTime(data.checkedAt)}
          </span>
        </div>

        {data.recentStudioJobs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            Belum ada job Sound Sticker atau Image + Sound Studio yang tercatat. Kirim media ke bot atau ketik *studio* di WhatsApp untuk memulai.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-3 px-4 font-medium">Job ID</th>
                  <th className="py-3 px-4 font-medium">Pengguna</th>
                  <th className="py-3 px-4 font-medium">Tipe Input & Mode Audio</th>
                  <th className="py-3 px-4 font-medium">Crop & Kualitas</th>
                  <th className="py-3 px-4 font-medium text-right">Ukuran / Durasi</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {data.recentStudioJobs.map((j) => (
                  <tr key={j.jobId} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-mono text-slate-300">{j.jobId}</td>
                    <td className="py-2.5 px-4 text-slate-200">{j.userPushName || j.userPhone || j.userId}</td>
                    <td className="py-2.5 px-4 text-slate-300">
                      <span className="font-mono">{j.inputType}</span> · {j.audioMode || 'none'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-400">
                      {j.cropMode || '-'} · {j.qualityPreset || '-'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                      {formatBytes(j.outputFileSize)} · {j.processingTimeMs != null ? `${j.processingTimeMs}ms` : '-'}
                    </td>
                    <td className="py-2.5 px-4">
                      <span
                        className={
                          j.status === 'SUCCESS'
                            ? 'text-emerald-400 font-medium'
                            : j.status === 'FAILED'
                              ? 'text-rose-400 font-medium'
                              : 'text-cyan-400'
                        }
                      >
                        {j.status}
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
