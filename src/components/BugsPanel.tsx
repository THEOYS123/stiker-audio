import React, { useCallback, useEffect, useState } from 'react';
import { Bug, Check, FileText } from 'lucide-react';
import { api } from '../lib/api';
import type { BugReportRecord, BugStatus } from '../shared/types';

interface BugsPanelProps {
  token: string;
}

const BUG_STATUSES: Array<BugStatus | 'ALL'> = ['ALL', 'NEW', 'REVIEWING', 'IN_PROGRESS', 'RESOLVED', 'REJECTED'];

export const BugsPanel: React.FC<BugsPanelProps> = ({ token }) => {
  const [bugs, setBugs] = useState<BugReportRecord[]>([]);
  const [stats, setStats] = useState<Record<BugStatus | 'TOTAL', number> | null>(null);
  const [filterStatus, setFilterStatus] = useState<BugStatus | 'ALL'>('ALL');
  const [selectedBug, setSelectedBug] = useState<BugReportRecord | null>(null);
  const [editStatus, setEditStatus] = useState<BugStatus>('NEW');
  const [editNote, setEditNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadBugs = useCallback(async () => {
    try {
      const res = await api.listBugs(token, filterStatus);
      setBugs(res.bugs);
      setStats(res.stats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat laporan bug.');
    }
  }, [token, filterStatus]);

  useEffect(() => {
    void loadBugs();
  }, [loadBugs]);

  const handleSelectBug = (bug: BugReportRecord) => {
    setSelectedBug(bug);
    setEditStatus(bug.status);
    setEditNote(bug.adminNote || '');
  };

  const handleSaveBug = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBug) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.updateBug(token, selectedBug.bugId, {
        status: editStatus,
        adminNote: editNote,
      });
      setSelectedBug(res.bug);
      setNotice(`Laporan ${res.bug.bugId} berhasil diperbarui.`);
      await loadBugs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui laporan bug.');
    }
  };

  return (
    <div className="space-y-6">
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {(['TOTAL', 'NEW', 'REVIEWING', 'IN_PROGRESS', 'RESOLVED', 'REJECTED'] as const).map((k) => (
            <div key={k} className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-4">
              <div className="text-xs text-slate-400">{k}</div>
              <div className="text-xl font-mono font-semibold text-white tabular-nums mt-1">{stats[k]}</div>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 bg-[#0D1322] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Bug className="w-4 h-4 text-cyan-400" />
              Daftar Laporan Bug
            </h2>
            <div className="flex flex-wrap gap-1 p-1 bg-[#070B14] border border-slate-800 rounded-lg">
              {BUG_STATUSES.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setFilterStatus(st)}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                    filterStatus === st ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {bugs.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-400">
              Tidak ada laporan bug pada filter ini. Pengguna dapat melapor via perintah WhatsApp !bug.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/60">
              {bugs.map((b) => (
                <button
                  key={b.bugId}
                  type="button"
                  onClick={() => handleSelectBug(b)}
                  className={`w-full text-left py-3 px-3 rounded-lg transition-colors hover:bg-slate-800/40 ${
                    selectedBug?.bugId === b.bugId ? 'bg-slate-800/60' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-semibold text-cyan-300">{b.bugId}</span>
                    <span className="text-slate-400 tabular-nums">
                      {b.status} · {new Date(b.createdAt).toLocaleDateString('id-ID')}
                    </span>
                  </div>
                  <div className="text-sm text-white mt-1 line-clamp-2">{b.description}</div>
                  <div className="text-xs text-slate-400 mt-1">
                    {b.reporterName || 'Pengguna'} ({b.reporterPhone}) · {b.category}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Inspector & Update Panel */}
        <section className="lg:col-span-5 bg-[#0D1322] border border-slate-800/80 rounded-xl p-5">
          {!selectedBug ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Pilih salah satu laporan bug di sebelah kiri untuk melihat detail, log diagnostik, dan memperbarui statusnya.
            </div>
          ) : (
            <form onSubmit={handleSaveBug} className="space-y-4">
              <div className="pb-3 border-b border-slate-800/80">
                <div className="text-xs font-mono text-cyan-400">{selectedBug.bugId}</div>
                <h3 className="text-base font-semibold text-white mt-0.5">{selectedBug.category}</h3>
                <div className="text-xs text-slate-400 mt-1">
                  Pelapor: {selectedBug.reporterName || '-'} · {selectedBug.reporterPhone}
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-400 mb-1">Deskripsi Masalah</div>
                <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200 whitespace-pre-wrap">
                  {selectedBug.description}
                </div>
              </div>

              {selectedBug.diagnosticSummary && (
                <div>
                  <div className="text-xs font-medium text-slate-400 mb-1 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-cyan-400" />
                    Diagnostik Aman (Tanpa Kredensial)
                  </div>
                  <pre className="p-3 rounded-lg bg-[#070B14] border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto">
                    {selectedBug.diagnosticSummary}
                  </pre>
                </div>
              )}

              <div>
                <label htmlFor="bug-status-select" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Status Laporan
                </label>
                <select
                  id="bug-status-select"
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as BugStatus)}
                  className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  {(['NEW', 'REVIEWING', 'IN_PROGRESS', 'RESOLVED', 'REJECTED'] as BugStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="bug-admin-note" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Catatan Administrator
                </label>
                <textarea
                  id="bug-admin-note"
                  rows={3}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="Catatan tindak lanjut atau solusi..."
                  className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <button
                type="submit"
                className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center justify-center gap-2"
              >
                <Check className="w-4 h-4" />
                Simpan Pembaruan Laporan
              </button>
            </form>
          )}
        </section>
      </div>
    </div>
  );
};
