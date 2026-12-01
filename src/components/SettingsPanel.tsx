import React, { useCallback, useEffect, useState } from 'react';
import { Database, RotateCcw, Save, Trash } from 'lucide-react';
import { api } from '../lib/api';
import type { BotConfig } from '../shared/types';

interface SettingsPanelProps {
  token: string;
  onConfigUpdated: () => Promise<void>;
}

const PLACEHOLDERS = ['{pushName}', '{phone}', '{botName}', '{date}', '{time}', '{version}'];

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ token, onConfigUpdated }) => {
  const [config, setConfig] = useState<BotConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      const res = await api.getConfig(token);
      setConfig(res.config);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat konfigurasi bot.');
    }
  }, [token]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.updateConfig(token, config);
      setConfig(res.config);
      setNotice('Konfigurasi bot dan welcome message disimpan secara persisten.');
      await onConfigUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetWelcome = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await api.resetWelcome(token);
      setConfig(res.config);
      setNotice('Welcome message dikembalikan ke pengaturan awal.');
      await onConfigUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mereset welcome message.');
    }
  };

  const handleBackup = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await api.createBackup(token);
      setNotice(`Backup SQLite dibuat: ${res.filename} (${Math.round(res.sizeBytes / 1024)} KB)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat backup.');
    }
  };

  const handleCleanup = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await api.runCleanup(token);
      setNotice(`Pembersihan retensi selesai: ${res.deletedJobs} job dan ${res.deletedPreviews} preview lama dihapus.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membersihkan retensi.');
    }
  };

  if (!config) {
    return <div className="p-8 text-center text-xs text-slate-400">Memuat konfigurasi...</div>;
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

      <form onSubmit={handleSave} className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-base font-semibold text-white">Identitas Bot & Pesan Sambutan</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Perubahan langsung aktif pada bot WhatsApp dan tersimpan permanen di Railway Volume.
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetWelcome}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:text-white flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Welcome
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="cfg-bot-name" className="block text-xs font-medium text-slate-300 mb-1.5">
              Nama Bot
            </label>
            <input
              id="cfg-bot-name"
              type="text"
              value={config.botName}
              onChange={(e) => setConfig({ ...config, botName: e.target.value })}
              className="w-full px-3.5 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label htmlFor="cfg-welcome-title" className="block text-xs font-medium text-slate-300 mb-1.5">
              Judul Welcome Message
            </label>
            <input
              id="cfg-welcome-title"
              type="text"
              value={config.welcomeTitle}
              onChange={(e) => setConfig({ ...config, welcomeTitle: e.target.value })}
              className="w-full px-3.5 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <label htmlFor="cfg-welcome-msg" className="text-xs font-medium text-slate-300">
              Isi Welcome Message
            </label>
            <div className="flex flex-wrap gap-1.5">
              {PLACEHOLDERS.map((ph) => (
                <button
                  key={ph}
                  type="button"
                  onClick={() => setConfig({ ...config, welcomeMessage: `${config.welcomeMessage} ${ph}` })}
                  className="px-2 py-0.5 rounded bg-[#070B14] border border-slate-700 text-[11px] font-mono text-cyan-300 hover:border-cyan-500"
                >
                  +{ph}
                </button>
              ))}
            </div>
          </div>
          <textarea
            id="cfg-welcome-msg"
            rows={7}
            value={config.welcomeMessage}
            onChange={(e) => setConfig({ ...config, welcomeMessage: e.target.value })}
            className="w-full px-3.5 py-2.5 bg-[#070B14] border border-slate-700/80 rounded-lg text-sm text-white focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="cfg-description" className="block text-xs font-medium text-slate-300 mb-1.5">
              Deskripsi Bot
            </label>
            <textarea
              id="cfg-description"
              rows={3}
              value={config.description}
              onChange={(e) => setConfig({ ...config, description: e.target.value })}
              className="w-full px-3.5 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label htmlFor="cfg-info-text" className="block text-xs font-medium text-slate-300 mb-1.5">
              Teks Informasi (!info)
            </label>
            <textarea
              id="cfg-info-text"
              rows={3}
              value={config.infoText}
              onChange={(e) => setConfig({ ...config, infoText: e.target.value })}
              className="w-full px-3.5 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="md:col-span-2">
            <label htmlFor="cfg-footer" className="block text-xs font-medium text-slate-300 mb-1.5">
              Footer Pesan
            </label>
            <input
              id="cfg-footer"
              type="text"
              value={config.footer}
              onChange={(e) => setConfig({ ...config, footer: e.target.value })}
              className="w-full px-3.5 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label htmlFor="cfg-language" className="block text-xs font-medium text-slate-300 mb-1.5">
              Bahasa Balasan
            </label>
            <select
              id="cfg-language"
              value={config.language}
              onChange={(e) => setConfig({ ...config, language: e.target.value as 'id' | 'en' })}
              className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white focus:outline-none focus:border-emerald-500"
            >
              <option value="id">Indonesia (id)</option>
              <option value="en">English (en)</option>
            </select>
          </div>

          <div>
            <label htmlFor="cfg-retention" className="block text-xs font-medium text-slate-300 mb-1.5">
              Retensi Riwayat (Hari)
            </label>
            <input
              id="cfg-retention"
              type="number"
              min={1}
              max={365}
              value={config.retentionDays}
              onChange={(e) => setConfig({ ...config, retentionDays: Number(e.target.value) || 14 })}
              className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
          <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-white">Sound Sticker Native (Field 134)</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Kirim video/audio sebagai 1 pesan Sound Sticker native (animated WebP + audio Opus tertanam).
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.soundStickersEnabled}
              onChange={(e) => setConfig({ ...config, soundStickersEnabled: e.target.checked })}
              className="w-4 h-4 rounded border-slate-600 text-emerald-500 shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-white">Izinkan Fallback Manual</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Default OFF. Hanya aktifkan jika ingin mengirim stiker + audio terpisah saat mode native gagal.
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.soundStickerAllowFallback}
              onChange={(e) => setConfig({ ...config, soundStickerAllowFallback: e.target.checked })}
              className="w-4 h-4 rounded border-slate-600 text-amber-500 shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-white">Mode Pemeliharaan (Maintenance)</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Menahan proses media pengguna sementara dengan pesan informasi pemeliharaan.
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.maintenanceMode}
              onChange={(e) => setConfig({ ...config, maintenanceMode: e.target.checked })}
              className="w-4 h-4 rounded border-slate-600 text-emerald-500 shrink-0"
            />
          </label>
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-2"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Menyimpan...' : 'Simpan Konfigurasi'}
          </button>
        </div>
      </form>

      {/* Railway Volume Maintenance */}
      <section className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-white">Backup & Retensi Penyimpanan Lokal</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Buat snapshot backup SQLite di Railway Volume atau jalankan pembersihan metadata stiker yang melewati masa retensi.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleBackup}
            className="px-4 py-2 rounded-lg border border-cyan-500/50 text-xs font-medium text-cyan-300 hover:bg-cyan-500/10 flex items-center gap-1.5"
          >
            <Database className="w-3.5 h-3.5" />
            Backup Database
          </button>
          <button
            type="button"
            onClick={handleCleanup}
            className="px-4 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:border-slate-500 flex items-center gap-1.5"
          >
            <Trash className="w-3.5 h-3.5" />
            Bersihkan Retensi
          </button>
        </div>
      </section>
    </div>
  );
};
