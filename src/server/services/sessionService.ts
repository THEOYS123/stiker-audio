import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../config';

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

class SessionManager {
  private sessions = new Map<string, UserSession>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.cleanupTimer = setInterval(() => this.pruneExpired(), 30_000);
    this.cleanupTimer.unref();
  }

  private buildKey(userJid: string, chatJid: string): string {
    return `${chatJid}::${userJid}`;
  }

  private safeRemoveFile(filePath?: string): void {
    if (!filePath) return;
    const resolvedTemp = path.resolve(appConfig.tempDir);
    const resolvedTarget = path.resolve(filePath);
    if (resolvedTarget.startsWith(resolvedTemp + path.sep) && fs.existsSync(resolvedTarget)) {
      try {
        fs.unlinkSync(resolvedTarget);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  get(userJid: string, chatJid: string): UserSession | null {
    const key = this.buildKey(userJid, chatJid);
    const session = this.sessions.get(key);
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
    this.sessions.set(key, session);
    return session;
  }

  clear(userJid: string, chatJid: string): boolean {
    const key = this.buildKey(userJid, chatJid);
    const existing = this.sessions.get(key);
    if (!existing) return false;
    if (existing.abortController && !existing.abortController.signal.aborted) {
      existing.abortController.abort();
    }
    this.safeRemoveFile(existing.mediaPath);
    this.sessions.delete(key);
    return true;
  }

  pruneExpired(): number {
    const now = Date.now();
    let count = 0;
    for (const [key, session] of this.sessions.entries()) {
      if (now > session.expiresAt) {
        if (session.abortController && !session.abortController.signal.aborted) {
          session.abortController.abort();
        }
        this.safeRemoveFile(session.mediaPath);
        this.sessions.delete(key);
        count++;
      }
    }
    return count;
  }

  getActiveCount(): number {
    this.pruneExpired();
    return this.sessions.size;
  }

  getProcessingCount(): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.stage === 'PROCESSING') count++;
    }
    return count;
  }
}

export const sessionManager = new SessionManager();
