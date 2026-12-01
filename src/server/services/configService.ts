import { appConfig } from '../config';
import { getDb } from '../db/database';
import type { BotConfig } from '../../shared/types';

export const DEFAULT_WELCOME_MESSAGE_ID = `Halo, {pushName}! 👋

Selamat datang di *{botName}*.

Di sini kamu bisa mengubah:
• Video TikTok menjadi stiker
• Video menjadi animated sticker
• Gambar menjadi stiker WhatsApp
• Gambar + audio menjadi sound sticker
• Video + audio menjadi sound sticker

Caranya gampang banget — cukup kirim media atau link video yang ingin kamu jadikan stiker.

Ketik *!menu* untuk melihat semua fitur yang tersedia.
_Catatan: Aktivitas penggunaan dicatat untuk statistik dan pengelolaan layanan._

Selamat mencoba! ✨`;

export const DEFAULT_WELCOME_MESSAGE_EN = `Hello, {pushName}! 👋

Welcome to *{botName}*.

You can convert:
• TikTok video links into stickers
• Videos into animated stickers
• Images into WhatsApp stickers
• Image + audio into sound stickers
• Video + audio into sound stickers

Simply send any supported media or video link to get started.

Type *!menu* to explore all commands.
_Note: Usage activity is recorded for service statistics and moderation._`;

function getDefaultBotConfig(): BotConfig {
  return {
    botName: 'STICKER SOUND BOT',
    welcomeTitle: 'Selamat Datang di STICKER SOUND BOT',
    welcomeMessage: DEFAULT_WELCOME_MESSAGE_ID,
    description: 'Bot WhatsApp profesional untuk pembuatan stiker statis, animated sticker, dan sound sticker dari TikTok, video, gambar, dan audio.',
    footer: 'STICKER SOUND BOT · Ketik !menu untuk bantuan',
    infoText: 'Bot pembuat stiker & sound sticker otomatis berbasis Node.js, FFmpeg, Sharp, dan Baileys.',
    language: 'id',
    communicationStyle: 'friendly',
    soundStickersEnabled: appConfig.soundStickersEnabled,
    soundStickerAllowFallback: appConfig.soundStickerAllowFallback,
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
    soundStickerAllowFallback: Boolean(row.sound_sticker_allow_fallback),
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
        info_text, language, communication_style, sound_stickers_enabled,
        sound_sticker_allow_fallback, maintenance_mode, retention_days, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      def.soundStickerAllowFallback ? 1 : 0,
      def.maintenanceMode ? 1 : 0,
      def.retentionDays,
      def.updatedAt
    );
    return def;
  }
  return mapRowToConfig(row);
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
    soundStickerAllowFallback:
      typeof patch.soundStickerAllowFallback === 'boolean'
        ? patch.soundStickerAllowFallback
        : current.soundStickerAllowFallback,
    maintenanceMode:
      typeof patch.maintenanceMode === 'boolean' ? patch.maintenanceMode : current.maintenanceMode,
    retentionDays:
      typeof patch.retentionDays === 'number' && patch.retentionDays >= 1 && patch.retentionDays <= 365
        ? Math.floor(patch.retentionDays)
        : current.retentionDays,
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
      sound_sticker_allow_fallback = ?,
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
    next.soundStickerAllowFallback ? 1 : 0,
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
