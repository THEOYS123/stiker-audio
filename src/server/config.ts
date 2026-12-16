import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

function resolveWritableDir(preferred: string | undefined, fallbackRelative: string): string {
  const target = preferred?.trim();
  if (target) {
    try {
      fs.mkdirSync(target, { recursive: true });
      fs.accessSync(target, fs.constants.W_OK);
      return target;
    } catch {
      // Fall through to local project directory if e.g. /app/data is read-only outside Docker/Railway
    }
  }
  const localDir = path.resolve(process.cwd(), fallbackRelative);
  fs.mkdirSync(localDir, { recursive: true });
  return localDir;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBoolEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

export interface AppConfig {
  port: number;
  nodeEnv: string;
  appVersion: string;
  waPhoneNumber: string;
  ownerJid: string;
  adminJid: string;
  dashboardUsername: string;
  dashboardPassword: string;
  dataDir: string;
  authDir: string;
  tempDir: string;
  stickerPreviewDir: string;
  soundStickersEnabled: boolean;
  soundStickerNativeOnly: boolean;
  soundStickerAllowFallback: boolean;
  soundStickerAudioMimetype: string;
  soundStickerAudioMaxSeconds: number;
  soundStickerWebpMaxBytes: number;
  maxVideoSizeMb: number;
  maxImageSizeMb: number;
  maxAudioSizeMb: number;
  defaultStickerDuration: number;
  sessionTtlSeconds: number;
  retentionDays: number;
  downloadTimeoutMs: number;
  mediaConfirmationEnabled: boolean;
  maxConcurrentJobsPerUser: number;
  cooldownSeconds: number;
  maxQueueSize: number;
  maxFfmpegWorkers: number;
  retryMediaDir: string;
  favoritesDir: string;
  studioEnabled: boolean;
  defaultAudioVolume: number;
  defaultAudioNormalize: boolean;
  defaultAudioLoop: boolean;
  maxFavoritesPerUser: number;
  maxBatchItems: number;
  botLanguage: 'id' | 'en';
  botPersonality: 'casual_id' | 'friendly' | 'formal';
  botReplyStyle: 'natural' | 'concise' | 'structured';
  botEmojiLevel: 'none' | 'low' | 'medium';
  botResponseLength: 'short' | 'medium' | 'detailed';
  baileysAutoUpdateEnabled: boolean;
  baileysUpdateChannel: 'stable' | 'beta';
  baileysAutoUpdateMode: 'patch' | 'minor' | 'manual';
  baileysAutoDeploy: boolean;
  baileysUpdateCheckIntervalHours: number;
  baileysStagingRequired: boolean;
  baileysAutoRollback: boolean;
}

const dataDir = resolveWritableDir(process.env.DATA_DIR, 'data');
const authDir = resolveWritableDir(process.env.AUTH_DIR || path.join(dataDir, 'auth'), 'data/auth');
const tempDir = resolveWritableDir(process.env.TEMP_DIR, 'tmp/sticker-bot');
const stickerPreviewDir = resolveWritableDir(path.join(dataDir, 'previews'), 'data/previews');
const retryMediaDir = resolveWritableDir(path.join(dataDir, 'retry_media'), 'data/retry_media');
const favoritesDir = resolveWritableDir(path.join(dataDir, 'favorites'), 'data/favorites');

export const appConfig: AppConfig = {
  port: parsePositiveInt(process.env.PORT, 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  appVersion: '1.2.8',
  waPhoneNumber: (process.env.WA_PHONE_NUMBER || '').replace(/\D/g, ''),
  ownerJid: (process.env.OWNER_JID || process.env.ADMIN_JID || '').trim(),
  adminJid: (process.env.ADMIN_JID || process.env.OWNER_JID || '').trim(),
  dashboardUsername: (process.env.DASHBOARD_USERNAME || 'admin').trim(),
  dashboardPassword: process.env.DASHBOARD_PASSWORD || '',
  dataDir,
  authDir,
  tempDir,
  stickerPreviewDir,
  soundStickersEnabled: parseBoolEnv(process.env.SOUND_STICKERS_ENABLED, true),
  soundStickerNativeOnly: parseBoolEnv(process.env.SOUND_STICKER_NATIVE_ONLY, true),
  soundStickerAllowFallback: parseBoolEnv(process.env.SOUND_STICKER_ALLOW_FALLBACK, false),
  soundStickerAudioMimetype: (process.env.SOUND_STICKER_AUDIO_MIMETYPE || 'audio/ogg; codecs=opus').trim(),
  soundStickerAudioMaxSeconds: parsePositiveInt(process.env.SOUND_STICKER_AUDIO_MAX_SECONDS, 10),
  soundStickerWebpMaxBytes: parsePositiveInt(process.env.SOUND_STICKER_WEBP_MAX_BYTES, 1_000_000),
  maxVideoSizeMb: parsePositiveInt(process.env.MAX_VIDEO_SIZE_MB, 50),
  maxImageSizeMb: parsePositiveInt(process.env.MAX_IMAGE_SIZE_MB, 15),
  maxAudioSizeMb: parsePositiveInt(process.env.MAX_AUDIO_SIZE_MB, 15),
  defaultStickerDuration: Math.min(10, parsePositiveInt(process.env.DEFAULT_STICKER_DURATION, 5)),
  sessionTtlSeconds: parsePositiveInt(process.env.SESSION_TTL_SECONDS, 900),
  retentionDays: parsePositiveInt(process.env.RETENTION_DAYS, 14),
  downloadTimeoutMs: parsePositiveInt(process.env.DOWNLOAD_TIMEOUT_MS, 25000),
  mediaConfirmationEnabled: parseBoolEnv(process.env.MEDIA_CONFIRMATION_ENABLED, true),
  maxConcurrentJobsPerUser: parsePositiveInt(process.env.MAX_CONCURRENT_JOBS_PER_USER, 2),
  cooldownSeconds: parsePositiveInt(process.env.COOLDOWN_SECONDS, 3),
  maxQueueSize: parsePositiveInt(process.env.MAX_QUEUE_SIZE, 20),
  maxFfmpegWorkers: Math.min(6, parsePositiveInt(process.env.MAX_FFMPEG_WORKERS, 2)),
  retryMediaDir,
  favoritesDir,
  studioEnabled: parseBoolEnv(process.env.STUDIO_ENABLED, true),
  defaultAudioVolume: Math.min(300, Math.max(20, parsePositiveInt(process.env.DEFAULT_AUDIO_VOLUME, 100))),
  defaultAudioNormalize: parseBoolEnv(process.env.DEFAULT_AUDIO_NORMALIZE, false),
  defaultAudioLoop: parseBoolEnv(process.env.DEFAULT_AUDIO_LOOP, false),
  maxFavoritesPerUser: parsePositiveInt(process.env.MAX_FAVORITES_PER_USER, 15),
  maxBatchItems: parsePositiveInt(process.env.MAX_BATCH_ITEMS, 8),
  botLanguage: process.env.BOT_LANGUAGE?.toLowerCase() === 'en' ? 'en' : 'id',
  botPersonality:
    process.env.BOT_PERSONALITY === 'formal'
      ? 'formal'
      : process.env.BOT_PERSONALITY === 'friendly'
        ? 'friendly'
        : 'casual_id',
  botReplyStyle:
    process.env.BOT_REPLY_STYLE === 'concise'
      ? 'concise'
      : process.env.BOT_REPLY_STYLE === 'structured'
        ? 'structured'
        : 'natural',
  botEmojiLevel:
    process.env.BOT_EMOJI_LEVEL === 'none'
      ? 'none'
      : process.env.BOT_EMOJI_LEVEL === 'medium'
        ? 'medium'
        : 'low',
  botResponseLength:
    process.env.BOT_RESPONSE_LENGTH === 'medium'
      ? 'medium'
      : process.env.BOT_RESPONSE_LENGTH === 'detailed'
        ? 'detailed'
        : 'short',
  baileysAutoUpdateEnabled: parseBoolEnv(process.env.BAILEYS_AUTO_UPDATE_ENABLED, true),
  baileysUpdateChannel: process.env.BAILEYS_UPDATE_CHANNEL === 'beta' ? 'beta' : 'stable',
  baileysAutoUpdateMode:
    process.env.BAILEYS_AUTO_UPDATE_MODE === 'minor'
      ? 'minor'
      : process.env.BAILEYS_AUTO_UPDATE_MODE === 'manual'
        ? 'manual'
        : 'patch',
  baileysAutoDeploy: parseBoolEnv(process.env.BAILEYS_AUTO_DEPLOY, true),
  baileysUpdateCheckIntervalHours: parsePositiveInt(process.env.BAILEYS_UPDATE_CHECK_INTERVAL_HOURS, 24),
  baileysStagingRequired: parseBoolEnv(process.env.BAILEYS_STAGING_REQUIRED, true),
  baileysAutoRollback: parseBoolEnv(process.env.BAILEYS_AUTO_ROLLBACK, true),
};

export function validateSoundStickerConfig(cfg: AppConfig = appConfig): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  const mime = cfg.soundStickerAudioMimetype.toLowerCase();
  if (!mime.includes('audio/ogg') || !mime.includes('opus')) {
    errors.push(`SOUND_STICKER_AUDIO_MIMETYPE tidak valid (${cfg.soundStickerAudioMimetype}); harus audio/ogg; codecs=opus.`);
  }
  if (cfg.soundStickerAudioMaxSeconds < 1 || cfg.soundStickerAudioMaxSeconds > 30) {
    errors.push(`SOUND_STICKER_AUDIO_MAX_SECONDS harus antara 1 dan 30 (saat ini ${cfg.soundStickerAudioMaxSeconds}).`);
  }
  if (cfg.soundStickerWebpMaxBytes < 50_000 || cfg.soundStickerWebpMaxBytes > 5_000_000) {
    errors.push(`SOUND_STICKER_WEBP_MAX_BYTES harus antara 50000 dan 5000000 (saat ini ${cfg.soundStickerWebpMaxBytes}).`);
  }
  if (cfg.soundStickerNativeOnly && cfg.soundStickerAllowFallback) {
    errors.push('SOUND_STICKER_NATIVE_ONLY=true bertentangan dengan SOUND_STICKER_ALLOW_FALLBACK=true.');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
