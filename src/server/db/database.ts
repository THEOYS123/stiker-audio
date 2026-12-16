import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { appConfig } from '../config';
import { logger } from '../logger';

let dbInstance: Database.Database | null = null;

export function getDbPath(): string {
  return path.join(appConfig.dataDir, 'bot.db');
}

export function getDb(): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  initializeSchema(db);
  dbInstance = db;
  logger.info({ dbPath }, 'SQLite database initialized');
  return db;
}

function ensureColumn(db: Database.Database, tableName: string, columnName: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

let queryErrorCount = 0;

export function recordDbQueryError(): void {
  queryErrorCount += 1;
}

export function getDbQueryErrorCount(): number {
  return queryErrorCount;
}

function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      jid TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL,
      push_name TEXT,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      total_usage INTEGER NOT NULL DEFAULT 0,
      successful_jobs INTEGER NOT NULL DEFAULT 0,
      failed_jobs INTEGER NOT NULL DEFAULT 0,
      sound_sticker_count INTEGER NOT NULL DEFAULT 0,
      animated_sticker_count INTEGER NOT NULL DEFAULT 0,
      static_sticker_count INTEGER NOT NULL DEFAULT 0,
      tiktok_count INTEGER NOT NULL DEFAULT 0,
      video_count INTEGER NOT NULL DEFAULT 0,
      image_count INTEGER NOT NULL DEFAULT 0,
      audio_count INTEGER NOT NULL DEFAULT 0,
      announcement_opt_in INTEGER NOT NULL DEFAULT 1,
      welcome_sent INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ACTIVE'
    );
    CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);
    CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen);

    CREATE TABLE IF NOT EXISTS admins (
      id TEXT PRIMARY KEY,
      jid TEXT NOT NULL UNIQUE,
      pn_jid TEXT,
      lid_jid TEXT,
      alias_identity TEXT,
      last_resolved_at TEXT,
      phone TEXT NOT NULL,
      push_name TEXT,
      role TEXT NOT NULL CHECK(role IN ('OWNER', 'ADMIN')),
      permissions TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_admins_phone ON admins(phone);

    CREATE TABLE IF NOT EXISTS pn_lid_mappings (
      pn_jid TEXT NOT NULL,
      lid_jid TEXT NOT NULL,
      phone TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (pn_jid, lid_jid)
    );
    CREATE INDEX IF NOT EXISTS idx_pn_lid_pn ON pn_lid_mappings(pn_jid);
    CREATE INDEX IF NOT EXISTS idx_pn_lid_lid ON pn_lid_mappings(lid_jid);
    CREATE INDEX IF NOT EXISTS idx_pn_lid_phone ON pn_lid_mappings(phone);

    CREATE TABLE IF NOT EXISTS sticker_jobs (
      job_id TEXT PRIMARY KEY,
      session_id TEXT,
      user_id TEXT NOT NULL,
      input_type TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_platform TEXT,
      output_type TEXT NOT NULL,
      audio_mode TEXT DEFAULT 'none',
      sound_enabled INTEGER NOT NULL DEFAULT 0,
      sound_mode TEXT NOT NULL DEFAULT 'none',
      input_file_size INTEGER,
      output_file_size INTEGER,
      dimensions TEXT,
      duration_seconds REAL,
      audio_info TEXT,
      processing_time_ms INTEGER,
      status TEXT NOT NULL,
      error_code TEXT,
      error_message TEXT,
      preview_path TEXT,
      retry_media_path TEXT,
      retry_audio_path TEXT,
      trim_range TEXT,
      crop_mode TEXT,
      quality_preset TEXT,
      media_hash TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_user ON sticker_jobs(user_id);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON sticker_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_jobs_created ON sticker_jobs(created_at);

    CREATE TABLE IF NOT EXISTS media_sessions (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      chat_jid TEXT NOT NULL,
      original_message_id TEXT,
      prompt_message_id TEXT,
      input_media_type TEXT NOT NULL,
      source_platform TEXT NOT NULL DEFAULT 'whatsapp',
      source_url TEXT,
      session_state TEXT NOT NULL,
      selected_mode TEXT,
      media_path TEXT,
      audio_path TEXT,
      audio_source TEXT NOT NULL DEFAULT 'none',
      replacement_enabled INTEGER NOT NULL DEFAULT 0,
      has_original_audio INTEGER NOT NULL DEFAULT 0,
      trim_start REAL,
      trim_end REAL,
      crop_mode TEXT NOT NULL DEFAULT 'AUTO',
      quality_preset TEXT NOT NULL DEFAULT 'BALANCED',
      studio_step TEXT,
      audio_edit_settings_json TEXT,
      video_audio_behavior TEXT,
      batch_items_json TEXT,
      job_id TEXT,
      media_size INTEGER,
      duration_seconds REAL,
      media_hash TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user_chat ON media_sessions(user_jid, chat_jid, session_state);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON media_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_orig_msg ON media_sessions(original_message_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_prompt_msg ON media_sessions(prompt_message_id);

    CREATE TABLE IF NOT EXISTS media_jobs (
      job_id TEXT PRIMARY KEY,
      session_id TEXT,
      user_id TEXT NOT NULL,
      input_type TEXT NOT NULL,
      source_platform TEXT NOT NULL,
      output_type TEXT NOT NULL,
      audio_mode TEXT NOT NULL DEFAULT 'none',
      processing_status TEXT NOT NULL,
      processing_duration INTEGER,
      error_code TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_media_jobs_user ON media_jobs(user_id);
    CREATE INDEX IF NOT EXISTS idx_media_jobs_status ON media_jobs(processing_status);

    CREATE TABLE IF NOT EXISTS provider_status (
      provider TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      capability TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      supported_features TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      last_checked TEXT,
      last_success TEXT,
      last_error TEXT,
      success_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sticker_user_settings (
      user_id TEXT PRIMARY KEY,
      preferred_quality TEXT NOT NULL DEFAULT 'BALANCED',
      preferred_crop TEXT NOT NULL DEFAULT 'FIT',
      default_sticker_mode TEXT NOT NULL DEFAULT 'ask',
      default_audio_mode TEXT NOT NULL DEFAULT 'original',
      default_volume_percent INTEGER NOT NULL DEFAULT 100,
      default_normalize INTEGER NOT NULL DEFAULT 0,
      default_loop_audio INTEGER NOT NULL DEFAULT 0,
      announcement_opt_in INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sound_favorites (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      duration_seconds REAL NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sound_favorites_user ON sound_favorites(user_id, created_at);

    CREATE TABLE IF NOT EXISTS native_engine_telemetry (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_success_at TEXT,
      last_success_job_id TEXT,
      last_failure_at TEXT,
      last_failure_reason TEXT,
      last_failure_job_id TEXT,
      last_test_at TEXT,
      last_test_ok INTEGER,
      last_test_details TEXT
    );

    CREATE TABLE IF NOT EXISTS update_history (
      id TEXT PRIMARY KEY,
      previous_baileys_version TEXT NOT NULL,
      target_baileys_version TEXT NOT NULL,
      previous_app_version TEXT NOT NULL,
      target_app_version TEXT NOT NULL,
      update_type TEXT NOT NULL,
      changelog TEXT,
      test_status TEXT NOT NULL,
      deployment_status TEXT NOT NULL,
      final_result TEXT NOT NULL,
      rollback_from_version TEXT,
      rollback_reason TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_update_history_created ON update_history(created_at);

    CREATE TABLE IF NOT EXISTS system_update_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      current_baileys_version TEXT NOT NULL DEFAULT '7.0.0',
      latest_baileys_version TEXT,
      update_available INTEGER NOT NULL DEFAULT 0,
      update_tier TEXT NOT NULL DEFAULT 'NONE',
      update_status TEXT NOT NULL DEFAULT 'IDLE',
      last_update_check TEXT,
      last_successful_deploy TEXT,
      last_failure_reason TEXT,
      wa_web_version TEXT,
      wa_web_source TEXT,
      wa_web_fetched_at TEXT,
      last_known_working_wa_version TEXT,
      last_known_working_wa_at TEXT,
      compatibility_status TEXT NOT NULL DEFAULT 'UNKNOWN',
      compatibility_note TEXT
    );

    CREATE TABLE IF NOT EXISTS health_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      component TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      notified_owner INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_health_alerts_created ON health_alerts(created_at);

    CREATE TABLE IF NOT EXISTS broadcasts (
      broadcast_id TEXT PRIMARY KEY,
      message TEXT NOT NULL,
      created_by TEXT NOT NULL,
      total_recipients INTEGER NOT NULL DEFAULT 0,
      successful INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS broadcast_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      broadcast_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      jid TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      attempts INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(broadcast_id, phone),
      FOREIGN KEY (broadcast_id) REFERENCES broadcasts(broadcast_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_br_status ON broadcast_recipients(broadcast_id, status);

    CREATE TABLE IF NOT EXISTS bug_reports (
      bug_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      reporter_phone TEXT NOT NULL,
      reporter_name TEXT,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      related_job_id TEXT,
      diagnostic_summary TEXT,
      status TEXT NOT NULL DEFAULT 'NEW',
      admin_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_bugs_status ON bug_reports(status);

    CREATE TABLE IF NOT EXISTS bot_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      bot_name TEXT NOT NULL,
      welcome_title TEXT NOT NULL,
      welcome_message TEXT NOT NULL,
      description TEXT NOT NULL,
      footer TEXT NOT NULL,
      info_text TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'id',
      communication_style TEXT NOT NULL DEFAULT 'friendly',
      personality TEXT NOT NULL DEFAULT 'casual_id',
      reply_style TEXT NOT NULL DEFAULT 'natural',
      emoji_level TEXT NOT NULL DEFAULT 'low',
      response_length TEXT NOT NULL DEFAULT 'short',
      sound_stickers_enabled INTEGER NOT NULL DEFAULT 1,
      sound_sticker_native_only INTEGER NOT NULL DEFAULT 1,
      sound_sticker_allow_fallback INTEGER NOT NULL DEFAULT 0,
      media_confirmation_enabled INTEGER NOT NULL DEFAULT 1,
      default_video_mode TEXT NOT NULL DEFAULT 'sound_sticker_original',
      default_image_mode TEXT NOT NULL DEFAULT 'static_sticker',
      session_ttl_seconds INTEGER NOT NULL DEFAULT 900,
      max_video_size_mb INTEGER NOT NULL DEFAULT 50,
      max_image_size_mb INTEGER NOT NULL DEFAULT 15,
      max_audio_size_mb INTEGER NOT NULL DEFAULT 15,
      max_sticker_duration INTEGER NOT NULL DEFAULT 10,
      max_concurrent_jobs_per_user INTEGER NOT NULL DEFAULT 2,
      cooldown_seconds INTEGER NOT NULL DEFAULT 3,
      max_queue_size INTEGER NOT NULL DEFAULT 20,
      default_crop_mode TEXT NOT NULL DEFAULT 'FIT',
      default_quality_preset TEXT NOT NULL DEFAULT 'BALANCED',
      maintenance_mode INTEGER NOT NULL DEFAULT 0,
      retention_days INTEGER NOT NULL DEFAULT 14,
      baileys_auto_update_enabled INTEGER NOT NULL DEFAULT 1,
      baileys_update_channel TEXT NOT NULL DEFAULT 'stable',
      baileys_auto_update_mode TEXT NOT NULL DEFAULT 'patch',
      baileys_auto_deploy INTEGER NOT NULL DEFAULT 1,
      baileys_update_check_interval_hours INTEGER NOT NULL DEFAULT 24,
      baileys_staging_required INTEGER NOT NULL DEFAULT 1,
      baileys_auto_rollback INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_jid TEXT NOT NULL,
      actor_phone TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      result TEXT NOT NULL,
      details TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

    CREATE TABLE IF NOT EXISTS dashboard_auth (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Safe idempotent v1.1.x -> v1.2.0 -> v1.2.5 migrations for pre-existing tables
  ensureColumn(db, 'bot_config', 'sound_sticker_allow_fallback', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'bot_config', 'sound_sticker_native_only', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'bot_config', 'media_confirmation_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'bot_config', 'default_video_mode', "TEXT NOT NULL DEFAULT 'sound_sticker_original'");
  ensureColumn(db, 'bot_config', 'default_image_mode', "TEXT NOT NULL DEFAULT 'static_sticker'");
  ensureColumn(db, 'bot_config', 'session_ttl_seconds', `INTEGER NOT NULL DEFAULT ${appConfig.sessionTtlSeconds}`);
  ensureColumn(db, 'bot_config', 'max_video_size_mb', `INTEGER NOT NULL DEFAULT ${appConfig.maxVideoSizeMb}`);
  ensureColumn(db, 'bot_config', 'max_image_size_mb', `INTEGER NOT NULL DEFAULT ${appConfig.maxImageSizeMb}`);
  ensureColumn(db, 'bot_config', 'max_audio_size_mb', `INTEGER NOT NULL DEFAULT ${appConfig.maxAudioSizeMb}`);
  ensureColumn(db, 'bot_config', 'max_sticker_duration', `INTEGER NOT NULL DEFAULT ${appConfig.soundStickerAudioMaxSeconds}`);
  ensureColumn(
    db,
    'bot_config',
    'max_concurrent_jobs_per_user',
    `INTEGER NOT NULL DEFAULT ${appConfig.maxConcurrentJobsPerUser}`
  );
  ensureColumn(db, 'bot_config', 'cooldown_seconds', `INTEGER NOT NULL DEFAULT ${appConfig.cooldownSeconds}`);
  ensureColumn(db, 'bot_config', 'max_queue_size', `INTEGER NOT NULL DEFAULT ${appConfig.maxQueueSize}`);
  ensureColumn(db, 'bot_config', 'default_crop_mode', "TEXT NOT NULL DEFAULT 'FIT'");
  ensureColumn(db, 'bot_config', 'default_quality_preset', "TEXT NOT NULL DEFAULT 'BALANCED'");

  // v1.2.5 Bot conversation & Baileys auto-update columns
  ensureColumn(db, 'bot_config', 'personality', "TEXT NOT NULL DEFAULT 'casual_id'");
  ensureColumn(db, 'bot_config', 'reply_style', "TEXT NOT NULL DEFAULT 'natural'");
  ensureColumn(db, 'bot_config', 'emoji_level', "TEXT NOT NULL DEFAULT 'low'");
  ensureColumn(db, 'bot_config', 'response_length', "TEXT NOT NULL DEFAULT 'short'");
  ensureColumn(db, 'bot_config', 'baileys_auto_update_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'bot_config', 'baileys_update_channel', "TEXT NOT NULL DEFAULT 'stable'");
  ensureColumn(db, 'bot_config', 'baileys_auto_update_mode', "TEXT NOT NULL DEFAULT 'patch'");
  ensureColumn(db, 'bot_config', 'baileys_auto_deploy', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'bot_config', 'baileys_update_check_interval_hours', 'INTEGER NOT NULL DEFAULT 24');
  ensureColumn(db, 'bot_config', 'baileys_staging_required', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'bot_config', 'baileys_auto_rollback', 'INTEGER NOT NULL DEFAULT 1');

  // v1.2.5 Admin PN/LID rich identity columns + backfill without touching existing admins
  ensureColumn(db, 'admins', 'pn_jid', 'TEXT');
  ensureColumn(db, 'admins', 'lid_jid', 'TEXT');
  ensureColumn(db, 'admins', 'alias_identity', 'TEXT');
  ensureColumn(db, 'admins', 'last_resolved_at', 'TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_admins_pn_jid ON admins(pn_jid);
    CREATE INDEX IF NOT EXISTS idx_admins_lid_jid ON admins(lid_jid);
    UPDATE admins SET pn_jid = jid WHERE pn_jid IS NULL AND jid LIKE '%@s.whatsapp.net';
    UPDATE admins SET lid_jid = jid WHERE lid_jid IS NULL AND jid LIKE '%@lid';
  `);

  // v1.2.5 Startinfo migration: NULL -> TRUE (1), strictly preserving explicit FALSE (0) opt-outs
  db.exec(`
    UPDATE users SET announcement_opt_in = 1 WHERE announcement_opt_in IS NULL;
    UPDATE sticker_user_settings SET announcement_opt_in = 1 WHERE announcement_opt_in IS NULL;
  `);

  ensureColumn(db, 'sticker_jobs', 'session_id', 'TEXT');
  ensureColumn(db, 'sticker_jobs', 'source_platform', 'TEXT');
  ensureColumn(db, 'sticker_jobs', 'audio_mode', "TEXT DEFAULT 'none'");
  ensureColumn(db, 'sticker_jobs', 'retry_media_path', 'TEXT');
  ensureColumn(db, 'sticker_jobs', 'retry_audio_path', 'TEXT');
  ensureColumn(db, 'sticker_jobs', 'trim_range', 'TEXT');
  ensureColumn(db, 'sticker_jobs', 'crop_mode', 'TEXT');
  ensureColumn(db, 'sticker_jobs', 'quality_preset', 'TEXT');
  ensureColumn(db, 'sticker_jobs', 'media_hash', 'TEXT');
  ensureColumn(db, 'media_sessions', 'media_hash', 'TEXT');

  // v1.2.8 Studio, Audio Edit, Batch & Favorite columns (safe idempotent migrations)
  ensureColumn(db, 'media_sessions', 'studio_step', 'TEXT');
  ensureColumn(db, 'media_sessions', 'audio_edit_settings_json', 'TEXT');
  ensureColumn(db, 'media_sessions', 'video_audio_behavior', 'TEXT');
  ensureColumn(db, 'media_sessions', 'batch_items_json', 'TEXT');

  ensureColumn(db, 'bot_config', 'studio_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'bot_config', 'default_audio_volume', 'INTEGER NOT NULL DEFAULT 100');
  ensureColumn(db, 'bot_config', 'default_audio_normalize', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'bot_config', 'default_audio_loop', 'INTEGER NOT NULL DEFAULT 0');

  ensureColumn(db, 'sticker_user_settings', 'default_sticker_mode', "TEXT NOT NULL DEFAULT 'ask'");
  ensureColumn(db, 'sticker_user_settings', 'default_audio_mode', "TEXT NOT NULL DEFAULT 'original'");
  ensureColumn(db, 'sticker_user_settings', 'default_volume_percent', 'INTEGER NOT NULL DEFAULT 100');
  ensureColumn(db, 'sticker_user_settings', 'default_normalize', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'sticker_user_settings', 'default_loop_audio', 'INTEGER NOT NULL DEFAULT 0');

  // Ensure singleton telemetry & update state rows exist
  db.prepare(`INSERT OR IGNORE INTO native_engine_telemetry (id) VALUES (1)`).run();
  db.prepare(
    `INSERT OR IGNORE INTO system_update_state (id, current_baileys_version, update_status, compatibility_status) VALUES (1, '7.0.0', 'IDLE', 'UNKNOWN')`
  ).run();
  db.prepare(
    `UPDATE bot_config SET footer = 'STICKER SOUND BOT v1.2.8 · Ketik menu untuk bantuan' WHERE id = 1 AND (footer = 'STICKER SOUND BOT v1.2.0 · Ketik menu untuk bantuan' OR footer = 'STICKER SOUND BOT v1.2.5 · Ketik menu untuk bantuan')`
  ).run();
  db.prepare(
    `UPDATE bot_config SET description = 'Ultimate Sound Sticker Studio v1.2.8 — stiker statis, animated sticker, Image + Sound Studio, Smart Audio Editor, multi-platform URL, dan native sound sticker.' WHERE id = 1 AND (description LIKE 'Bot WhatsApp profesional v1.2.0%' OR description LIKE 'Bot WhatsApp v1.2.5%')`
  ).run();
}

export async function createDatabaseBackup(): Promise<{ filename: string; path: string; sizeBytes: number }> {
  const db = getDb();
  const backupDir = path.join(appConfig.dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `sticker-bot-backup-${stamp}.db`;
  const destPath = path.join(backupDir, filename);
  await db.backup(destPath);
  const stat = fs.statSync(destPath);
  return { filename, path: destPath, sizeBytes: stat.size };
}

export function getStorageStats(): { dataDir: string; writable: boolean; dbSizeBytes: number } {
  let writable = false;
  try {
    fs.accessSync(appConfig.dataDir, fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  let dbSizeBytes = 0;
  try {
    const dbPath = getDbPath();
    if (fs.existsSync(dbPath)) {
      dbSizeBytes = fs.statSync(dbPath).size;
    }
  } catch {
    dbSizeBytes = 0;
  }
  return {
    dataDir: appConfig.dataDir,
    writable,
    dbSizeBytes,
  };
}

function safeUnlinkConfined(filePath: string | null | undefined, allowedDirs: string[]): boolean {
  if (!filePath) return false;
  const resolved = path.resolve(filePath);
  const allowed = allowedDirs.some((dir) => resolved.startsWith(path.resolve(dir) + path.sep));
  if (!allowed || !fs.existsSync(resolved)) return false;
  try {
    fs.unlinkSync(resolved);
    return true;
  } catch {
    return false;
  }
}

export function runRetentionCleanup(retentionDays: number): { deletedJobs: number; deletedPreviews: number } {
  const db = getDb();
  const cutoff = new Date(Date.now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000).toISOString();
  const oldJobs = db
    .prepare(
      'SELECT preview_path, retry_media_path, retry_audio_path FROM sticker_jobs WHERE created_at < ?'
    )
    .all(cutoff) as Array<{
    preview_path: string | null;
    retry_media_path: string | null;
    retry_audio_path: string | null;
  }>;

  let deletedPreviews = 0;
  const resolvedPreviewBase = path.resolve(appConfig.stickerPreviewDir);
  for (const row of oldJobs) {
    if (row.preview_path) {
      const full = path.resolve(appConfig.stickerPreviewDir, path.basename(row.preview_path));
      if (full.startsWith(resolvedPreviewBase + path.sep) && fs.existsSync(full)) {
        try {
          fs.unlinkSync(full);
          deletedPreviews++;
        } catch {
          // Ignore cleanup race
        }
      }
    }
    safeUnlinkConfined(row.retry_media_path, [appConfig.retryMediaDir, appConfig.tempDir]);
    safeUnlinkConfined(row.retry_audio_path, [appConfig.retryMediaDir, appConfig.tempDir]);
  }

  // Clean up old terminal media_sessions beyond retention
  const oldSessions = db
    .prepare(
      "SELECT media_path, audio_path FROM media_sessions WHERE updated_at < ? AND session_state IN ('COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED')"
    )
    .all(cutoff) as Array<{ media_path: string | null; audio_path: string | null }>;
  for (const s of oldSessions) {
    safeUnlinkConfined(s.media_path, [appConfig.tempDir, appConfig.retryMediaDir]);
    safeUnlinkConfined(s.audio_path, [appConfig.tempDir, appConfig.retryMediaDir]);
  }
  db.prepare(
    "DELETE FROM media_sessions WHERE updated_at < ? AND session_state IN ('COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED')"
  ).run(cutoff);

  db.prepare('DELETE FROM media_jobs WHERE created_at < ?').run(cutoff);
  const res = db.prepare('DELETE FROM sticker_jobs WHERE created_at < ?').run(cutoff);
  return { deletedJobs: res.changes, deletedPreviews };
}
