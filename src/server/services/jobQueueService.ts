import crypto from 'node:crypto';
import { getBotConfig } from './configService';
import { findRecentDuplicateMediaJobOrSession } from './userService';
import { appConfig } from '../config';

const seenMessageIds = new Map<string, number>();

export function computeBufferHash(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function claimInboundMessageId(msgId: string | null | undefined, ttlMs = 120_000): boolean {
  if (!msgId) return true;
  const now = Date.now();
  if (seenMessageIds.size > 1000) {
    for (const [k, ts] of seenMessageIds.entries()) {
      if (now - ts > ttlMs) seenMessageIds.delete(k);
    }
  }
  const existing = seenMessageIds.get(msgId);
  if (existing && now - existing < ttlMs) {
    return false;
  }
  seenMessageIds.set(msgId, now);
  return true;
}

export function checkDuplicateMediaHash(params: {
  userId: string;
  mediaHash: string;
  windowMs?: number;
}): { isDuplicate: boolean; reason?: string } {
  const windowMs = params.windowMs ?? 20_000;
  const dbDup = findRecentDuplicateMediaJobOrSession({
    userId: params.userId,
    mediaHash: params.mediaHash,
    windowMs,
  });
  if (dbDup) {
    return {
      isDuplicate: true,
      reason: dbDup.sessionId
        ? 'Media yang sama masih menunggu pilihan kamu di chat sebelumnya.'
        : 'Media yang sama masih sedang diproses.',
    };
  }

  return { isDuplicate: false };
}

class BoundedJobQueue {
  private activeCount = 0;
  private waiters: Array<() => void> = [];
  private overrideMaxWorkers: number | null = null;

  getMaxWorkers(): number {
    return Math.max(1, this.overrideMaxWorkers ?? appConfig.maxFfmpegWorkers);
  }

  setMaxWorkersForTest(limit: number | null): void {
    this.overrideMaxWorkers = limit;
  }

  getActiveWorkerCount(): number {
    return this.activeCount;
  }

  getQueuedWorkerCount(): number {
    return this.waiters.length;
  }

  async enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new Error('Proses dibatalkan sebelum antrean dijalankan.');
    }

    const cfg = getBotConfig();
    const maxQueue = Math.max(2, cfg.maxQueueSize || 25);
    if (this.activeCount >= this.getMaxWorkers()) {
      if (this.waiters.length >= maxQueue) {
        throw new Error('Antrean pemrosesan sedang penuh. Coba kirim lagi sebentar lagi ya.');
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.waiters.indexOf(grant);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new Error('Proses dibatalkan oleh pengguna.'));
        };
        const grant = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        this.waiters.push(grant);
      });
    }

    this.activeCount += 1;
    try {
      return await task();
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

export const jobQueueService = new BoundedJobQueue();
