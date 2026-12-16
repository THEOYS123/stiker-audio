import { appConfig } from '../config';
import { getDb } from '../db/database';
import type { BotConfig, CropMode, QualityPreset } from '../../shared/types';

export const DEFAULT_WELCOME_MESSAGE_ID = `Hai {pushName}! 👋

Selamat datang di *{botName}* (v{version}).

Aku bisa bantu kamu bikin stiker WhatsApp dengan cepat:
• Video → Animated Sticker, Sound Sticker suara asli, atau ganti pakai audio baru
• Gambar → Static Sticker atau Sound Sticker + audio
• Link Video → Ekstraksi media langsung untuk platform yang didukung

Tinggal kirim video, gambar, atau link ke chat ini — nanti aku kasih pilihannya sebelum diproses!

Ketik *menu* buat lihat semua perintah.
Info update bot aktif otomatis, ya. Kalau suatu saat nggak mau menerima pengumuman, ketik *stopinfo*.`;

export const DEFAULT_WELCOME_MESSAGE_EN = `Hey {pushName}! 👋

Welcome to *{botName}* (v{version}).

I can help you make WhatsApp stickers in seconds:
• Video → Animated Sticker, Native Sound Sticker, or swap in a new audio track
• Image → Static Sticker or Sound Sticker with attached audio
• Video Links → Supported public media conversion

Just drop a video, image, or link here — I will ask what you want before processing!

Type *menu* to see all commands.
Bot update announcements are active automatically. Type *stopinfo* anytime if you want to opt out.`;

function parseCropMode(value: unknown, fallback: CropMode = 'FIT'): CropMode {
  return value === 'AUTO' || value === 'FIT' || value === 'FILL' || value === 'CENTER' || value === 'CIRCULAR'
    ? value
    : fallback;
}

function parseQualityPreset(value: unknown, fallback: QualityPreset = 'BALANCED'): QualityPreset {
  return value === 'SMALL' || value === 'BALANCED' || value === 'HIGH' ? value : fallback;
}

function getDefaultBotConfig(): BotConfig {
  return {
    botName: 'STICKER SOUND BOT',
    welcomeTitle: 'Selamat Datang di STICKER SOUND BOT',
    welcomeMessage: appConfig.botLanguage === 'en' ? DEFAULT_WELCOME_MESSAGE_EN : DEFAULT_WELCOME_MESSAGE_ID,
    description:
      'Ultimate Sound Sticker Studio v1.2.8 — stiker statis, animated sticker, Image + Sound Studio, Smart Audio Editor, multi-platform URL, dan native sound sticker.',
    footer: 'STICKER SOUND BOT v1.2.8 · Ketik menu untuk bantuan',
    infoText: 'Bot pembuat stiker & sound sticker studio otomatis berbasis Node.js, FFmpeg, Sharp, dan Baileys Native Field 134.',
    language: appConfig.botLanguage,
    communicationStyle: appConfig.botPersonality === 'formal' ? 'formal' : 'friendly',
    personality: appConfig.botPersonality,
    replyStyle: appConfig.botReplyStyle,
    emojiLevel: appConfig.botEmojiLevel,
    responseLength: appConfig.botResponseLength,
    soundStickersEnabled: appConfig.soundStickersEnabled,
    soundStickerNativeOnly: appConfig.soundStickerNativeOnly,
    soundStickerAllowFallback: appConfig.soundStickerAllowFallback,
    studioEnabled: appConfig.studioEnabled,
    defaultAudioVolume: appConfig.defaultAudioVolume,
    defaultAudioNormalize: appConfig.defaultAudioNormalize,
    defaultAudioLoop: appConfig.defaultAudioLoop,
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
    baileysAutoUpdateEnabled: appConfig.baileysAutoUpdateEnabled,
    baileysUpdateChannel: appConfig.baileysUpdateChannel,
    baileysAutoUpdateMode: appConfig.baileysAutoUpdateMode,
    baileysAutoDeploy: appConfig.baileysAutoDeploy,
    baileysUpdateCheckIntervalHours: appConfig.baileysUpdateCheckIntervalHours,
    baileysStagingRequired: appConfig.baileysStagingRequired,
    baileysAutoRollback: appConfig.baileysAutoRollback,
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
    personality:
      row.personality === 'formal' || row.personality === 'friendly' || row.personality === 'casual_id'
        ? row.personality
        : appConfig.botPersonality,
    replyStyle:
      row.reply_style === 'concise' || row.reply_style === 'structured' || row.reply_style === 'natural'
        ? row.reply_style
        : appConfig.botReplyStyle,
    emojiLevel:
      row.emoji_level === 'none' || row.emoji_level === 'low' || row.emoji_level === 'medium'
        ? row.emoji_level
        : appConfig.botEmojiLevel,
    responseLength:
      row.response_length === 'short' || row.response_length === 'medium' || row.response_length === 'detailed'
        ? row.response_length
        : appConfig.botResponseLength,
    soundStickersEnabled: Boolean(row.sound_stickers_enabled),
    soundStickerNativeOnly:
      row.sound_sticker_native_only !== undefined ? Boolean(row.sound_sticker_native_only) : true,
    soundStickerAllowFallback: Boolean(row.sound_sticker_allow_fallback),
    studioEnabled: row.studio_enabled !== undefined ? Boolean(row.studio_enabled) : true,
    defaultAudioVolume: Number(row.default_audio_volume) || appConfig.defaultAudioVolume,
    defaultAudioNormalize: Boolean(row.default_audio_normalize),
    defaultAudioLoop: Boolean(row.default_audio_loop),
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
    baileysAutoUpdateEnabled:
      row.baileys_auto_update_enabled !== undefined ? Boolean(row.baileys_auto_update_enabled) : true,
    baileysUpdateChannel: row.baileys_update_channel === 'beta' ? 'beta' : 'stable',
    baileysAutoUpdateMode:
      row.baileys_auto_update_mode === 'minor' || row.baileys_auto_update_mode === 'manual'
        ? row.baileys_auto_update_mode
        : 'patch',
    baileysAutoDeploy: row.baileys_auto_deploy !== undefined ? Boolean(row.baileys_auto_deploy) : true,
    baileysUpdateCheckIntervalHours: Number(row.baileys_update_check_interval_hours) || 24,
    baileysStagingRequired:
      row.baileys_staging_required !== undefined ? Boolean(row.baileys_staging_required) : true,
    baileysAutoRollback: row.baileys_auto_rollback !== undefined ? Boolean(row.baileys_auto_rollback) : true,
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
        info_text, language, communication_style, personality, reply_style, emoji_level, response_length,
        sound_stickers_enabled, sound_sticker_native_only, sound_sticker_allow_fallback,
        studio_enabled, default_audio_volume, default_audio_normalize, default_audio_loop,
        media_confirmation_enabled, default_video_mode, default_image_mode,
        session_ttl_seconds, max_video_size_mb, max_image_size_mb, max_audio_size_mb,
        max_sticker_duration, max_concurrent_jobs_per_user, cooldown_seconds, max_queue_size,
        default_crop_mode, default_quality_preset, maintenance_mode, retention_days,
        baileys_auto_update_enabled, baileys_update_channel, baileys_auto_update_mode,
        baileys_auto_deploy, baileys_update_check_interval_hours, baileys_staging_required, baileys_auto_rollback,
        updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      def.botName,
      def.welcomeTitle,
      def.welcomeMessage,
      def.description,
      def.footer,
      def.infoText,
      def.language,
      def.communicationStyle,
      def.personality,
      def.replyStyle,
      def.emojiLevel,
      def.responseLength,
      def.soundStickersEnabled ? 1 : 0,
      def.soundStickerNativeOnly ? 1 : 0,
      def.soundStickerAllowFallback ? 1 : 0,
      def.studioEnabled ? 1 : 0,
      def.defaultAudioVolume,
      def.defaultAudioNormalize ? 1 : 0,
      def.defaultAudioLoop ? 1 : 0,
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
      def.baileysAutoUpdateEnabled ? 1 : 0,
      def.baileysUpdateChannel,
      def.baileysAutoUpdateMode,
      def.baileysAutoDeploy ? 1 : 0,
      def.baileysUpdateCheckIntervalHours,
      def.baileysStagingRequired ? 1 : 0,
      def.baileysAutoRollback ? 1 : 0,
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
    personality:
      patch.personality === 'formal' || patch.personality === 'friendly' || patch.personality === 'casual_id'
        ? patch.personality
        : current.personality,
    replyStyle:
      patch.replyStyle === 'concise' || patch.replyStyle === 'structured' || patch.replyStyle === 'natural'
        ? patch.replyStyle
        : current.replyStyle,
    emojiLevel:
      patch.emojiLevel === 'none' || patch.emojiLevel === 'low' || patch.emojiLevel === 'medium'
        ? patch.emojiLevel
        : current.emojiLevel,
    responseLength:
      patch.responseLength === 'short' || patch.responseLength === 'medium' || patch.responseLength === 'detailed'
        ? patch.responseLength
        : current.responseLength,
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
    studioEnabled: typeof patch.studioEnabled === 'boolean' ? patch.studioEnabled : current.studioEnabled,
    defaultAudioVolume: clampInt(patch.defaultAudioVolume, 20, 300, current.defaultAudioVolume),
    defaultAudioNormalize:
      typeof patch.defaultAudioNormalize === 'boolean' ? patch.defaultAudioNormalize : current.defaultAudioNormalize,
    defaultAudioLoop:
      typeof patch.defaultAudioLoop === 'boolean' ? patch.defaultAudioLoop : current.defaultAudioLoop,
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
    baileysAutoUpdateEnabled:
      typeof patch.baileysAutoUpdateEnabled === 'boolean'
        ? patch.baileysAutoUpdateEnabled
        : current.baileysAutoUpdateEnabled,
    baileysUpdateChannel:
      patch.baileysUpdateChannel === 'beta' || patch.baileysUpdateChannel === 'stable'
        ? patch.baileysUpdateChannel
        : current.baileysUpdateChannel,
    baileysAutoUpdateMode:
      patch.baileysAutoUpdateMode === 'patch' ||
      patch.baileysAutoUpdateMode === 'minor' ||
      patch.baileysAutoUpdateMode === 'manual'
        ? patch.baileysAutoUpdateMode
        : current.baileysAutoUpdateMode,
    baileysAutoDeploy:
      typeof patch.baileysAutoDeploy === 'boolean' ? patch.baileysAutoDeploy : current.baileysAutoDeploy,
    baileysUpdateCheckIntervalHours: clampInt(
      patch.baileysUpdateCheckIntervalHours,
      1,
      168,
      current.baileysUpdateCheckIntervalHours
    ),
    baileysStagingRequired:
      typeof patch.baileysStagingRequired === 'boolean'
        ? patch.baileysStagingRequired
        : current.baileysStagingRequired,
    baileysAutoRollback:
      typeof patch.baileysAutoRollback === 'boolean' ? patch.baileysAutoRollback : current.baileysAutoRollback,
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
      personality = ?,
      reply_style = ?,
      emoji_level = ?,
      response_length = ?,
      sound_stickers_enabled = ?,
      sound_sticker_native_only = ?,
      sound_sticker_allow_fallback = ?,
      studio_enabled = ?,
      default_audio_volume = ?,
      default_audio_normalize = ?,
      default_audio_loop = ?,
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
      baileys_auto_update_enabled = ?,
      baileys_update_channel = ?,
      baileys_auto_update_mode = ?,
      baileys_auto_deploy = ?,
      baileys_update_check_interval_hours = ?,
      baileys_staging_required = ?,
      baileys_auto_rollback = ?,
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
    next.personality,
    next.replyStyle,
    next.emojiLevel,
    next.responseLength,
    next.soundStickersEnabled ? 1 : 0,
    next.soundStickerNativeOnly ? 1 : 0,
    next.soundStickerAllowFallback ? 1 : 0,
    next.studioEnabled ? 1 : 0,
    next.defaultAudioVolume,
    next.defaultAudioNormalize ? 1 : 0,
    next.defaultAudioLoop ? 1 : 0,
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
    next.baileysAutoUpdateEnabled ? 1 : 0,
    next.baileysUpdateChannel,
    next.baileysAutoUpdateMode,
    next.baileysAutoDeploy ? 1 : 0,
    next.baileysUpdateCheckIntervalHours,
    next.baileysStagingRequired ? 1 : 0,
    next.baileysAutoRollback ? 1 : 0,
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
