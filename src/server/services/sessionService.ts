import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../config';
import { getDb } from '../db/database';
import type {
  AudioEditSettings,
  AudioSourceMode,
  BatchItem,
  CropMode,
  MediaSessionRecord,
  QualityPreset,
  SessionInputMediaType,
  SessionSelectedMode,
  SessionState,
  StudioStep,
  VideoAudioBehavior,
} from '../../shared/types';
import { getBotConfig } from './configService';
import { lookupMappingInDb } from '../bot/senderIdentity';

// Lightweight in-memory stages for non-media admin/bug flows + backward compatibility
export type SessionStage =
  | 'AWAITING_AUDIO_FOR_VIDEO'
  | 'AWAITING_AUDIO_FOR_IMAGE'
  | 'AWAITING_BUG_DESCRIPTION'
  | 'AWAITING_BROADCAST_CONFIRM'
  | 'AWAITING_ADMIN_REMOVE_CONFIRM'
  | 'PROCESSING';

export interface UserSession {
  key: string;
  userJid: string;
  chatJid: string;
  stage: SessionStage;
  promptMessageId?: string;
  mediaPath?: string;
  mediaSize?: number;
  mediaMime?: string;
  payload?: Record<string, string>;
  createdAt: number;
  expiresAt: number;
  abortController?: AbortController;
}

export const DEFAULT_AUDIO_EDIT_SETTINGS: AudioEditSettings = {
  trimStart: null,
  trimEnd: null,
  loopToFit: false,
  volumePercent: 100,
  normalize: false,
  fadeInSeconds: 0,
  fadeOutSeconds: 0,
};

export const ACTIVE_MEDIA_STATES: SessionState[] = [
  'MEDIA_RECEIVED',
  'AWAITING_MEDIA_CHOICE',
  'AWAITING_AUDIO',
  'AWAITING_FINAL_CONFIRMATION',
  'STUDIO_IMAGE_CHOICE',
  'STUDIO_SOURCE_CHOICE',
  'STUDIO_AWAITING_MEDIA',
  'STUDIO_AUDIO_EDIT',
  'STUDIO_PREVIEW',
  'BATCH_COLLECTING',
  'QUEUED',
  'PROCESSING',
  'UPLOADING',
  'SENDING',
];

const WAITING_EXPIRABLE_STATES: SessionState[] = [
  'MEDIA_RECEIVED',
  'AWAITING_MEDIA_CHOICE',
  'AWAITING_AUDIO',
  'AWAITING_FINAL_CONFIRMATION',
  'STUDIO_IMAGE_CHOICE',
  'STUDIO_SOURCE_CHOICE',
  'STUDIO_AWAITING_MEDIA',
  'STUDIO_AUDIO_EDIT',
  'STUDIO_PREVIEW',
  'BATCH_COLLECTING',
];

const WAITING_SQL_PLACEHOLDERS = WAITING_EXPIRABLE_STATES.map((s) => `'${s}'`).join(', ');
const ACTIVE_SQL_PLACEHOLDERS = ACTIVE_MEDIA_STATES.map((s) => `'${s}'`).join(', ');

function parseAudioEditJson(raw: unknown): AudioEditSettings {
  if (!raw || typeof raw !== 'string') {
    return { ...DEFAULT_AUDIO_EDIT_SETTINGS };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AudioEditSettings>;
    return {
      trimStart: typeof parsed.trimStart === 'number' && Number.isFinite(parsed.trimStart) ? parsed.trimStart : null,
      trimEnd: typeof parsed.trimEnd === 'number' && Number.isFinite(parsed.trimEnd) ? parsed.trimEnd : null,
      loopToFit: Boolean(parsed.loopToFit),
      volumePercent:
        typeof parsed.volumePercent === 'number' && Number.isFinite(parsed.volumePercent)
          ? Math.min(300, Math.max(20, parsed.volumePercent))
          : 100,
      normalize: Boolean(parsed.normalize),
      fadeInSeconds:
        typeof parsed.fadeInSeconds === 'number' && Number.isFinite(parsed.fadeInSeconds)
          ? Math.min(3, Math.max(0, parsed.fadeInSeconds))
          : 0,
      fadeOutSeconds:
        typeof parsed.fadeOutSeconds === 'number' && Number.isFinite(parsed.fadeOutSeconds)
          ? Math.min(3, Math.max(0, parsed.fadeOutSeconds))
          : 0,
    };
  } catch {
    return { ...DEFAULT_AUDIO_EDIT_SETTINGS };
  }
}

function parseBatchItemsJson(raw: unknown): BatchItem[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BatchItem =>
        Boolean(item) && typeof item.mediaPath === 'string' && typeof item.index === 'number'
    );
  } catch {
    return [];
  }
}

function parseCropModeSafe(raw: unknown): CropMode {
  const val = String(raw || '').toUpperCase();
  if (val === 'FIT' || val === 'FILL' || val === 'CENTER' || val === 'CIRCULAR' || val === 'AUTO') {
    return val;
  }
  return 'AUTO';
}

function mapSessionRow(r: Record<string, unknown>): MediaSessionRecord {
  const audioEditSettings = parseAudioEditJson(r.audio_edit_settings_json);
  return {
    sessionId: String(r.session_id),
    userId: String(r.user_id),
    userJid: String(r.user_jid),
    chatJid: String(r.chat_jid),
    userPhone: r.user_phone ? String(r.user_phone) : undefined,
    userPushName: r.user_push_name ? String(r.user_push_name) : null,
    originalMessageId: r.original_message_id ? String(r.original_message_id) : null,
    promptMessageId: r.prompt_message_id ? String(r.prompt_message_id) : null,
    inputMediaType: r.input_media_type as SessionInputMediaType,
    sourcePlatform: String(r.source_platform || 'whatsapp'),
    sourceUrl: r.source_url ? String(r.source_url) : null,
    sessionState: r.session_state as SessionState,
    selectedMode: r.selected_mode ? (String(r.selected_mode) as SessionSelectedMode) : null,
    studioStep: r.studio_step ? (String(r.studio_step) as StudioStep) : null,
    audioEditSettings,
    videoAudioBehavior: r.video_audio_behavior ? (String(r.video_audio_behavior) as VideoAudioBehavior) : null,
    batchItems: parseBatchItemsJson(r.batch_items_json),
    mediaPath: r.media_path ? String(r.media_path) : null,
    audioPath: r.audio_path ? String(r.audio_path) : null,
    audioSource: (r.audio_source as AudioSourceMode) || 'none',
    replacementEnabled: Boolean(r.replacement_enabled),
    hasOriginalAudio: Boolean(r.has_original_audio),
    trimStart: r.trim_start != null ? Number(r.trim_start) : audioEditSettings.trimStart,
    trimEnd: r.trim_end != null ? Number(r.trim_end) : audioEditSettings.trimEnd,
    cropMode: parseCropModeSafe(r.crop_mode),
    qualityPreset: (r.quality_preset as QualityPreset) || 'BALANCED',
    jobId: r.job_id ? String(r.job_id) : null,
    mediaSize: r.media_size != null ? Number(r.media_size) : null,
    durationSeconds: r.duration_seconds != null ? Number(r.duration_seconds) : null,
    createdAt: String(r.created_at),
    expiresAt: String(r.expires_at),
    updatedAt: String(r.updated_at),
  };
}

class SessionManager {
  // In-memory dialog sessions (bug report, broadcast confirm, admin confirm, legacy callers)
  private dialogSessions = new Map<string, UserSession>();
  // In-memory abort handles keyed by sessionId for active FFmpeg/download work
  private abortControllers = new Map<string, AbortController>();
  private cleanupTimer: NodeJS.Timeout | null = null;
  private recovered = false;

  constructor() {
    this.cleanupTimer = setInterval(() => this.pruneExpired(), 30_000);
    this.cleanupTimer.unref();
  }

  private buildKey(userJid: string, chatJid: string): string {
    return `${chatJid}::${userJid}`;
  }

  private safeRemoveFile(filePath?: string | null): void {
    if (!filePath) return;
    const resolvedTarget = path.resolve(filePath);
    const allowedRoots = [path.resolve(appConfig.tempDir), path.resolve(appConfig.dataDir)];
    const isAllowed = allowedRoots.some((root) => resolvedTarget.startsWith(root + path.sep));
    const isFavorite = resolvedTarget.startsWith(path.resolve(appConfig.favoritesDir) + path.sep);
    if (isAllowed && !isFavorite && fs.existsSync(resolvedTarget)) {
      try {
        fs.unlinkSync(resolvedTarget);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  private cleanupSessionTempFiles(row: {
    media_path?: string | null;
    audio_path?: string | null;
    batch_items_json?: unknown;
  }): void {
    this.safeRemoveFile(row.media_path);
    this.safeRemoveFile(row.audio_path);
    for (const item of parseBatchItemsJson(row.batch_items_json)) {
      this.safeRemoveFile(item.mediaPath);
    }
  }

  /**
   * Ensures persistent sessions survive server restarts cleanly:
   * - Active mid-flight jobs interrupted by a crash/redeploy become FAILED
   * - Active waiting sessions (including Studio & Batch) whose TTL hasn't expired remain valid
   */
  recoverSessionsOnStartup(): { recovered: number; expired: number; interrupted: number } {
    const db = getDb();
    const nowIso = new Date().toISOString();

    const interruptedRes = db
      .prepare(
        "UPDATE media_sessions SET session_state = 'FAILED', updated_at = ? WHERE session_state IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')"
      )
      .run(nowIso);

    const overdue = db
      .prepare(
        `SELECT session_id, media_path, audio_path, batch_items_json FROM media_sessions WHERE expires_at <= ? AND session_state IN (${WAITING_SQL_PLACEHOLDERS})`
      )
      .all(nowIso) as Array<{
      session_id: string;
      media_path: string | null;
      audio_path: string | null;
      batch_items_json: string | null;
    }>;

    for (const row of overdue) {
      this.cleanupSessionTempFiles(row);
      db.prepare("UPDATE media_sessions SET session_state = 'EXPIRED', updated_at = ? WHERE session_id = ?").run(
        nowIso,
        row.session_id
      );
    }

    const waiting = db
      .prepare(
        `SELECT session_id, media_path, session_state FROM media_sessions WHERE session_state IN (${WAITING_SQL_PLACEHOLDERS})`
      )
      .all() as Array<{ session_id: string; media_path: string | null; session_state: SessionState }>;

    let validCount = 0;
    let missingFiles = 0;
    for (const row of waiting) {
      const requiresExistingMedia =
        row.session_state !== 'STUDIO_IMAGE_CHOICE' && row.session_state !== 'BATCH_COLLECTING';
      if (requiresExistingMedia && row.media_path && !fs.existsSync(row.media_path)) {
        db.prepare("UPDATE media_sessions SET session_state = 'EXPIRED', updated_at = ? WHERE session_id = ?").run(
          nowIso,
          row.session_id
        );
        missingFiles++;
      } else {
        validCount++;
      }
    }

    this.recovered = true;
    return {
      recovered: validCount,
      expired: overdue.length + missingFiles,
      interrupted: interruptedRes.changes,
    };
  }

  private ensureRecovered(): void {
    if (!this.recovered) {
      this.recoverSessionsOnStartup();
    }
  }

  // ---- Persistent v1.2.x / v1.2.8 Media & Studio Sessions ----

  createMediaSession(params: {
    userId: string;
    userJid: string;
    chatJid: string;
    originalMessageId?: string | null;
    promptMessageId?: string | null;
    inputMediaType: SessionInputMediaType;
    sourcePlatform?: string;
    sourceUrl?: string | null;
    sessionState: SessionState;
    selectedMode?: SessionSelectedMode | null;
    studioStep?: StudioStep;
    audioEditSettings?: Partial<AudioEditSettings>;
    videoAudioBehavior?: VideoAudioBehavior | null;
    batchItems?: BatchItem[];
    mediaPath: string | null;
    hasOriginalAudio?: boolean;
    cropMode?: CropMode;
    qualityPreset?: QualityPreset;
    mediaSize?: number | null;
    durationSeconds?: number | null;
    mediaHash?: string | null;
    ttlSeconds?: number;
  }): MediaSessionRecord {
    this.ensureRecovered();
    const db = getDb();
    const cfg = getBotConfig();
    const ttl = params.ttlSeconds ?? cfg.sessionTtlSeconds ?? appConfig.sessionTtlSeconds;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(nowMs + ttl * 1000).toISOString();
    const sessionId = `SES-${nowMs.toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const initialAudioEdit: AudioEditSettings = {
      ...DEFAULT_AUDIO_EDIT_SETTINGS,
      volumePercent: cfg.defaultAudioVolume ?? 100,
      normalize: cfg.defaultAudioNormalize ?? false,
      loopToFit: cfg.defaultAudioLoop ?? false,
      ...(params.audioEditSettings || {}),
    };

    db.prepare(`
      INSERT INTO media_sessions (
        session_id, user_id, user_jid, chat_jid, original_message_id, prompt_message_id,
        input_media_type, source_platform, source_url, session_state, selected_mode,
        studio_step, audio_edit_settings_json, video_audio_behavior, batch_items_json,
        media_path, audio_path, audio_source, replacement_enabled, has_original_audio,
        crop_mode, quality_preset, media_size, duration_seconds, media_hash, created_at, expires_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'none', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      params.userId,
      params.userJid,
      params.chatJid,
      params.originalMessageId ?? null,
      params.promptMessageId ?? null,
      params.inputMediaType,
      params.sourcePlatform || 'whatsapp',
      params.sourceUrl ?? null,
      params.sessionState,
      params.selectedMode ?? null,
      params.studioStep ?? null,
      JSON.stringify(initialAudioEdit),
      params.videoAudioBehavior ?? null,
      JSON.stringify(params.batchItems || []),
      params.mediaPath ?? null,
      params.hasOriginalAudio ? 1 : 0,
      params.cropMode || cfg.defaultCropMode || 'AUTO',
      params.qualityPreset || cfg.defaultQualityPreset || 'BALANCED',
      params.mediaSize ?? null,
      params.durationSeconds ?? null,
      params.mediaHash ?? null,
      nowIso,
      expiresIso,
      nowIso
    );

    return this.getMediaSessionById(sessionId)!;
  }

  getMediaSessionById(sessionId: string): MediaSessionRecord | null {
    this.ensureRecovered();
    const db = getDb();
    const row = db
      .prepare(`
        SELECT s.*, u.phone as user_phone, u.push_name as user_push_name
        FROM media_sessions s
        LEFT JOIN users u ON s.user_id = u.id
        WHERE s.session_id = ?
      `)
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? mapSessionRow(row) : null;
  }

  registerAbortController(sessionId: string, controller: AbortController): void {
    this.abortControllers.set(sessionId, controller);
  }

  clearAbortController(sessionId: string): void {
    this.abortControllers.delete(sessionId);
  }

  updateMediaSession(
    sessionId: string,
    patch: Partial<{
      originalMessageId: string | null;
      promptMessageId: string | null;
      inputMediaType: SessionInputMediaType;
      sourcePlatform: string;
      sourceUrl: string | null;
      sessionState: SessionState;
      selectedMode: SessionSelectedMode | null;
      studioStep: StudioStep;
      audioEditSettings: AudioEditSettings;
      videoAudioBehavior: VideoAudioBehavior | null;
      batchItems: BatchItem[];
      mediaPath: string | null;
      audioPath: string | null;
      audioSource: AudioSourceMode;
      replacementEnabled: boolean;
      hasOriginalAudio: boolean;
      trimStart: number | null;
      trimEnd: number | null;
      cropMode: CropMode;
      qualityPreset: QualityPreset;
      mediaSize: number | null;
      durationSeconds: number | null;
      jobId: string | null;
      refreshTtl: boolean;
    }>
  ): MediaSessionRecord | null {
    this.ensureRecovered();
    const existing = this.getMediaSessionById(sessionId);
    if (!existing) return null;

    const db = getDb();
    const cfg = getBotConfig();
    const nowIso = new Date().toISOString();
    const nextExpiresAt = patch.refreshTtl
      ? new Date(Date.now() + (cfg.sessionTtlSeconds || appConfig.sessionTtlSeconds) * 1000).toISOString()
      : existing.expiresAt;

    const nextTrimStart = patch.trimStart !== undefined ? patch.trimStart : existing.trimStart;
    const nextTrimEnd = patch.trimEnd !== undefined ? patch.trimEnd : existing.trimEnd;
    const nextAudioEdit: AudioEditSettings = patch.audioEditSettings
      ? {
          ...patch.audioEditSettings,
          trimStart: patch.trimStart !== undefined ? patch.trimStart : patch.audioEditSettings.trimStart,
          trimEnd: patch.trimEnd !== undefined ? patch.trimEnd : patch.audioEditSettings.trimEnd,
        }
      : {
          ...existing.audioEditSettings,
          trimStart: nextTrimStart,
          trimEnd: nextTrimEnd,
        };

    db.prepare(`
      UPDATE media_sessions SET
        original_message_id = ?,
        prompt_message_id = ?,
        input_media_type = ?,
        source_platform = ?,
        source_url = ?,
        session_state = ?,
        selected_mode = ?,
        studio_step = ?,
        audio_edit_settings_json = ?,
        video_audio_behavior = ?,
        batch_items_json = ?,
        media_path = ?,
        audio_path = ?,
        audio_source = ?,
        replacement_enabled = ?,
        has_original_audio = ?,
        trim_start = ?,
        trim_end = ?,
        crop_mode = ?,
        quality_preset = ?,
        media_size = ?,
        duration_seconds = ?,
        job_id = ?,
        expires_at = ?,
        updated_at = ?
      WHERE session_id = ?
    `).run(
      patch.originalMessageId !== undefined ? patch.originalMessageId : existing.originalMessageId,
      patch.promptMessageId !== undefined ? patch.promptMessageId : existing.promptMessageId,
      patch.inputMediaType ?? existing.inputMediaType,
      patch.sourcePlatform ?? existing.sourcePlatform,
      patch.sourceUrl !== undefined ? patch.sourceUrl : existing.sourceUrl,
      patch.sessionState ?? existing.sessionState,
      patch.selectedMode !== undefined ? patch.selectedMode : existing.selectedMode,
      patch.studioStep !== undefined ? patch.studioStep : existing.studioStep,
      JSON.stringify(nextAudioEdit),
      patch.videoAudioBehavior !== undefined ? patch.videoAudioBehavior : existing.videoAudioBehavior,
      JSON.stringify(patch.batchItems !== undefined ? patch.batchItems : existing.batchItems),
      patch.mediaPath !== undefined ? patch.mediaPath : existing.mediaPath,
      patch.audioPath !== undefined ? patch.audioPath : existing.audioPath,
      patch.audioSource ?? existing.audioSource,
      patch.replacementEnabled !== undefined ? (patch.replacementEnabled ? 1 : 0) : existing.replacementEnabled ? 1 : 0,
      patch.hasOriginalAudio !== undefined ? (patch.hasOriginalAudio ? 1 : 0) : existing.hasOriginalAudio ? 1 : 0,
      nextTrimStart,
      nextTrimEnd,
      patch.cropMode ?? existing.cropMode,
      patch.qualityPreset ?? existing.qualityPreset,
      patch.mediaSize !== undefined ? patch.mediaSize : existing.mediaSize,
      patch.durationSeconds !== undefined ? patch.durationSeconds : existing.durationSeconds,
      patch.jobId !== undefined ? patch.jobId : existing.jobId,
      nextExpiresAt,
      nowIso,
      sessionId
    );

    const nextState = patch.sessionState ?? existing.sessionState;
    if (nextState === 'COMPLETED' || nextState === 'CANCELLED' || nextState === 'EXPIRED') {
      this.cleanupSessionTempFiles({
        media_path: patch.mediaPath !== undefined ? patch.mediaPath : existing.mediaPath,
        audio_path: patch.audioPath !== undefined ? patch.audioPath : existing.audioPath,
        batch_items_json: JSON.stringify(patch.batchItems !== undefined ? patch.batchItems : existing.batchItems),
      });
      this.abortControllers.delete(sessionId);
    }

    return this.getMediaSessionById(sessionId);
  }

  addBatchItemToSession(sessionId: string, item: Omit<BatchItem, 'index' | 'addedAt'>): MediaSessionRecord | null {
    const existing = this.getMediaSessionById(sessionId);
    if (!existing) return null;
    const nextItems: BatchItem[] = [
      ...existing.batchItems,
      {
        index: existing.batchItems.length + 1,
        mediaPath: item.mediaPath,
        mimeType: item.mimeType,
        addedAt: new Date().toISOString(),
      },
    ];
    return this.updateMediaSession(sessionId, {
      batchItems: nextItems,
      refreshTtl: true,
    });
  }

  listActiveMediaSessionsForUser(userJid: string, chatJid: string): MediaSessionRecord[] {
    this.ensureRecovered();
    this.pruneExpired();
    const db = getDb();
    const mapped = lookupMappingInDb(userJid);
    const userCandidates = Array.from(new Set([userJid, mapped.pnJid, mapped.lidJid].filter(Boolean) as string[]));
    const chatMapped = lookupMappingInDb(chatJid);
    const chatCandidates = Array.from(new Set([chatJid, chatMapped.pnJid, chatMapped.lidJid].filter(Boolean) as string[]));
    const userPlaceholders = userCandidates.map(() => '?').join(', ');
    const chatPlaceholders = chatCandidates.map(() => '?').join(', ');
    const rows = db
      .prepare(`
        SELECT s.*, u.phone as user_phone, u.push_name as user_push_name
        FROM media_sessions s
        LEFT JOIN users u ON s.user_id = u.id
        WHERE s.user_jid IN (${userPlaceholders}) AND s.chat_jid IN (${chatPlaceholders})
          AND s.session_state IN (${ACTIVE_SQL_PLACEHOLDERS})
        ORDER BY s.updated_at DESC
      `)
      .all(...userCandidates, ...chatCandidates) as Array<Record<string, unknown>>;
    return rows.map(mapSessionRow);
  }

  findMediaChoiceSession(userJid: string, chatJid: string, quotedId?: string | null): MediaSessionRecord | null {
    const active = this.listActiveMediaSessionsForUser(userJid, chatJid).filter(
      (s) =>
        s.sessionState === 'AWAITING_MEDIA_CHOICE' ||
        s.sessionState === 'AWAITING_FINAL_CONFIRMATION' ||
        s.sessionState === 'STUDIO_IMAGE_CHOICE' ||
        s.sessionState === 'STUDIO_SOURCE_CHOICE' ||
        s.sessionState === 'STUDIO_PREVIEW'
    );
    if (active.length === 0) return null;
    if (quotedId) {
      const exact = active.find((s) => s.promptMessageId === quotedId || s.originalMessageId === quotedId);
      if (exact) return exact;
    }
    return active[0];
  }

  findStudioSession(userJid: string, chatJid: string, quotedId?: string | null): MediaSessionRecord | null {
    const active = this.listActiveMediaSessionsForUser(userJid, chatJid).filter((s) =>
      s.sessionState.startsWith('STUDIO_')
    );
    if (active.length === 0) return null;
    if (quotedId) {
      const exact = active.find((s) => s.promptMessageId === quotedId || s.originalMessageId === quotedId);
      if (exact) return exact;
    }
    return active[0];
  }

  findBatchSession(userJid: string, chatJid: string): MediaSessionRecord | null {
    return (
      this.listActiveMediaSessionsForUser(userJid, chatJid).find((s) => s.sessionState === 'BATCH_COLLECTING') || null
    );
  }

  findCustomizableSession(userJid: string, chatJid: string, quotedId?: string | null): MediaSessionRecord | null {
    const active = this.listActiveMediaSessionsForUser(userJid, chatJid).filter(
      (s) =>
        s.sessionState === 'AWAITING_MEDIA_CHOICE' ||
        s.sessionState === 'AWAITING_AUDIO' ||
        s.sessionState === 'STUDIO_IMAGE_CHOICE' ||
        s.sessionState === 'STUDIO_SOURCE_CHOICE' ||
        s.sessionState === 'STUDIO_AWAITING_MEDIA' ||
        s.sessionState === 'STUDIO_AUDIO_EDIT' ||
        s.sessionState === 'STUDIO_PREVIEW'
    );
    if (active.length === 0) return null;
    if (quotedId) {
      const exact = active.find((s) => s.promptMessageId === quotedId || s.originalMessageId === quotedId);
      if (exact) return exact;
    }
    return active[0];
  }

  /**
   * Matches incoming audio strictly within (userJid, chatJid) scope:
   * 1. Exact reply to original media message ID or bot prompt message ID
   * 2. Plain upload (no reply) if exactly 1 awaiting-audio session is active for that user+chat
   * 3. Returns ambiguous list if >1 awaiting-audio sessions exist without matching quote
   */
  findMatchingAudioSession(params: {
    userJid: string;
    chatJid: string;
    quotedStanzaId?: string | null;
  }): { match: MediaSessionRecord | null; ambiguous: MediaSessionRecord[] } {
    const awaiting = this.listActiveMediaSessionsForUser(params.userJid, params.chatJid).filter(
      (s) =>
        s.sessionState === 'AWAITING_AUDIO' ||
        s.sessionState === 'STUDIO_AWAITING_MEDIA' ||
        s.sessionState === 'STUDIO_SOURCE_CHOICE'
    );
    if (awaiting.length === 0) {
      return { match: null, ambiguous: [] };
    }

    if (params.quotedStanzaId) {
      const exact = awaiting.find(
        (s) => s.originalMessageId === params.quotedStanzaId || s.promptMessageId === params.quotedStanzaId
      );
      if (exact) {
        return { match: exact, ambiguous: [] };
      }
    }

    if (awaiting.length === 1) {
      return { match: awaiting[0], ambiguous: [] };
    }

    return { match: null, ambiguous: awaiting };
  }

  cancelSessionById(sessionId: string, nextState: 'CANCELLED' | 'EXPIRED' = 'CANCELLED'): boolean {
    const existing = this.getMediaSessionById(sessionId);
    if (!existing) return false;
    const ctrl = this.abortControllers.get(sessionId);
    if (ctrl && !ctrl.signal.aborted) {
      ctrl.abort();
    }
    this.updateMediaSession(sessionId, { sessionState: nextState });
    return true;
  }

  cancelUserMediaSessions(userJid: string, chatJid: string): number {
    const active = this.listActiveMediaSessionsForUser(userJid, chatJid);
    let count = 0;
    for (const s of active) {
      if (this.cancelSessionById(s.sessionId, 'CANCELLED')) {
        count++;
      }
    }
    return count;
  }

  listAllMediaSessions(params: { state?: SessionState | 'ACTIVE' | 'ALL'; limit?: number } = {}): MediaSessionRecord[] {
    this.ensureRecovered();
    this.pruneExpired();
    const db = getDb();
    const limit = Math.min(200, Math.max(1, params.limit || 60));

    let where = '';
    const binds: Array<string | number> = [];
    if (params.state === 'ACTIVE') {
      where = `WHERE s.session_state IN (${ACTIVE_MEDIA_STATES.map(() => '?').join(', ')})`;
      binds.push(...ACTIVE_MEDIA_STATES);
    } else if (params.state && params.state !== 'ALL') {
      where = 'WHERE s.session_state = ?';
      binds.push(params.state);
    }

    const rows = db
      .prepare(`
        SELECT s.*, u.phone as user_phone, u.push_name as user_push_name
        FROM media_sessions s
        LEFT JOIN users u ON s.user_id = u.id
        ${where}
        ORDER BY s.updated_at DESC
        LIMIT ?
      `)
      .all(...binds, limit) as Array<Record<string, unknown>>;

    return rows.map(mapSessionRow);
  }

  getSessionsSummary(): {
    totalActive: number;
    awaitingChoice: number;
    awaitingAudio: number;
    processing: number;
    queued: number;
    expiredRecent: number;
    activeStudioTotal: number;
    activeBatchTotal: number;
  } {
    this.ensureRecovered();
    this.pruneExpired();
    const db = getDb();
    const rows = db
      .prepare('SELECT session_state, COUNT(*) as cnt FROM media_sessions GROUP BY session_state')
      .all() as Array<{ session_state: SessionState; cnt: number }>;

    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.session_state] = r.cnt;

    const awaitingChoice =
      (counts['AWAITING_MEDIA_CHOICE'] || 0) +
      (counts['AWAITING_FINAL_CONFIRMATION'] || 0) +
      (counts['STUDIO_IMAGE_CHOICE'] || 0) +
      (counts['STUDIO_SOURCE_CHOICE'] || 0) +
      (counts['STUDIO_AUDIO_EDIT'] || 0) +
      (counts['STUDIO_PREVIEW'] || 0);
    const awaitingAudio = (counts['AWAITING_AUDIO'] || 0) + (counts['STUDIO_AWAITING_MEDIA'] || 0);
    const processing =
      (counts['PROCESSING'] || 0) + (counts['UPLOADING'] || 0) + (counts['SENDING'] || 0);
    const queued = counts['QUEUED'] || 0;
    const activeStudioTotal =
      (counts['STUDIO_IMAGE_CHOICE'] || 0) +
      (counts['STUDIO_SOURCE_CHOICE'] || 0) +
      (counts['STUDIO_AWAITING_MEDIA'] || 0) +
      (counts['STUDIO_AUDIO_EDIT'] || 0) +
      (counts['STUDIO_PREVIEW'] || 0);
    const activeBatchTotal = counts['BATCH_COLLECTING'] || 0;

    return {
      totalActive:
        awaitingChoice +
        awaitingAudio +
        processing +
        queued +
        activeBatchTotal +
        (counts['MEDIA_RECEIVED'] || 0),
      awaitingChoice,
      awaitingAudio,
      processing,
      queued,
      expiredRecent: counts['EXPIRED'] || 0,
      activeStudioTotal,
      activeBatchTotal,
    };
  }

  // ---- Legacy / Dialog Session Helpers ----

  get(userJid: string, chatJid: string): UserSession | null {
    const key = this.buildKey(userJid, chatJid);
    const session = this.dialogSessions.get(key);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      this.clear(userJid, chatJid);
      return null;
    }
    return session;
  }

  findByPromptMessageId(userJid: string, chatJid: string, quotedId: string): UserSession | null {
    const session = this.get(userJid, chatJid);
    if (!session) return null;
    if (session.promptMessageId && session.promptMessageId === quotedId) {
      return session;
    }
    return null;
  }

  set(params: {
    userJid: string;
    chatJid: string;
    stage: SessionStage;
    promptMessageId?: string;
    mediaPath?: string;
    mediaSize?: number;
    mediaMime?: string;
    payload?: Record<string, string>;
    ttlSeconds?: number;
    abortController?: AbortController;
  }): UserSession {
    this.clear(params.userJid, params.chatJid);
    const ttlMs = (params.ttlSeconds ?? appConfig.sessionTtlSeconds) * 1000;
    const key = this.buildKey(params.userJid, params.chatJid);
    const now = Date.now();
    const session: UserSession = {
      key,
      userJid: params.userJid,
      chatJid: params.chatJid,
      stage: params.stage,
      promptMessageId: params.promptMessageId,
      mediaPath: params.mediaPath,
      mediaSize: params.mediaSize,
      mediaMime: params.mediaMime,
      payload: params.payload,
      createdAt: now,
      expiresAt: now + ttlMs,
      abortController: params.abortController,
    };
    this.dialogSessions.set(key, session);
    return session;
  }

  clear(userJid: string, chatJid: string): boolean {
    const key = this.buildKey(userJid, chatJid);
    const existing = this.dialogSessions.get(key);
    let clearedAny = false;

    if (existing) {
      if (existing.abortController && !existing.abortController.signal.aborted) {
        existing.abortController.abort();
      }
      this.safeRemoveFile(existing.mediaPath);
      this.dialogSessions.delete(key);
      clearedAny = true;
    }

    const cancelledMedia = this.cancelUserMediaSessions(userJid, chatJid);
    return clearedAny || cancelledMedia > 0;
  }

  pruneExpired(): number {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let count = 0;

    for (const [key, session] of this.dialogSessions.entries()) {
      if (nowMs > session.expiresAt) {
        if (session.abortController && !session.abortController.signal.aborted) {
          session.abortController.abort();
        }
        this.safeRemoveFile(session.mediaPath);
        this.dialogSessions.delete(key);
        count++;
      }
    }

    try {
      const db = getDb();
      const expiredRows = db
        .prepare(
          `SELECT session_id, media_path, audio_path, batch_items_json FROM media_sessions WHERE expires_at <= ? AND session_state IN (${WAITING_SQL_PLACEHOLDERS})`
        )
        .all(nowIso) as Array<{
        session_id: string;
        media_path: string | null;
        audio_path: string | null;
        batch_items_json: string | null;
      }>;

      for (const row of expiredRows) {
        this.cleanupSessionTempFiles(row);
        db.prepare("UPDATE media_sessions SET session_state = 'EXPIRED', updated_at = ? WHERE session_id = ?").run(
          nowIso,
          row.session_id
        );
        count++;
      }
    } catch {
      // Ignore if DB not initialized yet in early import
    }

    return count;
  }

  getActiveCount(): number {
    const mediaSummary = this.getSessionsSummary();
    return mediaSummary.totalActive + this.dialogSessions.size;
  }

  getProcessingCount(): number {
    const mediaSummary = this.getSessionsSummary();
    let dialogProc = 0;
    for (const s of this.dialogSessions.values()) {
      if (s.stage === 'PROCESSING') dialogProc++;
    }
    return mediaSummary.processing + dialogProc;
  }
}

export const sessionManager = new SessionManager();

