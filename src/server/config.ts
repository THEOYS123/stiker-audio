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
  maxVideoSizeMb: number;
  maxImageSizeMb: number;
  maxAudioSizeMb: number;
  defaultStickerDuration: number;
  sessionTtlSeconds: number;
  retentionDays: number;
  downloadTimeoutMs: number;
}

const dataDir = resolveWritableDir(process.env.DATA_DIR, 'data');
const authDir = resolveWritableDir(process.env.AUTH_DIR || path.join(dataDir, 'auth'), 'data/auth');
const tempDir = resolveWritableDir(process.env.TEMP_DIR, 'tmp/sticker-bot');
const stickerPreviewDir = resolveWritableDir(path.join(dataDir, 'previews'), 'data/previews');

export const appConfig: AppConfig = {
  port: parsePositiveInt(process.env.PORT, 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  appVersion: '1.0.0',
  waPhoneNumber: (process.env.WA_PHONE_NUMBER || '').replace(/\D/g, ''),
  ownerJid: (process.env.OWNER_JID || process.env.ADMIN_JID || '').trim(),
  adminJid: (process.env.ADMIN_JID || process.env.OWNER_JID || '').trim(),
  dashboardUsername: (process.env.DASHBOARD_USERNAME || 'admin').trim(),
  dashboardPassword: process.env.DASHBOARD_PASSWORD || '',
  dataDir,
  authDir,
  tempDir,
  stickerPreviewDir,
  soundStickersEnabled: process.env.SOUND_STICKERS_ENABLED === 'true',
  maxVideoSizeMb: parsePositiveInt(process.env.MAX_VIDEO_SIZE_MB, 50),
  maxImageSizeMb: parsePositiveInt(process.env.MAX_IMAGE_SIZE_MB, 15),
  maxAudioSizeMb: parsePositiveInt(process.env.MAX_AUDIO_SIZE_MB, 15),
  defaultStickerDuration: Math.min(10, parsePositiveInt(process.env.DEFAULT_STICKER_DURATION, 5)),
  sessionTtlSeconds: parsePositiveInt(process.env.SESSION_TTL_SECONDS, 600),
  retentionDays: parsePositiveInt(process.env.RETENTION_DAYS, 14),
  downloadTimeoutMs: parsePositiveInt(process.env.DOWNLOAD_TIMEOUT_MS, 25000),
};
