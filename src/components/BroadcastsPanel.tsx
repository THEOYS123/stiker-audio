import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Megaphone, Send, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import type { BroadcastRecipientRecord, BroadcastRecord } from '../shared/types';

interface BroadcastsPanelProps {
  token: string;
}

export const BroadcastsPanel: React.FC<BroadcastsPanelProps> = ({ token }) => {
  const [broadcasts, setBroadcasts] = useState<BroadcastRecord[]>([]);
  const [eligibleCount, setEligibleCount] = useState(0);
  const [message, setMessage] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [selectedRecipients, setSelectedRecipients] = useState<{
    id: string;
    rows: BroadcastRecipientRecord[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadBroadcasts = useCallback(async () => {
    try {
      const res = await api.listBroadcasts(token);
      setBroadcasts(res.broadcasts);
      setEligibleCount(res.eligibleRecipients);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat pengumuman.');
    }
  }, [token]);

  useEffect(() => {
    void loadBroadcasts();
  }, [loadBroadcasts]);

  const handleCreateDraft = async (confirmImmediately: boolean) => {
    setError(null);
    setNotice(null);
    if (message.trim().length < 3) {
      setError('Tulis isi pengumuman minimal 3 karakter.');
      return;
    }
    try {
      const res = await api.createBroadcast(token, message.trim(), confirmImmediately);
      setMessage('');
      setPreviewOpen(false);
      setNotice(
        confirmImmediately
          ? `Pengumuman ${res.broadcast.broadcastId} dijadwalkan untuk ${res.targetCount} penerima opt-in.`
          : `Draf pengumuman ${res.broadcast.broadcastId} dibuat (${res.targetCount} penerima). Klik Konfirmasi Kirim untuk memulai.`
      );
      await loadBroadcasts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat pengumuman.');
    }
  };

  const handleConfirm = async (id: string) => {
    setError(null);
    try {
      await api.confirmBroadcast(token, id);
      setNotice(`Broadcast ${id} masuk ke antrean pengiriman bertahap.`);
      await loadBroadcasts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengonfirmasi broadcast.');
    }
  };

  const handleCancel = async (id: string) => {
    setError(null);
    try {
      await api.cancelBroadcast(token, id);
      setNotice(`Broadcast ${id} dibatalkan.`);
      await loadBroadcasts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membatalkan broadcast.');
    }
  };

  const handleInspectRecipients = async (id: string) => {
    try {
      const res = await api.getBroadcastRecipients(token, id);
      setSelectedRecipients({ id, rows: res.recipients });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat detail penerima.');
    }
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

      {/* Composer */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Megaphone className="w-4 h-4 text-emerald-400" />
              Buat Pengumuman / Broadcast
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Hanya dikirim secara bertahap kepada pengguna terdaftar yang mengaktifkan pengumuman (!startinfo).
            </p>
          </div>
          <div className="text-xs font-mono text-cyan-400 tabular-nums">
            Target penerima opt-in: {eligibleCount} pengguna
          </div>
        </div>

        <div>
          <label htmlFor="broadcast-msg" className="block text-xs font-medium text-slate-300 mb-1.5">
            Isi Pesan Pengumuman
          </label>
          <textarea
            id="broadcast-msg"
            rows={5}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="STICKER SOUND BOT UPDATE!&#10;&#10;Halo semuanya! Kami telah melakukan pembaruan sistem..."
            className="w-full px-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            className="px-3.5 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:border-slate-500"
          >
            {previewOpen ? 'Tutup Preview' : 'Lihat Preview'}
          </button>
          <button
            type="button"
            onClick={() => handleCreateDraft(false)}
            className="px-4 py-2 rounded-lg bg-[#070B14] border border-cyan-500/50 text-xs font-medium text-cyan-300 hover:bg-cyan-500/10"
          >
            Simpan Draf (Menunggu Konfirmasi)
          </button>
          <button
            type="button"
            onClick={() => handleCreateDraft(true)}
            disabled={eligibleCount === 0}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-2"
          >
            <Send className="w-3.5 h-3.5" />
            Konfirmasi & Antrekan Sekarang
          </button>
        </div>

        {previewOpen && message.trim() && (
          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-200 whitespace-pre-wrap">
            {message}
          </div>
        )}
      </section>

      {/* Broadcast History */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80">
          <h2 className="text-base font-semibold text-white">Riwayat Pengumuman ({broadcasts.length})</h2>
        </div>

        {broadcasts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            Belum ada riwayat broadcast. Buat draf atau kirim pengumuman di atas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#070B14]/70 text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-3 px-4 font-medium">ID</th>
                  <th className="py-3 px-4 font-medium">Pesan</th>
                  <th className="py-3 px-4 font-medium text-right">Target</th>
                  <th className="py-3 px-4 font-medium text-right">Terkirim / Gagal / Lewat</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {broadcasts.map((b) => (
                  <tr key={b.broadcastId} className="hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-mono text-slate-300">{b.broadcastId}</td>
                    <td className="py-3 px-4 text-slate-200 max-w-xs truncate">{b.message}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">{b.totalRecipients}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      <span className="text-emerald-400">{b.successful}</span> /{' '}
                      <span className="text-rose-400">{b.failed}</span> /{' '}
                      <span className="text-slate-400">{b.skipped}</span>
                    </td>
                    <td className="py-3 px-4 text-cyan-300 font-medium">{b.status}</td>
                    <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                      {b.status === 'PENDING_CONFIRMATION' && (
                        <button
                          type="button"
                          onClick={() => handleConfirm(b.broadcastId)}
                          className="text-emerald-400 hover:text-emerald-300 font-medium inline-flex items-center gap-1"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Konfirmasi
                        </button>
                      )}
                      {['PENDING_CONFIRMATION', 'QUEUED', 'SENDING'].includes(b.status) && (
                        <button
                          type="button"
                          onClick={() => handleCancel(b.broadcastId)}
                          className="text-rose-400 hover:text-rose-300 font-medium inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Batalkan
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleInspectRecipients(b.broadcastId)}
                        className="text-cyan-400 hover:text-cyan-300 font-medium"
                      >
                        Detail Penerima
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedRecipients && (
        <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white">Log Pengiriman: {selectedRecipients.id}</h3>
            <button
              type="button"
              onClick={() => setSelectedRecipients(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Tutup
            </button>
          </div>
          {selectedRecipients.rows.length === 0 ? (
            <p className="text-xs text-slate-400">Tidak ada penerima pada broadcast ini.</p>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/60 text-xs">
              {selectedRecipients.rows.map((r) => (
                <div key={r.id} className="py-2 flex items-center justify-between gap-4">
                  <span className="font-mono text-slate-200">{r.phone}</span>
                  <span className="text-slate-400 truncate flex-1">{r.errorMessage || '-'}</span>
                  <span className={r.status === 'SENT' ? 'text-emerald-400' : 'text-slate-300'}>{r.status}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
