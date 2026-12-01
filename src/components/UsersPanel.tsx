import React, { useCallback, useEffect, useState } from 'react';
import { Download, Search, Trash2, UserCheck, X } from 'lucide-react';
import { api } from '../lib/api';
import type { StickerJobRecord, UserRecord } from '../shared/types';

interface UsersPanelProps {
  token: string;
}

const AuthenticatedStickerPreview: React.FC<{ token: string; filename: string; jobId: string }> = ({
  token,
  filename,
  jobId,
}) => {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    fetch(`/api/previews/${encodeURIComponent(filename)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, filename]);

  if (!src) {
    return (
      <div className="w-12 h-12 rounded bg-slate-900 border border-slate-800 flex items-center justify-center text-[10px] text-slate-500">
        WebP
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={`Preview stiker ${jobId}`}
      className="w-12 h-12 rounded bg-slate-900 border border-slate-800 object-contain"
    />
  );
};

export const UsersPanel: React.FC<UsersPanelProps> = ({ token }) => {
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'new' | 'opted_in' | 'blocked'>('all');
  const [sort, setSort] = useState<'last_seen' | 'first_seen' | 'total_usage' | 'successful_jobs'>('last_seen');
  const [stats, setStats] = useState<{
    totalUsers: number;
    activeToday: number;
    activeWeek: number;
    newToday: number;
    topMediaType: string;
    peakHour: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedUser, setSelectedUser] = useState<{ user: UserRecord; jobs: StickerJobRecord[] } | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listUsers(token, { search, filter, sort, order: 'desc', page, pageSize: 15 });
      setUsers(res.users);
      setTotal(res.total);
      setStats(res.stats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data pengguna.');
    } finally {
      setLoading(false);
    }
  }, [token, search, filter, sort, page]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleOpenDetail = async (userId: string) => {
    try {
      const detail = await api.getUserDetail(token, userId);
      setSelectedUser(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat detail pengguna.');
    }
  };

  const handleDeleteUser = async (userId: string) => {
    try {
      await api.deleteUser(token, userId);
      setSelectedUser(null);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus data pengguna.');
    }
  };

  const handleExportCsv = async () => {
    try {
      const csvText = await api.downloadUsersCsv(token);
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'sticker-sound-bot-users.csv';
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengekspor CSV.');
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / 15));

  return (
    <div className="space-y-6">
      {/* User Analytics Metrics */}
      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
            <div className="text-xs text-slate-400">Total Terdaftar</div>
            <div className="text-xl font-semibold text-white font-mono tabular-nums mt-1">{stats.totalUsers}</div>
          </div>
          <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
            <div className="text-xs text-slate-400">Aktif Hari Ini</div>
            <div className="text-xl font-semibold text-emerald-400 font-mono tabular-nums mt-1">{stats.activeToday}</div>
          </div>
          <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
            <div className="text-xs text-slate-400">Aktif Minggu Ini</div>
            <div className="text-xl font-semibold text-cyan-400 font-mono tabular-nums mt-1">{stats.activeWeek}</div>
          </div>
          <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
            <div className="text-xs text-slate-400">Media Terpopuler</div>
            <div className="text-sm font-medium text-white mt-2 truncate">{stats.topMediaType}</div>
          </div>
          <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
            <div className="text-xs text-slate-400">Jam Ramai</div>
            <div className="text-sm font-medium font-mono text-white mt-2 truncate">{stats.peakHour}</div>
          </div>
        </div>
      )}

      {/* Search, Filters & Export */}
      <div className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#070B14] border border-slate-800 rounded-lg">
            {(
              [
                ['all', 'Semua'],
                ['active', 'Aktif 7h'],
                ['new', 'Baru 24j'],
                ['opted_in', 'Opt-in Info'],
                ['blocked', 'Diblokir'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setFilter(key);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  filter === key ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                aria-label="Cari pengguna"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari nomor atau nama..."
                className="pl-9 pr-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 w-56"
              />
            </div>

            <select
              aria-label="Urutkan pengguna"
              value={sort}
              onChange={(e) => setSort(e.target.value as typeof sort)}
              className="px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="last_seen">Terakhir Aktif</option>
              <option value="first_seen">Tanggal Gabung</option>
              <option value="total_usage">Total Penggunaan</option>
              <option value="successful_jobs">Stiker Berhasil</option>
            </select>

            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3.5 py-2 rounded-lg border border-slate-700 hover:border-cyan-500/60 text-xs font-medium text-cyan-300 flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Ekspor CSV
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">{error}</div>
        )}

        {loading ? (
          <div className="py-10 text-center text-xs text-slate-400">Memuat database pengguna...</div>
        ) : users.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            Belum ada pengguna yang cocok. Pengguna tercatat otomatis saat menghubungi bot WhatsApp.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 text-slate-400">
                <tr>
                  <th className="py-3 px-3 font-medium">Nama</th>
                  <th className="py-3 px-3 font-medium">Nomor WhatsApp</th>
                  <th className="py-3 px-3 font-medium">Bergabung</th>
                  <th className="py-3 px-3 font-medium">Terakhir Aktif</th>
                  <th className="py-3 px-3 font-medium text-right">Penggunaan</th>
                  <th className="py-3 px-3 font-medium text-right">Stiker (Sukses/Gagal)</th>
                  <th className="py-3 px-3 font-medium">Status</th>
                  <th className="py-3 px-3 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-3 font-medium text-white">{u.pushName || 'Pengguna WhatsApp'}</td>
                    <td className="py-3 px-3 font-mono text-slate-300 tabular-nums">{u.phone}</td>
                    <td className="py-3 px-3 text-slate-400 tabular-nums">
                      {new Date(u.firstSeen).toLocaleDateString('id-ID')}
                    </td>
                    <td className="py-3 px-3 text-slate-400 tabular-nums">
                      {new Date(u.lastSeen).toLocaleString('id-ID')}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-200">{u.totalUsage}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      <span className="text-emerald-400">{u.successfulJobs}</span>
                      <span className="text-slate-600"> / </span>
                      <span className="text-rose-400">{u.failedJobs}</span>
                    </td>
                    <td className="py-3 px-3 text-slate-300">
                      {u.status} · {u.announcementOptIn ? 'Info ON' : 'Info OFF'}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleOpenDetail(u.id)}
                        className="text-cyan-400 hover:text-cyan-300 font-medium whitespace-nowrap"
                      >
                        Lihat Detail
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        <div className="flex items-center justify-between pt-3 border-t border-slate-800/80 text-xs text-slate-400">
          <span className="tabular-nums">
            Total {total} pengguna · Halaman {page} dari {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1.5 rounded-lg border border-slate-700 disabled:opacity-40 text-slate-200"
            >
              Sebelumnya
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1.5 rounded-lg border border-slate-700 disabled:opacity-40 text-slate-200"
            >
              Berikutnya
            </button>
          </div>
        </div>
      </div>

      {/* User Detail Modal */}
      {selectedUser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Detail pengguna ${selectedUser.user.phone}`}
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto bg-[#0D1322] border border-slate-700 rounded-xl p-6 space-y-6">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
              <div>
                <h3 className="text-lg font-semibold text-white flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-emerald-400" />
                  {selectedUser.user.pushName || 'Pengguna WhatsApp'}
                </h3>
                <div className="text-xs text-slate-400 font-mono mt-1">
                  ID: {selectedUser.user.id} · Nomor: {selectedUser.user.phone} · JID: {selectedUser.user.jid}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDeleteUser(selectedUser.user.id)}
                  className="px-3 py-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs font-medium flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Hapus Data
                </button>
                <button
                  type="button"
                  aria-label="Tutup detail pengguna"
                  onClick={() => setSelectedUser(null)}
                  className="p-2 rounded-lg border border-slate-700 text-slate-300 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800">
                <div className="text-slate-400">Sound Sticker</div>
                <div className="text-base font-mono font-semibold text-cyan-400 mt-0.5">
                  {selectedUser.user.soundStickerCount}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800">
                <div className="text-slate-400">Animated Sticker</div>
                <div className="text-base font-mono font-semibold text-emerald-400 mt-0.5">
                  {selectedUser.user.animatedStickerCount}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800">
                <div className="text-slate-400">Static Sticker</div>
                <div className="text-base font-mono font-semibold text-white mt-0.5">
                  {selectedUser.user.staticStickerCount}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800">
                <div className="text-slate-400">Sumber Media</div>
                <div className="text-xs font-mono text-slate-200 mt-1">
                  TT:{selectedUser.user.tiktokCount} · V:{selectedUser.user.videoCount} · I:{selectedUser.user.imageCount}
                </div>
              </div>
            </div>

            <div>
              <h4 className="text-sm font-semibold text-white mb-3">
                Riwayat Proses Stiker ({selectedUser.jobs.length})
              </h4>
              {selectedUser.jobs.length === 0 ? (
                <p className="text-xs text-slate-400">Pengguna ini belum memiliki riwayat pembuatan stiker.</p>
              ) : (
                <div className="space-y-2.5">
                  {selectedUser.jobs.map((job) => (
                    <div
                      key={job.jobId}
                      className="p-3 rounded-lg bg-[#070B14] border border-slate-800 flex items-center justify-between gap-4 text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {job.previewPath ? (
                          <AuthenticatedStickerPreview token={token} filename={job.previewPath} jobId={job.jobId} />
                        ) : (
                          <div className="w-12 h-12 rounded bg-slate-900 border border-slate-800 flex items-center justify-center text-[10px] text-slate-500">
                            N/A
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="font-mono text-slate-200">
                            {job.jobId} · {job.inputType} → {job.outputType}
                          </div>
                          <div className="text-slate-400 mt-0.5 truncate">
                            {new Date(job.createdAt).toLocaleString('id-ID')} · {job.dimensions || '512x512'} ·{' '}
                            {job.audioInfo || 'Tanpa audio'} · Mode: {job.soundMode}
                          </div>
                          {job.errorMessage && <div className="text-rose-400 mt-0.5">{job.errorMessage}</div>}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className={job.status === 'SUCCESS' ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
                          {job.status}
                        </div>
                        <div className="text-slate-500 font-mono tabular-nums mt-0.5">
                          {job.processingTimeMs ?? 0} ms
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
