import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../config';
import { getDb } from '../db/database';
import type {
  AudioSourceMode,
  CropMode,
  MediaSessionRecord,
  QualityPreset,
  SessionInputMediaType,
  SessionSelectedMode,
  SessionState,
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

const ACTIVE_MEDIA_STATES: SessionState[] = [
  'MEDIA_RECEIVED',
  'AWAITING_MEDIA_CHOICE',
  'AWAITING_AUDIO',
  'AWAITING_FINAL_CONFIRMATION',
  'QUEUED',
  'PROCESSING',
  'UPLOADING',
  'SENDING',
];

function mapSessionRow(r: Record<string, unknown>): MediaSessionRecord {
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
    mediaPath: r.media_path ? String(r.media_path) : null,
    audioPath: r.audio_path ? String(r.audio_path) : null,
    audioSource: (r.audio_source as AudioSourceMode) || 'none',
    replacementEnabled: Boolean(r.replacement_enabled),
    hasOriginalAudio: Boolean(r.has_original_audio),
    trimStart: r.trim_start != null ? Number(r.trim_start) : null,
    trimEnd: r.trim_end != null ? Number(r.trim_end) : null,
    cropMode: (r.crop_mode as CropMode) || 'FIT',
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
    if (isAllowed && fs.existsSync(resolvedTarget)) {
      try {
        fs.unlinkSync(resolvedTarget);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /**
   * Ensures persistent sessions survive server restarts cleanly:
   * - Active mid-flight jobs interrupted by a crash/redeploy become FAILED (or recoverable)
   * - Active AWAITING_MEDIA_CHOICE & AWAITING_AUDIO sessions whose TTL hasn't expired and whose media exists remain valid!
   */
  recoverSessionsOnStartup(): { recovered: number; expired: number; interrupted: number } {
    const db = getDb();
    const nowIso = new Date().toISOString();

    // Interrupt mid-flight sessions from previous process
    const interruptedRes = db
      .prepare(
        "UPDATE media_sessions SET session_state = 'FAILED', updated_at = ? WHERE session_state IN ('QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')"
      )
      .run(nowIso);

    // Expire overdue sessions
    const overdue = db
      .prepare(
        "SELECT session_id, media_path, audio_path FROM media_sessions WHERE expires_at <= ? AND session_state IN ('MEDIA_RECEIVED', 'AWAITING_MEDIA_CHOICE', 'AWAITING_AUDIO', 'AWAITING_FINAL_CONFIRMATION')"
      )
      .all(nowIso) as Array<{ session_id: string; media_path: string | null; audio_path: string | null }>;

    for (const row of overdue) {
      this.safeRemoveFile(row.media_path);
      this.safeRemoveFile(row.audio_path);
      db.prepare("UPDATE media_sessions SET session_state = 'EXPIRED', updated_at = ? WHERE session_id = ?").run(
        nowIso,
        row.session_id
      );
    }

    // Check remaining waiting sessions have intact files
    const waiting = db
      .prepare(
        "SELECT session_id, media_path FROM media_sessions WHERE session_state IN ('MEDIA_RECEIVED', 'AWAITING_MEDIA_CHOICE', 'AWAITING_AUDIO', 'AWAITING_FINAL_CONFIRMATION')"
      )
      .all() as Array<{ session_id: string; media_path: string | null }>;

    let validCount = 0;
    let missingFiles = 0;
    for (const row of waiting) {
      if (row.media_path && !fs.existsSync(row.media_path)) {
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

  // ---- Persistent v1.2.0 Media Sessions ----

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
    mediaPath: string;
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

    db.prepare(`
      INSERT INTO media_sessions (
        session_id, user_id, user_jid, chat_jid, original_message_id, prompt_message_id,
        input_media_type, source_platform, source_url, session_state, selected_mode,
        media_path, audio_path, audio_source, replacement_enabled, has_original_audio,
        crop_mode, quality_preset, media_size, duration_seconds, media_hash, created_at, expires_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'none', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      params.mediaPath,
      params.hasOriginalAudio ? 1 : 0,
      params.cropMode || cfg.defaultCropMode || 'FIT',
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
      promptMessageId: string | null;
      sessionState: SessionState;
      selectedMode: SessionSelectedMode | null;
      mediaPath: string | null;
      audioPath: string | null;
      audioSource: AudioSourceMode;
      replacementEnabled: boolean;
      trimStart: number | null;
      trimEnd: number | null;
      cropMode: CropMode;
      qualityPreset: QualityPreset;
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

    db.prepare(`
      UPDATE media_sessions SET
        prompt_message_id = ?,
        session_state = ?,
        selected_mode = ?,
        media_path = ?,
        audio_path = ?,
        audio_source = ?,
        replacement_enabled = ?,
        trim_start = ?,
        trim_end = ?,
        crop_mode = ?,
        quality_preset = ?,
        job_id = ?,
        expires_at = ?,
        updated_at = ?
      WHERE session_id = ?
    `).run(
      patch.promptMessageId !== undefined ? patch.promptMessageId : existing.promptMessageId,
      patch.sessionState ?? existing.sessionState,
      patch.selectedMode !== undefined ? patch.selectedMode : existing.selectedMode,
      patch.mediaPath !== undefined ? patch.mediaPath : existing.mediaPath,
      patch.audioPath !== undefined ? patch.audioPath : existing.audioPath,
      patch.audioSource ?? existing.audioSource,
      patch.replacementEnabled !== undefined ? (patch.replacementEnabled ? 1 : 0) : existing.replacementEnabled ? 1 : 0,
      patch.trimStart !== undefined ? patch.trimStart : existing.trimStart,
      patch.trimEnd !== undefined ? patch.trimEnd : existing.trimEnd,
      patch.cropMode ?? existing.cropMode,
      patch.qualityPreset ?? existing.qualityPreset,
      patch.jobId !== undefined ? patch.jobId : existing.jobId,
      nextExpiresAt,
      nowIso,
      sessionId
    );

    const nextState = patch.sessionState ?? existing.sessionState;
    if (nextState === 'COMPLETED' || nextState === 'CANCELLED' || nextState === 'EXPIRED') {
      // Preserve temp files ONLY if job failed (handled separately), otherwise clean up
      this.safeRemoveFile(existing.mediaPath);
      this.safeRemoveFile(existing.audioPath);
      this.abortControllers.delete(sessionId);
    }

    return this.getMediaSessionById(sessionId);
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
          AND s.session_state IN ('MEDIA_RECEIVED', 'AWAITING_MEDIA_CHOICE', 'AWAITING_AUDIO', 'AWAITING_FINAL_CONFIRMATION', 'QUEUED', 'PROCESSING', 'UPLOADING', 'SENDING')
        ORDER BY s.updated_at DESC
      `)
      .all(...userCandidates, ...chatCandidates) as Array<Record<string, unknown>>;
    return rows.map(mapSessionRow);
  }

  findMediaChoiceSession(userJid: string, chatJid: string, quotedId?: string | null): MediaSessionRecord | null {
    const active = this.listActiveMediaSessionsForUser(userJid, chatJid).filter(
      (s) => s.sessionState === 'AWAITING_MEDIA_CHOICE' || s.sessionState === 'AWAITING_FINAL_CONFIRMATION'
    );
    if (active.length === 0) return null;
    if (quotedId) {
      const exact = active.find((s) => s.promptMessageId === quotedId || s.originalMessageId === quotedId);
      if (exact) return exact;
    }
    return active[0];
  }

  findCustomizableSession(userJid: string, chatJid: string, quotedId?: string | null): MediaSessionRecord | null {
    const active = this.listActiveMediaSessionsForUser(userJid, chatJid).filter(
      (s) => s.sessionState === 'AWAITING_MEDIA_CHOICE' || s.sessionState === 'AWAITING_AUDIO'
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
   * 2. Plain upload (no reply) if exactly 1 AWAITING_AUDIO session is active for that user+chat
   * 3. Returns ambiguous list if >1 AWAITING_AUDIO sessions exist without matching quote
   */
  findMatchingAudioSession(params: {
    userJid: string;
    chatJid: string;
    quotedStanzaId?: string | null;
  }): { match: MediaSessionRecord | null; ambiguous: MediaSessionRecord[] } {
    const awaiting = this.listActiveMediaSessionsForUser(params.userJid, params.chatJid).filter(
      (s) => s.sessionState === 'AWAITING_AUDIO'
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
  } {
    this.ensureRecovered();
    this.pruneExpired();
    const db = getDb();
    const rows = db
      .prepare('SELECT session_state, COUNT(*) as cnt FROM media_sessions GROUP BY session_state')
      .all() as Array<{ session_state: SessionState; cnt: number }>;

    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.session_state] = r.cnt;

    const awaitingChoice = (counts['AWAITING_MEDIA_CHOICE'] || 0) + (counts['AWAITING_FINAL_CONFIRMATION'] || 0);
    const awaitingAudio = counts['AWAITING_AUDIO'] || 0;
    const processing =
      (counts['PROCESSING'] || 0) + (counts['UPLOADING'] || 0) + (counts['SENDING'] || 0);
    const queued = counts['QUEUED'] || 0;

    return {
      totalActive: awaitingChoice + awaitingAudio + processing + queued + (counts['MEDIA_RECEIVED'] || 0),
      awaitingChoice,
      awaitingAudio,
      processing,
      queued,
      expiredRecent: counts['EXPIRED'] || 0,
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
          "SELECT session_id, media_path, audio_path FROM media_sessions WHERE expires_at <= ? AND session_state IN ('MEDIA_RECEIVED', 'AWAITING_MEDIA_CHOICE', 'AWAITING_AUDIO', 'AWAITING_FINAL_CONFIRMATION')"
        )
        .all(nowIso) as Array<{ session_id: string; media_path: string | null; audio_path: string | null }>;

      for (const row of expiredRows) {
        this.safeRemoveFile(row.media_path);
        this.safeRemoveFile(row.audio_path);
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
