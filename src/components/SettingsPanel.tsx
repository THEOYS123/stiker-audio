import React, { useCallback, useEffect, useState } from 'react';
import { Database, RotateCcw, Save, Trash } from 'lucide-react';
import { api } from '../lib/api';
import type {
  BaileysAutoUpdateMode,
  BaileysUpdateChannel,
  BotConfig,
  BotEmojiLevel,
  BotPersonality,
  BotReplyStyle,
  BotResponseLength,
  CropMode,
  QualityPreset,
} from '../shared/types';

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
      setNotice('Konfigurasi bot v1.2.8, Studio & Audio Editor, kebijakan Baileys, dan welcome message disimpan.');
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

      <form onSubmit={handleSave} className="bg-[#0D1322] border border-slate-800/80 rounded-xl p-6 space-y-6">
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
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:text-white flex items-center gap-1.5 whitespace-nowrap"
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
            rows={6}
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
              Teks Informasi (info)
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

        {/* Media Confirmation, Native Sound Sticker & Defaults */}
        <div className="pt-4 border-t border-slate-800/80 space-y-4">
          <h3 className="text-sm font-semibold text-white">Konfirmasi Media, Native Sound Sticker & Kualitas</h3>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-white">Konfirmasi Media</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Tanya pilihan 1/2/3 sebelum memproses gambar/video.
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.mediaConfirmationEnabled}
                onChange={(e) => setConfig({ ...config, mediaConfirmationEnabled: e.target.checked })}
                className="w-4 h-4 rounded border-slate-600 text-emerald-500 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-white">Sound Sticker Native</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Kirim 1 pesan Sound Sticker Field 134 + Opus.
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
                  Default OFF. Kirim stiker + audio terpisah saat native gagal.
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
                <div className="text-xs font-medium text-white">Mode Pemeliharaan</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Tahan proses media pengguna sementara.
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

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="cfg-def-vid" className="block text-xs font-medium text-slate-300 mb-1.5">
                Default Video (jika konfirmasi OFF)
              </label>
              <select
                id="cfg-def-vid"
                value={config.defaultVideoMode}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    defaultVideoMode: e.target.value as 'animated_sticker' | 'sound_sticker_original',
                  })
                }
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="sound_sticker_original">Sound Sticker (Suara Asli)</option>
                <option value="animated_sticker">Animated Sticker</option>
              </select>
            </div>

            <div>
              <label htmlFor="cfg-def-img" className="block text-xs font-medium text-slate-300 mb-1.5">
                Default Gambar (jika konfirmasi OFF)
              </label>
              <select
                id="cfg-def-img"
                value={config.defaultImageMode}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    defaultImageMode: e.target.value as 'static_sticker' | 'sound_sticker_image',
                  })
                }
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="static_sticker">Static Sticker</option>
                <option value="sound_sticker_image">Sound Sticker (+ Audio)</option>
              </select>
            </div>

            <div>
              <label htmlFor="cfg-def-crop" className="block text-xs font-medium text-slate-300 mb-1.5">
                Default Crop Mode
              </label>
              <select
                id="cfg-def-crop"
                value={config.defaultCropMode}
                onChange={(e) => setConfig({ ...config, defaultCropMode: e.target.value as CropMode })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="AUTO">AUTO (Pintar)</option>
                <option value="FIT">FIT (Utuh + Transparan)</option>
                <option value="FILL">FILL (Penuh 512×512)</option>
                <option value="CENTER">CENTER (Potong Tengah)</option>
                <option value="CIRCULAR">CIRCULAR (Bulat Transparan)</option>
              </select>
            </div>

            <div>
              <label htmlFor="cfg-def-qual" className="block text-xs font-medium text-slate-300 mb-1.5">
                Default Kualitas Preset
              </label>
              <select
                id="cfg-def-qual"
                value={config.defaultQualityPreset}
                onChange={(e) => setConfig({ ...config, defaultQualityPreset: e.target.value as QualityPreset })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="SMALL">SMALL (Ringan)</option>
                <option value="BALANCED">BALANCED (Seimbang)</option>
                <option value="HIGH">HIGH (Tajam)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-white">Image + Sound Studio</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Aktifkan wizard multi-sumber & audio editor untuk foto.
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.studioEnabled}
                onChange={(e) => setConfig({ ...config, studioEnabled: e.target.checked })}
                className="w-4 h-4 rounded border-slate-600 text-emerald-500 shrink-0"
              />
            </label>

            <div>
              <label htmlFor="cfg-def-vol" className="block text-xs font-medium text-slate-300 mb-1.5">
                Default Volume Audio (20–300%)
              </label>
              <input
                id="cfg-def-vol"
                type="number"
                min={20}
                max={300}
                value={config.defaultAudioVolume}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    defaultAudioVolume: Math.min(300, Math.max(20, Number(e.target.value) || 100)),
                  })
                }
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>

            <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-white">Default Normalize Audio</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Ratakan kekerasan suara otomatis (dynaudnorm).
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.defaultAudioNormalize}
                onChange={(e) => setConfig({ ...config, defaultAudioNormalize: e.target.checked })}
                className="w-4 h-4 rounded border-slate-600 text-emerald-500 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-white">Default Loop Audio Pendek</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Ulangi suara singkat di Studio secara default.
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.defaultAudioLoop}
                onChange={(e) => setConfig({ ...config, defaultAudioLoop: e.target.checked })}
                className="w-4 h-4 rounded border-slate-600 text-emerald-500 shrink-0"
              />
            </label>
          </div>
        </div>

        {/* Smart Limits & Session Timeout */}
        <div className="pt-4 border-t border-slate-800/80 space-y-4">
          <h3 className="text-sm font-semibold text-white">Batas Media, Sesi & Perlindungan Beban</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div>
              <label htmlFor="cfg-ttl" className="block text-xs font-medium text-slate-300 mb-1.5">
                Timeout Sesi (Detik)
              </label>
              <input
                id="cfg-ttl"
                type="number"
                min={60}
                max={7200}
                value={config.sessionTtlSeconds}
                onChange={(e) => setConfig({ ...config, sessionTtlSeconds: Number(e.target.value) || 900 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="cfg-max-vid" className="block text-xs font-medium text-slate-300 mb-1.5">
                Maks Video (MB)
              </label>
              <input
                id="cfg-max-vid"
                type="number"
                min={1}
                max={150}
                value={config.maxVideoSizeMb}
                onChange={(e) => setConfig({ ...config, maxVideoSizeMb: Number(e.target.value) || 50 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="cfg-max-img" className="block text-xs font-medium text-slate-300 mb-1.5">
                Maks Gambar (MB)
              </label>
              <input
                id="cfg-max-img"
                type="number"
                min={1}
                max={50}
                value={config.maxImageSizeMb}
                onChange={(e) => setConfig({ ...config, maxImageSizeMb: Number(e.target.value) || 15 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="cfg-max-aud" className="block text-xs font-medium text-slate-300 mb-1.5">
                Maks Audio (MB)
              </label>
              <input
                id="cfg-max-aud"
                type="number"
                min={1}
                max={50}
                value={config.maxAudioSizeMb}
                onChange={(e) => setConfig({ ...config, maxAudioSizeMb: Number(e.target.value) || 15 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="cfg-max-dur" className="block text-xs font-medium text-slate-300 mb-1.5">
                Maks Durasi Stiker (Detik)
              </label>
              <input
                id="cfg-max-dur"
                type="number"
                min={1}
                max={30}
                value={config.maxStickerDuration}
                onChange={(e) => setConfig({ ...config, maxStickerDuration: Number(e.target.value) || 10 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="cfg-max-conc" className="block text-xs font-medium text-slate-300 mb-1.5">
                Concurrent Job / User
              </label>
              <input
                id="cfg-max-conc"
                type="number"
                min={1}
                max={10}
                value={config.maxConcurrentJobsPerUser}
                onChange={(e) => setConfig({ ...config, maxConcurrentJobsPerUser: Number(e.target.value) || 2 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="cfg-cooldown" className="block text-xs font-medium text-slate-300 mb-1.5">
                Cooldown User (Detik)
              </label>
              <input
                id="cfg-cooldown"
                type="number"
                min={0}
                max={120}
                value={config.cooldownSeconds}
                onChange={(e) => setConfig({ ...config, cooldownSeconds: Number(e.target.value) || 0 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="cfg-queue" className="block text-xs font-medium text-slate-300 mb-1.5">
                Maks Antrean Global
              </label>
              <input
                id="cfg-queue"
                type="number"
                min={1}
                max={200}
                value={config.maxQueueSize}
                onChange={(e) => setConfig({ ...config, maxQueueSize: Number(e.target.value) || 20 })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
          </div>
        </div>

        {/* Natural Conversation Engine & Baileys Update Policy */}
        <div className="pt-4 border-t border-slate-800/80 space-y-4">
          <h3 className="text-sm font-semibold text-white">Gaya Percakapan & Kebijakan Auto-Update Baileys</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="cfg-personality" className="block text-xs font-medium text-slate-300 mb-1.5">
                Kepribadian Bot
              </label>
              <select
                id="cfg-personality"
                value={config.personality}
                onChange={(e) => setConfig({ ...config, personality: e.target.value as BotPersonality })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="casual_id">Santai Indonesia (Gen Z)</option>
                <option value="friendly">Ramah Standar</option>
                <option value="formal">Formal</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-reply-style" className="block text-xs font-medium text-slate-300 mb-1.5">
                Gaya Balasan
              </label>
              <select
                id="cfg-reply-style"
                value={config.replyStyle}
                onChange={(e) => setConfig({ ...config, replyStyle: e.target.value as BotReplyStyle })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="natural">Natural</option>
                <option value="concise">Ringkas</option>
                <option value="structured">Terstruktur</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-emoji-level" className="block text-xs font-medium text-slate-300 mb-1.5">
                Level Emoji
              </label>
              <select
                id="cfg-emoji-level"
                value={config.emojiLevel}
                onChange={(e) => setConfig({ ...config, emojiLevel: e.target.value as BotEmojiLevel })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="none">Tanpa Emoji</option>
                <option value="low">Secukupnya (0–2)</option>
                <option value="medium">Sedang</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-resp-len" className="block text-xs font-medium text-slate-300 mb-1.5">
                Panjang Balasan
              </label>
              <select
                id="cfg-resp-len"
                value={config.responseLength}
                onChange={(e) => setConfig({ ...config, responseLength: e.target.value as BotResponseLength })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="short">Singkat</option>
                <option value="medium">Sedang</option>
                <option value="detailed">Detail</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="cfg-baileys-mode" className="block text-xs font-medium text-slate-300 mb-1.5">
                Mode Auto Update Baileys
              </label>
              <select
                id="cfg-baileys-mode"
                value={config.baileysAutoUpdateMode}
                onChange={(e) => setConfig({ ...config, baileysAutoUpdateMode: e.target.value as BaileysAutoUpdateMode })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="patch">Patch Otomatis (Minor/Major PR)</option>
                <option value="minor">Minor via Staging + PR</option>
                <option value="manual">Manual Cek Saja</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-baileys-channel" className="block text-xs font-medium text-slate-300 mb-1.5">
                Channel Rilis Baileys
              </label>
              <select
                id="cfg-baileys-channel"
                value={config.baileysUpdateChannel}
                onChange={(e) => setConfig({ ...config, baileysUpdateChannel: e.target.value as BaileysUpdateChannel })}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs text-white"
              >
                <option value="stable">Stable</option>
                <option value="beta">Beta</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-baileys-interval" className="block text-xs font-medium text-slate-300 mb-1.5">
                Interval Cek Update (Jam)
              </label>
              <input
                id="cfg-baileys-interval"
                type="number"
                min={1}
                max={168}
                value={config.baileysUpdateCheckIntervalHours}
                onChange={(e) =>
                  setConfig({ ...config, baileysUpdateCheckIntervalHours: Number(e.target.value) || 24 })
                }
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700/80 rounded-lg text-xs font-mono text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <span className="text-xs text-white">Aktifkan Cek Update Terjadwal</span>
              <input
                type="checkbox"
                checked={config.baileysAutoUpdateEnabled}
                onChange={(e) => setConfig({ ...config, baileysAutoUpdateEnabled: e.target.checked })}
                className="w-4 h-4 rounded border-slate-600 text-emerald-500"
              />
            </label>
            <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <span className="text-xs text-white">Wajib Staging Precheck</span>
              <input
                type="checkbox"
                checked={config.baileysStagingRequired}
                onChange={(e) => setConfig({ ...config, baileysStagingRequired: e.target.checked })}
                className="w-4 h-4 rounded border-slate-600 text-emerald-500"
              />
            </label>
            <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[#070B14] border border-slate-800 cursor-pointer">
              <span className="text-xs text-white">Auto Rollback Jika Gagal</span>
              <input
                type="checkbox"
                checked={config.baileysAutoRollback}
                onChange={(e) => setConfig({ ...config, baileysAutoRollback: e.target.checked })}
                className="w-4 h-4 rounded border-slate-600 text-emerald-500"
              />
            </label>
          </div>
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center gap-2 whitespace-nowrap"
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
            className="px-4 py-2 rounded-lg border border-cyan-500/50 text-xs font-medium text-cyan-300 hover:bg-cyan-500/10 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Database className="w-3.5 h-3.5" />
            Backup Database
          </button>
          <button
            type="button"
            onClick={handleCleanup}
            className="px-4 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:border-slate-500 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Trash className="w-3.5 h-3.5" />
            Bersihkan Retensi
          </button>
        </div>
      </section>
    </div>
  );
};
