import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../config';
import { getDb } from '../db/database';
import { isLidJid, isPnJid, lookupMappingInDb, persistPnLidMapping } from '../bot/senderIdentity';
import { normalizeJid, normalizePhone } from './adminService';
import type {
  AudioSourceMode,
  CropMode,
  InputType,
  JobStatus,
  OutputType,
  QualityPreset,
  SoundFavoriteRecord,
  StickerJobRecord,
  StickerUserSettings,
  UserRecord,
  VideoAudioBehavior,
} from '../../shared/types';

function mapUserRow(r: Record<string, unknown>): UserRecord {
  return {
    id: String(r.id),
    jid: String(r.jid),
    phone: String(r.phone),
    pushName: r.push_name ? String(r.push_name) : null,
    firstSeen: String(r.first_seen),
    lastSeen: String(r.last_seen),
    totalUsage: Number(r.total_usage) || 0,
    successfulJobs: Number(r.successful_jobs) || 0,
    failedJobs: Number(r.failed_jobs) || 0,
    soundStickerCount: Number(r.sound_sticker_count) || 0,
    animatedStickerCount: Number(r.animated_sticker_count) || 0,
    staticStickerCount: Number(r.static_sticker_count) || 0,
    tiktokCount: Number(r.tiktok_count) || 0,
    videoCount: Number(r.video_count) || 0,
    imageCount: Number(r.image_count) || 0,
    audioCount: Number(r.audio_count) || 0,
    announcementOptIn: Boolean(r.announcement_opt_in),
    welcomeSent: Boolean(r.welcome_sent),
    status: r.status === 'BLOCKED' ? 'BLOCKED' : 'ACTIVE',
  };
}

function mapJobRow(r: Record<string, unknown>): StickerJobRecord {
  const retryMediaPath = r.retry_media_path ? String(r.retry_media_path) : null;
  const canRetry = Boolean(r.status === 'FAILED' && retryMediaPath && fs.existsSync(retryMediaPath));
  return {
    jobId: String(r.job_id),
    sessionId: r.session_id ? String(r.session_id) : null,
    userId: String(r.user_id),
    userPhone: r.user_phone ? String(r.user_phone) : undefined,
    userPushName: r.user_push_name ? String(r.user_push_name) : null,
    inputType: r.input_type as InputType,
    sourceType: String(r.source_type),
    sourcePlatform: r.source_platform ? String(r.source_platform) : null,
    outputType: r.output_type as OutputType,
    audioMode: (r.audio_mode as AudioSourceMode) || 'none',
    soundEnabled: Boolean(r.sound_enabled),
    soundMode: (r.sound_mode as StickerJobRecord['soundMode']) || 'none',
    inputFileSize: r.input_file_size != null ? Number(r.input_file_size) : null,
    outputFileSize: r.output_file_size != null ? Number(r.output_file_size) : null,
    dimensions: r.dimensions ? String(r.dimensions) : null,
    durationSeconds: r.duration_seconds != null ? Number(r.duration_seconds) : null,
    audioInfo: r.audio_info ? String(r.audio_info) : null,
    processingTimeMs: r.processing_time_ms != null ? Number(r.processing_time_ms) : null,
    status: r.status as JobStatus,
    errorCode: r.error_code ? String(r.error_code) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
    previewPath: r.preview_path ? String(r.preview_path) : null,
    canRetry,
    trimRange: r.trim_range ? String(r.trim_range) : null,
    cropMode: r.crop_mode ? (String(r.crop_mode) as CropMode) : null,
    qualityPreset: r.quality_preset ? (String(r.quality_preset) as QualityPreset) : null,
    createdAt: String(r.created_at),
    completedAt: r.completed_at ? String(r.completed_at) : null,
  };
}

export function upsertUserInteraction(params: {
  jid: string;
  pnJid?: string | null;
  lidJid?: string | null;
  phone?: string | null;
  pushName?: string | null;
  incrementUsage?: boolean;
}): { user: UserRecord; isNew: boolean } {
  const db = getDb();
  const normRaw = normalizeJid(params.jid);
  const dbMapped = normRaw ? lookupMappingInDb(normRaw) : { pnJid: null, lidJid: null };
  const pnJid = params.pnJid ? normalizeJid(params.pnJid) : isPnJid(normRaw) ? normRaw : dbMapped.pnJid;
  const lidJid = params.lidJid ? normalizeJid(params.lidJid) : isLidJid(normRaw) ? normRaw : dbMapped.lidJid;

  if (pnJid && lidJid) {
    persistPnLidMapping(pnJid, lidJid);
  }

  const canonicalJid = pnJid || normRaw || lidJid;
  const resolvedPhone =
    params.phone ||
    (pnJid ? normalizePhone(pnJid) : '') ||
    (!isLidJid(normRaw) ? normalizePhone(normRaw) : '');
  const now = new Date().toISOString();

  const candidateJids = Array.from(new Set([canonicalJid, normRaw, pnJid, lidJid].filter(Boolean) as string[]));
  let existing: Record<string, unknown> | undefined;
  for (const cand of candidateJids) {
    existing = db.prepare('SELECT * FROM users WHERE jid = ? LIMIT 1').get(cand) as Record<string, unknown> | undefined;
    if (existing) break;
  }
  if (!existing && resolvedPhone) {
    existing = db.prepare('SELECT * FROM users WHERE phone = ? LIMIT 1').get(resolvedPhone) as
      | Record<string, unknown>
      | undefined;
  }

  if (!existing) {
    const id = `USR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    db.prepare(`
      INSERT INTO users (
        id, jid, phone, push_name, first_seen, last_seen,
        total_usage, announcement_opt_in, welcome_sent, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 'ACTIVE')
    `).run(
      id,
      canonicalJid,
      resolvedPhone || '',
      params.pushName?.trim() || null,
      now,
      now,
      params.incrementUsage ? 1 : 0
    );

    db.prepare(`
      INSERT OR IGNORE INTO sticker_user_settings (user_id, preferred_quality, preferred_crop, announcement_opt_in, updated_at)
      VALUES (?, 'BALANCED', 'FIT', 1, ?)
    `).run(id, now);

    const created = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown>;
    return { user: mapUserRow(created), isNew: true };
  }

  // Upgrade stored JID/phone cleanly if previously LID-only and now PN is resolved (and unused)
  let nextJid = String(existing.jid);
  if (pnJid && nextJid !== pnJid) {
    const conflict = db.prepare('SELECT id FROM users WHERE jid = ? AND id != ? LIMIT 1').get(pnJid, String(existing.id));
    if (!conflict) {
      nextJid = pnJid;
    }
  }
  const nextPhone = String(existing.phone || '') || resolvedPhone || '';

  db.prepare(`
    UPDATE users SET
      jid = ?,
      phone = ?,
      last_seen = ?,
      push_name = COALESCE(NULLIF(?, ''), push_name),
      total_usage = total_usage + ?
    WHERE id = ?
  `).run(nextJid, nextPhone, now, params.pushName?.trim() || '', params.incrementUsage ? 1 : 0, String(existing.id));

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(String(existing.id)) as Record<string, unknown>;
  return { user: mapUserRow(updated), isNew: false };
}

export function markWelcomeSent(userId: string): void {
  const db = getDb();
  db.prepare('UPDATE users SET welcome_sent = 1 WHERE id = ?').run(userId);
}

export function setAnnouncementOptIn(jidOrPhone: string, optIn: boolean): boolean {
  const db = getDb();
  const normJid = normalizeJid(jidOrPhone);
  const mapped = normJid ? lookupMappingInDb(normJid) : { pnJid: null, lidJid: null };
  const phone = isLidJid(jidOrPhone) ? (mapped.pnJid ? normalizePhone(mapped.pnJid) : '') : normalizePhone(jidOrPhone);
  const candidates = Array.from(new Set([normJid, mapped.pnJid, mapped.lidJid].filter(Boolean) as string[]));

  let user: { id: string } | undefined;
  for (const cand of candidates) {
    user = db.prepare('SELECT id FROM users WHERE jid = ? LIMIT 1').get(cand) as { id: string } | undefined;
    if (user) break;
  }
  if (!user && phone) {
    user = db.prepare('SELECT id FROM users WHERE phone = ? LIMIT 1').get(phone) as { id: string } | undefined;
  }
  if (!user) return false;
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET announcement_opt_in = ? WHERE id = ?').run(optIn ? 1 : 0, user.id);
  db.prepare(`
    INSERT INTO sticker_user_settings (user_id, preferred_quality, preferred_crop, announcement_opt_in, updated_at)
    VALUES (?, 'BALANCED', 'FIT', ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET announcement_opt_in = excluded.announcement_opt_in, updated_at = excluded.updated_at
  `).run(user.id, optIn ? 1 : 0, now);
  return true;
}

export function getStickerUserSettings(userId: string): StickerUserSettings {
  const db = getDb();
  const row = db.prepare('SELECT * FROM sticker_user_settings WHERE user_id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    const userRow = db.prepare('SELECT announcement_opt_in FROM users WHERE id = ?').get(userId) as
      | { announcement_opt_in: number }
      | undefined;
    const now = new Date().toISOString();
    const optIn = userRow ? Boolean(userRow.announcement_opt_in) : true;
    db.prepare(`
      INSERT OR IGNORE INTO sticker_user_settings (
        user_id, preferred_quality, preferred_crop, default_sticker_mode, default_audio_mode,
        default_volume_percent, default_normalize, default_loop_audio, announcement_opt_in, updated_at
      ) VALUES (?, 'BALANCED', 'AUTO', 'ask', 'original', 100, 0, 0, ?, ?)
    `).run(userId, optIn ? 1 : 0, now);
    return {
      userId,
      preferredQuality: 'BALANCED',
      preferredCrop: 'AUTO',
      defaultStickerMode: 'ask',
      defaultAudioMode: 'original',
      defaultVolumePercent: 100,
      defaultNormalize: false,
      defaultLoopAudio: false,
      announcementOptIn: optIn,
      updatedAt: now,
    };
  }
  const rawCrop = String(row.preferred_crop || '').toUpperCase();
  const preferredCrop: CropMode =
    rawCrop === 'FIT' || rawCrop === 'FILL' || rawCrop === 'CENTER' || rawCrop === 'CIRCULAR' || rawCrop === 'AUTO'
      ? (rawCrop as CropMode)
      : 'AUTO';
  const rawStickerMode = String(row.default_sticker_mode || 'ask');
  const defaultStickerMode: StickerUserSettings['defaultStickerMode'] =
    rawStickerMode === 'static_sticker' || rawStickerMode === 'sound_sticker' ? rawStickerMode : 'ask';
  const rawAudioMode = String(row.default_audio_mode || 'original');
  const defaultAudioMode: VideoAudioBehavior =
    rawAudioMode === 'replace' || rawAudioMode === 'loop_original' || rawAudioMode === 'mix' || rawAudioMode === 'mute'
      ? rawAudioMode
      : 'original';

  return {
    userId: String(row.user_id),
    preferredQuality:
      row.preferred_quality === 'SMALL' || row.preferred_quality === 'HIGH' ? row.preferred_quality : 'BALANCED',
    preferredCrop,
    defaultStickerMode,
    defaultAudioMode,
    defaultVolumePercent:
      row.default_volume_percent != null
        ? Math.min(300, Math.max(20, Number(row.default_volume_percent)))
        : 100,
    defaultNormalize: Boolean(row.default_normalize),
    defaultLoopAudio: Boolean(row.default_loop_audio),
    announcementOptIn: Boolean(row.announcement_opt_in),
    updatedAt: String(row.updated_at),
  };
}

export function updateStickerUserSettings(
  userId: string,
  patch: Partial<
    Pick<
      StickerUserSettings,
      | 'preferredQuality'
      | 'preferredCrop'
      | 'defaultStickerMode'
      | 'defaultAudioMode'
      | 'defaultVolumePercent'
      | 'defaultNormalize'
      | 'defaultLoopAudio'
      | 'announcementOptIn'
    >
  >
): StickerUserSettings {
  const current = getStickerUserSettings(userId);
  const next: StickerUserSettings = {
    userId,
    preferredQuality: patch.preferredQuality || current.preferredQuality,
    preferredCrop: patch.preferredCrop || current.preferredCrop,
    defaultStickerMode: patch.defaultStickerMode || current.defaultStickerMode,
    defaultAudioMode: patch.defaultAudioMode || current.defaultAudioMode,
    defaultVolumePercent:
      typeof patch.defaultVolumePercent === 'number'
        ? Math.min(300, Math.max(20, Math.round(patch.defaultVolumePercent)))
        : current.defaultVolumePercent,
    defaultNormalize:
      typeof patch.defaultNormalize === 'boolean' ? patch.defaultNormalize : current.defaultNormalize,
    defaultLoopAudio:
      typeof patch.defaultLoopAudio === 'boolean' ? patch.defaultLoopAudio : current.defaultLoopAudio,
    announcementOptIn:
      typeof patch.announcementOptIn === 'boolean' ? patch.announcementOptIn : current.announcementOptIn,
    updatedAt: new Date().toISOString(),
  };

  const db = getDb();
  db.prepare(`
    INSERT INTO sticker_user_settings (
      user_id, preferred_quality, preferred_crop, default_sticker_mode, default_audio_mode,
      default_volume_percent, default_normalize, default_loop_audio, announcement_opt_in, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      preferred_quality = excluded.preferred_quality,
      preferred_crop = excluded.preferred_crop,
      default_sticker_mode = excluded.default_sticker_mode,
      default_audio_mode = excluded.default_audio_mode,
      default_volume_percent = excluded.default_volume_percent,
      default_normalize = excluded.default_normalize,
      default_loop_audio = excluded.default_loop_audio,
      announcement_opt_in = excluded.announcement_opt_in,
      updated_at = excluded.updated_at
  `).run(
    userId,
    next.preferredQuality,
    next.preferredCrop,
    next.defaultStickerMode,
    next.defaultAudioMode,
    next.defaultVolumePercent,
    next.defaultNormalize ? 1 : 0,
    next.defaultLoopAudio ? 1 : 0,
    next.announcementOptIn ? 1 : 0,
    next.updatedAt
  );

  if (typeof patch.announcementOptIn === 'boolean') {
    db.prepare('UPDATE users SET announcement_opt_in = ? WHERE id = ?').run(next.announcementOptIn ? 1 : 0, userId);
  }
  return next;
}

function mapFavoriteRow(r: Record<string, unknown>): SoundFavoriteRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    name: String(r.name),
    filePath: String(r.file_path),
    durationSeconds: Number(r.duration_seconds) || 0,
    sizeBytes: Number(r.size_bytes) || 0,
    createdAt: String(r.created_at),
  };
}

export function saveSoundFavorite(params: {
  userId: string;
  name: string;
  opusBuffer: Buffer;
  durationSeconds: number;
}): { ok: true; favorite: SoundFavoriteRecord } | { ok: false; error: string } {
  const db = getDb();
  const existingCount = (
    db.prepare('SELECT COUNT(*) as cnt FROM sound_favorites WHERE user_id = ?').get(params.userId) as { cnt: number }
  ).cnt;
  if (existingCount >= appConfig.maxFavoritesPerUser) {
    return {
      ok: false,
      error: `Batas maksimum Sound Favorite per pengguna (${appConfig.maxFavoritesPerUser}) sudah tercapai. Hapus dulu dengan *sounddelete <id/nama>*.`,
    };
  }

  const favId = `FAV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const cleanName = params.name.trim().slice(0, 48) || `Sound ${existingCount + 1}`;
  const favDir = path.resolve(appConfig.favoritesDir);
  fs.mkdirSync(favDir, { recursive: true });
  const filename = `${params.userId.replace(/[^a-zA-Z0-9_-]/g, '_')}_${favId}.ogg`;
  const targetPath = path.resolve(favDir, filename);
  if (!targetPath.startsWith(favDir + path.sep)) {
    return { ok: false, error: 'Path Sound Favorite tidak valid.' };
  }

  fs.writeFileSync(targetPath, params.opusBuffer);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO sound_favorites (id, user_id, name, file_path, duration_seconds, size_bytes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(favId, params.userId, cleanName, targetPath, params.durationSeconds, params.opusBuffer.length, now);

  const row = db.prepare('SELECT * FROM sound_favorites WHERE id = ?').get(favId) as Record<string, unknown>;
  return { ok: true, favorite: mapFavoriteRow(row) };
}

export function listSoundFavorites(userId: string): SoundFavoriteRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM sound_favorites WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId) as Array<Record<string, unknown>>;
  return rows.map(mapFavoriteRow);
}

export function getSoundFavoriteByIdentifier(userId: string, identifier: string): SoundFavoriteRecord | null {
  const favs = listSoundFavorites(userId);
  const clean = identifier.trim();
  if (!clean) return null;
  const idx = Number.parseInt(clean, 10);
  if (Number.isFinite(idx) && String(idx) === clean && idx >= 1 && idx <= favs.length) {
    return favs[idx - 1];
  }
  const lower = clean.toLowerCase();
  return (
    favs.find((f) => f.id.toLowerCase() === lower || f.name.toLowerCase() === lower) ||
    favs.find((f) => f.name.toLowerCase().includes(lower)) ||
    null
  );
}

export function deleteSoundFavorite(userId: string, identifier: string): SoundFavoriteRecord | null {
  const found = getSoundFavoriteByIdentifier(userId, identifier);
  if (!found) return null;
  const db = getDb();
  db.prepare('DELETE FROM sound_favorites WHERE id = ? AND user_id = ?').run(found.id, userId);
  try {
    const favDir = path.resolve(appConfig.favoritesDir);
    const resolved = path.resolve(found.filePath);
    if (resolved.startsWith(favDir + path.sep) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch {
    // Ignore file delete error
  }
  return found;
}

export function countAllSoundFavorites(): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) as cnt FROM sound_favorites').get() as { cnt: number };
  return row.cnt || 0;
}

export function getUserByIdentifier(identifier: string): UserRecord | null {
  const db = getDb();
  const phone = normalizePhone(identifier);
  const normJid = normalizeJid(identifier);
  const row = db
    .prepare('SELECT * FROM users WHERE id = ? OR jid = ? OR phone = ? LIMIT 1')
    .get(identifier.trim(), normJid, phone) as Record<string, unknown> | undefined;
  return row ? mapUserRow(row) : null;
}

export function listUsers(params: {
  search?: string;
  filter?: 'all' | 'active' | 'new' | 'opted_in' | 'blocked';
  sort?: 'last_seen' | 'first_seen' | 'total_usage' | 'successful_jobs';
  order?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}): { users: UserRecord[]; total: number; page: number; pageSize: number } {
  const db = getDb();
  const page = Math.max(1, params.page || 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 20));
  const offset = (page - 1) * pageSize;

  const conditions: string[] = [];
  const bindParams: Array<string | number> = [];

  if (params.search?.trim()) {
    const q = `%${params.search.trim()}%`;
    conditions.push('(phone LIKE ? OR push_name LIKE ? OR id LIKE ?)');
    bindParams.push(q, q, q);
  }

  const now = Date.now();
  const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();

  if (params.filter === 'active') {
    conditions.push("last_seen >= ? AND status = 'ACTIVE'");
    bindParams.push(sevenDaysAgo);
  } else if (params.filter === 'new') {
    conditions.push('first_seen >= ?');
    bindParams.push(oneDayAgo);
  } else if (params.filter === 'opted_in') {
    conditions.push('announcement_opt_in = 1');
  } else if (params.filter === 'blocked') {
    conditions.push("status = 'BLOCKED'");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortMap: Record<string, string> = {
    last_seen: 'last_seen',
    first_seen: 'first_seen',
    total_usage: 'total_usage',
    successful_jobs: 'successful_jobs',
  };
  const sortCol = sortMap[params.sort || 'last_seen'] || 'last_seen';
  const orderDir = params.order === 'asc' ? 'ASC' : 'DESC';

  const countRow = db
    .prepare(`SELECT COUNT(*) as total FROM users ${whereClause}`)
    .get(...bindParams) as { total: number };

  const rows = db
    .prepare(`SELECT * FROM users ${whereClause} ORDER BY ${sortCol} ${orderDir} LIMIT ? OFFSET ?`)
    .all(...bindParams, pageSize, offset) as Array<Record<string, unknown>>;

  return {
    users: rows.map(mapUserRow),
    total: countRow.total,
    page,
    pageSize,
  };
}

export function deleteUserAndData(userId: string): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM users WHERE id = ? OR phone = ?').run(userId, normalizePhone(userId));
  return res.changes > 0;
}

export function createStickerJob(params: {
  sessionId?: string | null;
  userId: string;
  inputType: InputType;
  sourceType: string;
  sourcePlatform?: string | null;
  outputType: OutputType;
  audioMode?: AudioSourceMode;
  soundEnabled: boolean;
  inputFileSize?: number | null;
  status?: JobStatus;
  trimRange?: string | null;
  cropMode?: CropMode | null;
  qualityPreset?: QualityPreset | null;
  retryMediaPath?: string | null;
  retryAudioPath?: string | null;
  mediaHash?: string | null;
}): StickerJobRecord {
  const db = getDb();
  const jobId = `JOB-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const initialStatus: JobStatus = params.status || 'PROCESSING';
  const sourcePlatform = params.sourcePlatform || (params.inputType === 'tiktok' ? 'tiktok' : 'whatsapp');
  const audioMode: AudioSourceMode = params.audioMode || (params.soundEnabled ? 'original' : 'none');

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO sticker_jobs (
        job_id, session_id, user_id, input_type, source_type, source_platform, output_type,
        audio_mode, sound_enabled, sound_mode, input_file_size, status,
        retry_media_path, retry_audio_path, trim_range, crop_mode, quality_preset, media_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'none', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      jobId,
      params.sessionId ?? null,
      params.userId,
      params.inputType,
      params.sourceType,
      sourcePlatform,
      params.outputType,
      audioMode,
      params.soundEnabled ? 1 : 0,
      params.inputFileSize ?? null,
      initialStatus,
      params.retryMediaPath ?? null,
      params.retryAudioPath ?? null,
      params.trimRange ?? null,
      params.cropMode ?? null,
      params.qualityPreset ?? null,
      params.mediaHash ?? null,
      now
    );

    db.prepare(`
      INSERT INTO media_jobs (
        job_id, session_id, user_id, input_type, source_platform, output_type,
        audio_mode, processing_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      jobId,
      params.sessionId ?? null,
      params.userId,
      params.inputType,
      sourcePlatform,
      params.outputType,
      audioMode,
      initialStatus,
      now
    );

    const col =
      params.inputType === 'tiktok'
        ? 'tiktok_count'
        : params.inputType === 'video' || params.inputType === 'video_audio'
          ? 'video_count'
          : params.inputType === 'image' || params.inputType === 'image_audio'
            ? 'image_count'
            : 'audio_count';
    db.prepare(`UPDATE users SET ${col} = ${col} + 1 WHERE id = ?`).run(params.userId);
  });

  tx();

  const row = db.prepare('SELECT * FROM sticker_jobs WHERE job_id = ?').get(jobId) as Record<string, unknown>;
  return mapJobRow(row);
}

export function updateJobStageStatus(jobId: string, status: JobStatus): void {
  const db = getDb();
  db.prepare('UPDATE sticker_jobs SET status = ? WHERE job_id = ?').run(status, jobId);
  db.prepare('UPDATE media_jobs SET processing_status = ? WHERE job_id = ?').run(status, jobId);
}

export function attachRetryMediaToJob(jobId: string, retryMediaPath: string | null, retryAudioPath?: string | null): void {
  const db = getDb();
  db.prepare('UPDATE sticker_jobs SET retry_media_path = ?, retry_audio_path = ? WHERE job_id = ?').run(
    retryMediaPath,
    retryAudioPath ?? null,
    jobId
  );
}

export function completeStickerJob(params: {
  jobId: string;
  status: JobStatus;
  outputType?: OutputType;
  audioMode?: AudioSourceMode;
  soundMode?: StickerJobRecord['soundMode'];
  outputFileSize?: number | null;
  dimensions?: string | null;
  durationSeconds?: number | null;
  audioInfo?: string | null;
  processingTimeMs: number;
  errorCode?: string | null;
  errorMessage?: string | null;
  previewPath?: string | null;
}): void {
  const db = getDb();
  const existing = db.prepare('SELECT user_id, output_type, audio_mode FROM sticker_jobs WHERE job_id = ?').get(params.jobId) as
    | { user_id: string; output_type: OutputType; audio_mode: AudioSourceMode }
    | undefined;
  if (!existing) return;

  const finalOutput = params.outputType || existing.output_type;
  const finalAudioMode = params.audioMode || existing.audio_mode || 'none';
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE sticker_jobs SET
        status = ?,
        output_type = ?,
        audio_mode = ?,
        sound_mode = COALESCE(?, sound_mode),
        output_file_size = ?,
        dimensions = ?,
        duration_seconds = ?,
        audio_info = ?,
        processing_time_ms = ?,
        error_code = ?,
        error_message = ?,
        preview_path = ?,
        completed_at = ?
      WHERE job_id = ?
    `).run(
      params.status,
      finalOutput,
      finalAudioMode,
      params.soundMode ?? null,
      params.outputFileSize ?? null,
      params.dimensions ?? null,
      params.durationSeconds ?? null,
      params.audioInfo ?? null,
      params.processingTimeMs,
      params.errorCode ?? null,
      params.errorMessage ?? null,
      params.previewPath ?? null,
      now,
      params.jobId
    );

    db.prepare(`
      UPDATE media_jobs SET
        output_type = ?,
        audio_mode = ?,
        processing_status = ?,
        processing_duration = ?,
        error_code = ?,
        completed_at = ?
      WHERE job_id = ?
    `).run(
      finalOutput,
      finalAudioMode,
      params.status,
      params.processingTimeMs,
      params.errorCode ?? null,
      now,
      params.jobId
    );

    if (params.status === 'SUCCESS') {
      const typeCol =
        finalOutput === 'sound_sticker'
          ? 'sound_sticker_count'
          : finalOutput === 'animated_sticker' || finalOutput === 'fallback_sticker_audio'
            ? 'animated_sticker_count'
            : 'static_sticker_count';
      db.prepare(`UPDATE users SET successful_jobs = successful_jobs + 1, ${typeCol} = ${typeCol} + 1 WHERE id = ?`).run(
        existing.user_id
      );
    } else if (params.status === 'FAILED') {
      db.prepare('UPDATE users SET failed_jobs = failed_jobs + 1 WHERE id = ?').run(existing.user_id);
    }
  });

  tx();
}

export function listStickerJobs(params: {
  userId?: string;
  search?: string;
  status?: JobStatus | 'ALL';
  inputType?: string;
  limit?: number;
  offset?: number;
}): StickerJobRecord[] {
  const db = getDb();
  const limit = Math.min(200, Math.max(1, params.limit || 50));
  const offset = Math.max(0, params.offset || 0);

  const conds: string[] = [];
  const binds: Array<string | number> = [];

  if (params.userId) {
    conds.push('j.user_id = ?');
    binds.push(params.userId);
  }
  if (params.status && params.status !== 'ALL') {
    conds.push('j.status = ?');
    binds.push(params.status);
  }
  if (params.inputType && params.inputType !== 'ALL') {
    conds.push('j.input_type = ?');
    binds.push(params.inputType);
  }
  if (params.search?.trim()) {
    const q = `%${params.search.trim()}%`;
    conds.push('(j.job_id LIKE ? OR u.phone LIKE ? OR u.push_name LIKE ? OR j.source_platform LIKE ?)');
    binds.push(q, q, q, q);
  }

  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT j.*, u.phone as user_phone, u.push_name as user_push_name
      FROM sticker_jobs j
      LEFT JOIN users u ON j.user_id = u.id
      ${where}
      ORDER BY j.created_at DESC
      LIMIT ? OFFSET ?
    `)
    .all(...binds, limit, offset) as Array<Record<string, unknown>>;
  return rows.map(mapJobRow);
}

export function getStickerJobById(jobId: string): StickerJobRecord | null {
  const db = getDb();
  const row = db
    .prepare(`
      SELECT j.*, u.phone as user_phone, u.push_name as user_push_name
      FROM sticker_jobs j
      LEFT JOIN users u ON j.user_id = u.id
      WHERE j.job_id = ?
    `)
    .get(jobId) as Record<string, unknown> | undefined;
  return row ? mapJobRow(row) : null;
}

export function getRetryableFailedJobForUser(userId: string): {
  job: StickerJobRecord;
  retryMediaPath: string;
  retryAudioPath: string | null;
} | null {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT j.*, u.phone as user_phone, u.push_name as user_push_name
      FROM sticker_jobs j
      LEFT JOIN users u ON j.user_id = u.id
      WHERE j.user_id = ? AND j.status = 'FAILED' AND j.retry_media_path IS NOT NULL
      ORDER BY j.created_at DESC
      LIMIT 5
    `)
    .all(userId) as Array<Record<string, unknown>>;

  for (const r of rows) {
    const mediaPath = String(r.retry_media_path || '');
    if (mediaPath && fs.existsSync(mediaPath)) {
      const audioPath = r.retry_audio_path ? String(r.retry_audio_path) : null;
      return {
        job: mapJobRow(r),
        retryMediaPath: mediaPath,
        retryAudioPath: audioPath && fs.existsSync(audioPath) ? audioPath : null,
      };
    }
  }
  return null;
}

export function cancelActiveJobById(jobId: string): boolean {
  const db = getDb();
  const now = new Date().toISOString();
  const res = db
    .prepare(
      "UPDATE sticker_jobs SET status = 'CANCELLED', completed_at = ? WHERE job_id = ? AND status IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')"
    )
    .run(now, jobId);
  db.prepare(
    "UPDATE media_jobs SET processing_status = 'CANCELLED', completed_at = ? WHERE job_id = ? AND processing_status IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')"
  ).run(now, jobId);
  return res.changes > 0;
}

export function countActiveJobsForUser(userId: string): number {
  const db = getDb();
  const row = db
    .prepare(
      "SELECT COUNT(*) as cnt FROM sticker_jobs WHERE user_id = ? AND status IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')"
    )
    .get(userId) as { cnt: number };
  return row.cnt || 0;
}

export function countTotalQueuedOrActiveJobs(): number {
  const db = getDb();
  const row = db
    .prepare("SELECT COUNT(*) as cnt FROM sticker_jobs WHERE status IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')")
    .get() as { cnt: number };
  return row.cnt || 0;
}

export function getUserStatistics(): {
  totalUsers: number;
  activeToday: number;
  activeWeek: number;
  newToday: number;
  newMonth: number;
  totalUsage: number;
  totalSuccess: number;
  totalFailed: number;
  topMediaType: string;
  peakHour: string;
} {
  const db = getDb();
  const now = Date.now();
  const dayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const monthAgo = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();

  const summary = db
    .prepare(`
      SELECT
        COUNT(*) as totalUsers,
        SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) as activeToday,
        SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) as activeWeek,
        SUM(CASE WHEN first_seen >= ? THEN 1 ELSE 0 END) as newToday,
        SUM(CASE WHEN first_seen >= ? THEN 1 ELSE 0 END) as newMonth,
        COALESCE(SUM(total_usage), 0) as totalUsage,
        COALESCE(SUM(successful_jobs), 0) as totalSuccess,
        COALESCE(SUM(failed_jobs), 0) as totalFailed
      FROM users
    `)
    .get(dayAgo, weekAgo, dayAgo, monthAgo) as Record<string, number>;

  const topMedia = db
    .prepare('SELECT input_type, COUNT(*) as cnt FROM sticker_jobs GROUP BY input_type ORDER BY cnt DESC LIMIT 1')
    .get() as { input_type: string; cnt: number } | undefined;

  const peakHourRow = db
    .prepare("SELECT strftime('%H', created_at) as hr, COUNT(*) as cnt FROM sticker_jobs GROUP BY hr ORDER BY cnt DESC LIMIT 1")
    .get() as { hr: string; cnt: number } | undefined;

  return {
    totalUsers: summary.totalUsers || 0,
    activeToday: summary.activeToday || 0,
    activeWeek: summary.activeWeek || 0,
    newToday: summary.newToday || 0,
    newMonth: summary.newMonth || 0,
    totalUsage: summary.totalUsage || 0,
    totalSuccess: summary.totalSuccess || 0,
    totalFailed: summary.totalFailed || 0,
    topMediaType: topMedia?.input_type || 'Belum ada data',
    peakHour: peakHourRow?.hr ? `${peakHourRow.hr}:00 UTC` : 'Belum ada data',
  };
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function exportUsersCsv(): string {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM users ORDER BY last_seen DESC').all() as Array<Record<string, unknown>>;
  const headers = [
    'ID',
    'Phone',
    'PushName',
    'FirstSeen',
    'LastSeen',
    'TotalUsage',
    'SuccessfulJobs',
    'FailedJobs',
    'SoundStickers',
    'AnimatedStickers',
    'StaticStickers',
    'AnnouncementOptIn',
    'Status',
  ];
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.id,
        r.phone,
        r.push_name || '',
        r.first_seen,
        r.last_seen,
        r.total_usage,
        r.successful_jobs,
        r.failed_jobs,
        r.sound_sticker_count,
        r.animated_sticker_count,
        r.static_sticker_count,
        r.announcement_opt_in ? 'OPT_IN' : 'OPT_OUT',
        r.status,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}

export function findRecentDuplicateMediaJobOrSession(params: {
  userId: string;
  mediaHash: string;
  windowMs?: number;
}): { jobId?: string; sessionId?: string; createdAt: string } | null {
  if (!params.mediaHash) return null;
  const db = getDb();
  const cutoffIso = new Date(Date.now() - (params.windowMs ?? 20_000)).toISOString();

  const activeSession = db
    .prepare(`
      SELECT session_id, created_at FROM media_sessions
      WHERE user_id = ? AND media_hash = ? AND created_at >= ?
        AND session_state IN ('MEDIA_RECEIVED', 'AWAITING_MEDIA_CHOICE', 'QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')
      ORDER BY created_at DESC LIMIT 1
    `)
    .get(params.userId, params.mediaHash, cutoffIso) as { session_id: string; created_at: string } | undefined;

  if (activeSession) {
    return { sessionId: activeSession.session_id, createdAt: activeSession.created_at };
  }

  const activeOrRecentJob = db
    .prepare(`
      SELECT job_id, created_at FROM sticker_jobs
      WHERE user_id = ? AND media_hash = ? AND created_at >= ?
        AND status IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')
      ORDER BY created_at DESC LIMIT 1
    `)
    .get(params.userId, params.mediaHash, cutoffIso) as { job_id: string; created_at: string } | undefined;

  if (activeOrRecentJob) {
    return { jobId: activeOrRecentJob.job_id, createdAt: activeOrRecentJob.created_at };
  }

  return null;
}

export function getProcessingHealthMetrics(): {
  averageDurationMs: number;
  failedJobs24h: number;
  stuckJobsCount: number;
  lastSuccessAt: string | null;
} {
  const db = getDb();
  const dayAgoIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const stuckCutoffIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  const avgRow = db
    .prepare("SELECT AVG(processing_time_ms) as avgMs FROM sticker_jobs WHERE status = 'SUCCESS' AND processing_time_ms IS NOT NULL")
    .get() as { avgMs: number | null };

  const failedRow = db
    .prepare("SELECT COUNT(*) as cnt FROM sticker_jobs WHERE status = 'FAILED' AND created_at >= ?")
    .get(dayAgoIso) as { cnt: number };

  const stuckRow = db
    .prepare("SELECT COUNT(*) as cnt FROM sticker_jobs WHERE status IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING') AND created_at <= ?")
    .get(stuckCutoffIso) as { cnt: number };

  const lastOkRow = db
    .prepare("SELECT completed_at FROM sticker_jobs WHERE status = 'SUCCESS' ORDER BY completed_at DESC LIMIT 1")
    .get() as { completed_at: string | null } | undefined;

  return {
    averageDurationMs: Math.round(avgRow?.avgMs || 0),
    failedJobs24h: failedRow?.cnt || 0,
    stuckJobsCount: stuckRow?.cnt || 0,
    lastSuccessAt: lastOkRow?.completed_at || null,
  };
}

export function getStudioJobMetrics(): {
  imagePlusSoundTotal: number;
  imagePlusSoundSuccess: number;
  videoPlusSoundTotal: number;
  nativeSoundStickerSuccess: number;
  failedJobsTotal: number;
  averageProcessingMs: number;
} {
  const db = getDb();
  const row = db
    .prepare(`
      SELECT
        SUM(CASE WHEN input_type = 'image_audio' THEN 1 ELSE 0 END) as imgTotal,
        SUM(CASE WHEN input_type = 'image_audio' AND status = 'SUCCESS' THEN 1 ELSE 0 END) as imgSuccess,
        SUM(CASE WHEN input_type IN ('video', 'video_audio', 'tiktok') AND sound_enabled = 1 THEN 1 ELSE 0 END) as vidTotal,
        SUM(CASE WHEN sound_mode = 'native_field_134' AND status = 'SUCCESS' THEN 1 ELSE 0 END) as nativeSuccess,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) as failedTotal,
        AVG(CASE WHEN status = 'SUCCESS' THEN processing_time_ms ELSE NULL END) as avgMs
      FROM sticker_jobs
    `)
    .get() as Record<string, number | null>;

  return {
    imagePlusSoundTotal: row?.imgTotal || 0,
    imagePlusSoundSuccess: row?.imgSuccess || 0,
    videoPlusSoundTotal: row?.vidTotal || 0,
    nativeSoundStickerSuccess: row?.nativeSuccess || 0,
    failedJobsTotal: row?.failedTotal || 0,
    averageProcessingMs: Math.round(row?.avgMs || 0),
  };
}

