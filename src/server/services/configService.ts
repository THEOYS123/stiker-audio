import { appConfig } from '../config';
import { getDb } from '../db/database';
import type { BotConfig, CropMode, QualityPreset } from '../../shared/types';

export const DEFAULT_WELCOME_MESSAGE_ID = `Halo, {pushName}! 👋

Selamat datang di *{botName}* (v{version}).

Aku siap membantu kamu membuat stiker WhatsApp dengan cepat:
• Video → Animated Sticker, Sound Sticker asli, atau ganti suara dengan audio baru
• Gambar → Static Sticker atau Sound Sticker + audio
• Link Video → Ekstraksi media langsung untuk platform yang didukung

Cukup kirim video, gambar, atau link ke chat ini — nanti aku kasih pilihannya sebelum diproses!

Ketik *menu* untuk melihat semua perintah yang tersedia.
_Catatan: Aktivitas penggunaan dicatat untuk statistik dan peningkatan layanan._

Selamat berkreasi! ✨`;

export const DEFAULT_WELCOME_MESSAGE_EN = `Hello, {pushName}! 👋

Welcome to *{botName}* (v{version}).

I can help you craft WhatsApp stickers:
• Video → Animated Sticker, Native Sound Sticker, or replace original audio
• Image → Static Sticker or Sound Sticker with attached audio
• Video Links → Supported public media conversion

Simply send any video, image, or link here — I will ask what you want to create before processing!

Type *menu* to see all commands.
_Note: Usage activity is recorded for service statistics and moderation._`;

function parseCropMode(value: unknown, fallback: CropMode = 'FIT'): CropMode {
  return value === 'FIT' || value === 'FILL' || value === 'CENTER' ? value : fallback;
}

function parseQualityPreset(value: unknown, fallback: QualityPreset = 'BALANCED'): QualityPreset {
  return value === 'SMALL' || value === 'BALANCED' || value === 'HIGH' ? value : fallback;
}

function getDefaultBotConfig(): BotConfig {
  return {
    botName: 'STICKER SOUND BOT',
    welcomeTitle: 'Selamat Datang di STICKER SOUND BOT',
    welcomeMessage: DEFAULT_WELCOME_MESSAGE_ID,
    description:
      'Bot WhatsApp profesional v1.2.0 untuk pembuatan stiker statis, animated sticker, audio replacement, dan native sound sticker.',
    footer: 'STICKER SOUND BOT v1.2.0 · Ketik menu untuk bantuan',
    infoText: 'Bot pembuat stiker & sound sticker otomatis berbasis Node.js, FFmpeg, Sharp, dan Baileys Native Field 134.',
    language: 'id',
    communicationStyle: 'friendly',
    soundStickersEnabled: appConfig.soundStickersEnabled,
    soundStickerNativeOnly: appConfig.soundStickerNativeOnly,
    soundStickerAllowFallback: appConfig.soundStickerAllowFallback,
    mediaConfirmationEnabled: appConfig.mediaConfirmationEnabled,
    defaultVideoMode: 'sound_sticker_original',
    defaultImageMode: 'static_sticker',
    sessionTtlSeconds: appConfig.sessionTtlSeconds,
    maxVideoSizeMb: appConfig.maxVideoSizeMb,
    maxImageSizeMb: appConfig.maxImageSizeMb,
    maxAudioSizeMb: appConfig.maxAudioSizeMb,
    maxStickerDuration: appConfig.soundStickerAudioMaxSeconds,
    maxConcurrentJobsPerUser: appConfig.maxConcurrentJobsPerUser,
    cooldownSeconds: appConfig.cooldownSeconds,
    maxQueueSize: appConfig.maxQueueSize,
    defaultCropMode: 'FIT',
    defaultQualityPreset: 'BALANCED',
    maintenanceMode: false,
    retentionDays: appConfig.retentionDays,
    updatedAt: new Date().toISOString(),
  };
}

function mapRowToConfig(row: Record<string, unknown>): BotConfig {
  return {
    botName: String(row.bot_name),
    welcomeTitle: String(row.welcome_title),
    welcomeMessage: String(row.welcome_message),
    description: String(row.description),
    footer: String(row.footer),
    infoText: String(row.info_text),
    language: row.language === 'en' ? 'en' : 'id',
    communicationStyle: row.communication_style === 'formal' ? 'formal' : 'friendly',
    soundStickersEnabled: Boolean(row.sound_stickers_enabled),
    soundStickerNativeOnly:
      row.sound_sticker_native_only !== undefined ? Boolean(row.sound_sticker_native_only) : true,
    soundStickerAllowFallback: Boolean(row.sound_sticker_allow_fallback),
    mediaConfirmationEnabled:
      row.media_confirmation_enabled !== undefined ? Boolean(row.media_confirmation_enabled) : true,
    defaultVideoMode:
      row.default_video_mode === 'animated_sticker' ? 'animated_sticker' : 'sound_sticker_original',
    defaultImageMode:
      row.default_image_mode === 'sound_sticker_image' ? 'sound_sticker_image' : 'static_sticker',
    sessionTtlSeconds: Number(row.session_ttl_seconds) || appConfig.sessionTtlSeconds,
    maxVideoSizeMb: Number(row.max_video_size_mb) || appConfig.maxVideoSizeMb,
    maxImageSizeMb: Number(row.max_image_size_mb) || appConfig.maxImageSizeMb,
    maxAudioSizeMb: Number(row.max_audio_size_mb) || appConfig.maxAudioSizeMb,
    maxStickerDuration: Number(row.max_sticker_duration) || appConfig.soundStickerAudioMaxSeconds,
    maxConcurrentJobsPerUser: Number(row.max_concurrent_jobs_per_user) || appConfig.maxConcurrentJobsPerUser,
    cooldownSeconds:
      row.cooldown_seconds !== undefined && row.cooldown_seconds !== null
        ? Number(row.cooldown_seconds)
        : appConfig.cooldownSeconds,
    maxQueueSize: Number(row.max_queue_size) || appConfig.maxQueueSize,
    defaultCropMode: parseCropMode(row.default_crop_mode),
    defaultQualityPreset: parseQualityPreset(row.default_quality_preset),
    maintenanceMode: Boolean(row.maintenance_mode),
    retentionDays: Number(row.retention_days) || appConfig.retentionDays,
    updatedAt: String(row.updated_at),
  };
}

export function getBotConfig(): BotConfig {
  const db = getDb();
  const row = db.prepare('SELECT * FROM bot_config WHERE id = 1').get() as Record<string, unknown> | undefined;
  if (!row) {
    const def = getDefaultBotConfig();
    db.prepare(`
      INSERT INTO bot_config (
        id, bot_name, welcome_title, welcome_message, description, footer,
        info_text, language, communication_style,
        sound_stickers_enabled, sound_sticker_native_only, sound_sticker_allow_fallback,
        media_confirmation_enabled, default_video_mode, default_image_mode,
        session_ttl_seconds, max_video_size_mb, max_image_size_mb, max_audio_size_mb,
        max_sticker_duration, max_concurrent_jobs_per_user, cooldown_seconds, max_queue_size,
        default_crop_mode, default_quality_preset, maintenance_mode, retention_days, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      def.botName,
      def.welcomeTitle,
      def.welcomeMessage,
      def.description,
      def.footer,
      def.infoText,
      def.language,
      def.communicationStyle,
      def.soundStickersEnabled ? 1 : 0,
      def.soundStickerNativeOnly ? 1 : 0,
      def.soundStickerAllowFallback ? 1 : 0,
      def.mediaConfirmationEnabled ? 1 : 0,
      def.defaultVideoMode,
      def.defaultImageMode,
      def.sessionTtlSeconds,
      def.maxVideoSizeMb,
      def.maxImageSizeMb,
      def.maxAudioSizeMb,
      def.maxStickerDuration,
      def.maxConcurrentJobsPerUser,
      def.cooldownSeconds,
      def.maxQueueSize,
      def.defaultCropMode,
      def.defaultQualityPreset,
      def.maintenanceMode ? 1 : 0,
      def.retentionDays,
      def.updatedAt
    );
    return def;
  }
  return mapRowToConfig(row);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function updateBotConfig(patch: Partial<Omit<BotConfig, 'updatedAt'>>): BotConfig {
  const current = getBotConfig();
  const next: BotConfig = {
    botName: patch.botName?.trim().slice(0, 80) || current.botName,
    welcomeTitle: patch.welcomeTitle?.trim().slice(0, 120) || current.welcomeTitle,
    welcomeMessage: patch.welcomeMessage?.trim().slice(0, 2000) || current.welcomeMessage,
    description: patch.description?.trim().slice(0, 500) || current.description,
    footer: patch.footer?.trim().slice(0, 200) || current.footer,
    infoText: patch.infoText?.trim().slice(0, 600) || current.infoText,
    language: patch.language === 'en' || patch.language === 'id' ? patch.language : current.language,
    communicationStyle:
      patch.communicationStyle === 'formal' || patch.communicationStyle === 'friendly'
        ? patch.communicationStyle
        : current.communicationStyle,
    soundStickersEnabled:
      typeof patch.soundStickersEnabled === 'boolean'
        ? patch.soundStickersEnabled
        : current.soundStickersEnabled,
    soundStickerNativeOnly:
      typeof patch.soundStickerNativeOnly === 'boolean'
        ? patch.soundStickerNativeOnly
        : current.soundStickerNativeOnly,
    soundStickerAllowFallback:
      typeof patch.soundStickerAllowFallback === 'boolean'
        ? patch.soundStickerAllowFallback
        : current.soundStickerAllowFallback,
    mediaConfirmationEnabled:
      typeof patch.mediaConfirmationEnabled === 'boolean'
        ? patch.mediaConfirmationEnabled
        : current.mediaConfirmationEnabled,
    defaultVideoMode:
      patch.defaultVideoMode === 'animated_sticker' || patch.defaultVideoMode === 'sound_sticker_original'
        ? patch.defaultVideoMode
        : current.defaultVideoMode,
    defaultImageMode:
      patch.defaultImageMode === 'static_sticker' || patch.defaultImageMode === 'sound_sticker_image'
        ? patch.defaultImageMode
        : current.defaultImageMode,
    sessionTtlSeconds: clampInt(patch.sessionTtlSeconds, 60, 7200, current.sessionTtlSeconds),
    maxVideoSizeMb: clampInt(patch.maxVideoSizeMb, 1, 150, current.maxVideoSizeMb),
    maxImageSizeMb: clampInt(patch.maxImageSizeMb, 1, 50, current.maxImageSizeMb),
    maxAudioSizeMb: clampInt(patch.maxAudioSizeMb, 1, 50, current.maxAudioSizeMb),
    maxStickerDuration: clampInt(patch.maxStickerDuration, 1, 30, current.maxStickerDuration),
    maxConcurrentJobsPerUser: clampInt(patch.maxConcurrentJobsPerUser, 1, 10, current.maxConcurrentJobsPerUser),
    cooldownSeconds: clampInt(patch.cooldownSeconds, 0, 120, current.cooldownSeconds),
    maxQueueSize: clampInt(patch.maxQueueSize, 1, 200, current.maxQueueSize),
    defaultCropMode: patch.defaultCropMode ? parseCropMode(patch.defaultCropMode, current.defaultCropMode) : current.defaultCropMode,
    defaultQualityPreset: patch.defaultQualityPreset
      ? parseQualityPreset(patch.defaultQualityPreset, current.defaultQualityPreset)
      : current.defaultQualityPreset,
    maintenanceMode:
      typeof patch.maintenanceMode === 'boolean' ? patch.maintenanceMode : current.maintenanceMode,
    retentionDays: clampInt(patch.retentionDays, 1, 365, current.retentionDays),
    updatedAt: new Date().toISOString(),
  };

  const db = getDb();
  db.prepare(`
    UPDATE bot_config SET
      bot_name = ?,
      welcome_title = ?,
      welcome_message = ?,
      description = ?,
      footer = ?,
      info_text = ?,
      language = ?,
      communication_style = ?,
      sound_stickers_enabled = ?,
      sound_sticker_native_only = ?,
      sound_sticker_allow_fallback = ?,
      media_confirmation_enabled = ?,
      default_video_mode = ?,
      default_image_mode = ?,
      session_ttl_seconds = ?,
      max_video_size_mb = ?,
      max_image_size_mb = ?,
      max_audio_size_mb = ?,
      max_sticker_duration = ?,
      max_concurrent_jobs_per_user = ?,
      cooldown_seconds = ?,
      max_queue_size = ?,
      default_crop_mode = ?,
      default_quality_preset = ?,
      maintenance_mode = ?,
      retention_days = ?,
      updated_at = ?
    WHERE id = 1
  `).run(
    next.botName,
    next.welcomeTitle,
    next.welcomeMessage,
    next.description,
    next.footer,
    next.infoText,
    next.language,
    next.communicationStyle,
    next.soundStickersEnabled ? 1 : 0,
    next.soundStickerNativeOnly ? 1 : 0,
    next.soundStickerAllowFallback ? 1 : 0,
    next.mediaConfirmationEnabled ? 1 : 0,
    next.defaultVideoMode,
    next.defaultImageMode,
    next.sessionTtlSeconds,
    next.maxVideoSizeMb,
    next.maxImageSizeMb,
    next.maxAudioSizeMb,
    next.maxStickerDuration,
    next.maxConcurrentJobsPerUser,
    next.cooldownSeconds,
    next.maxQueueSize,
    next.defaultCropMode,
    next.defaultQualityPreset,
    next.maintenanceMode ? 1 : 0,
    next.retentionDays,
    next.updatedAt
  );

  return next;
}

export function resetWelcomeMessage(): BotConfig {
  const current = getBotConfig();
  return updateBotConfig({
    welcomeTitle: current.language === 'en' ? `Welcome to ${current.botName}` : `Selamat Datang di ${current.botName}`,
    welcomeMessage: current.language === 'en' ? DEFAULT_WELCOME_MESSAGE_EN : DEFAULT_WELCOME_MESSAGE_ID,
  });
}

export function renderTemplatePlaceholders(
  template: string,
  context: {
    pushName?: string | null;
    phone?: string | null;
    botName?: string;
    version?: string;
    now?: Date;
  }
): string {
  const now = context.now ?? new Date();
  const dateStr = now.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
  const timeStr = now.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const replacements: Record<string, string> = {
    '{pushName}': (context.pushName && context.pushName.trim()) || 'Kak',
    '{phone}': (context.phone && context.phone.trim()) || '-',
    '{botName}': (context.botName && context.botName.trim()) || 'STICKER SOUND BOT',
    '{date}': dateStr,
    '{time}': timeStr,
    '{version}': (context.version && context.version.trim()) || appConfig.appVersion,
  };

  let output = template;
  for (const [token, value] of Object.entries(replacements)) {
    output = output.split(token).join(value);
  }
  return output;
}
