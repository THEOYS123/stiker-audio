import crypto from 'node:crypto';
import { getDb } from '../db/database';
import { logger, sanitizeErrorMessage } from '../logger';
import type { BroadcastRecipientRecord, BroadcastRecord, BroadcastStatus } from '../../shared/types';

export type BroadcastSender = (jid: string, message: string) => Promise<void>;

let senderFn: BroadcastSender | null = null;
const activeCancellationFlags = new Set<string>();
let workerRunning = false;

export function setBroadcastSender(fn: BroadcastSender): void {
  senderFn = fn;
}

function mapBroadcastRow(r: Record<string, unknown>): BroadcastRecord {
  return {
    broadcastId: String(r.broadcast_id),
    message: String(r.message),
    createdBy: String(r.created_by),
    totalRecipients: Number(r.total_recipients) || 0,
    successful: Number(r.successful) || 0,
    failed: Number(r.failed) || 0,
    skipped: Number(r.skipped) || 0,
    status: r.status as BroadcastStatus,
    createdAt: String(r.created_at),
    completedAt: r.completed_at ? String(r.completed_at) : null,
  };
}

export function countEligibleRecipients(): number {
  const db = getDb();
  const row = db
    .prepare(
      "SELECT COUNT(DISTINCT COALESCE(NULLIF(phone, ''), jid)) as cnt FROM users WHERE announcement_opt_in = 1 AND status = 'ACTIVE' AND jid NOT LIKE '%@newsletter' AND jid NOT LIKE '%@broadcast'"
    )
    .get() as { cnt: number };
  return row.cnt || 0;
}

export function createDraftBroadcast(params: {
  message: string;
  createdBy: string;
}): { broadcast: BroadcastRecord; targetCount: number } {
  const db = getDb();
  const broadcastId = `BRD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();

  const recipients = db
    .prepare(`
      SELECT id, jid, phone FROM users
      WHERE announcement_opt_in = 1 AND status = 'ACTIVE'
        AND jid NOT LIKE '%@newsletter'
        AND jid NOT LIKE '%@broadcast'
      GROUP BY COALESCE(NULLIF(phone, ''), jid)
      ORDER BY last_seen DESC
    `)
    .all() as Array<{ id: string; jid: string; phone: string }>;

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO broadcasts (
        broadcast_id, message, created_by, total_recipients,
        successful, failed, skipped, status, created_at
      ) VALUES (?, ?, ?, ?, 0, 0, 0, 'PENDING_CONFIRMATION', ?)
    `).run(broadcastId, params.message.trim().slice(0, 3000), params.createdBy, recipients.length, now);

    const insertRecipient = db.prepare(`
      INSERT OR IGNORE INTO broadcast_recipients (
        broadcast_id, user_id, jid, phone, status, attempts, updated_at
      ) VALUES (?, ?, ?, ?, 'PENDING', 0, ?)
    `);

    for (const r of recipients) {
      insertRecipient.run(broadcastId, r.id, r.jid, r.phone, now);
    }
  });
  tx();

  return {
    broadcast: getBroadcastById(broadcastId)!,
    targetCount: recipients.length,
  };
}

export function confirmAndQueueBroadcast(broadcastId: string): { ok: boolean; error?: string; broadcast?: BroadcastRecord } {
  const db = getDb();
  const existing = getBroadcastById(broadcastId);
  if (!existing) {
    return { ok: false, error: 'Broadcast tidak ditemukan.' };
  }
  if (existing.status !== 'PENDING_CONFIRMATION') {
    return { ok: false, error: `Broadcast berstatus ${existing.status}, tidak dapat dikonfirmasi.` };
  }

  db.prepare("UPDATE broadcasts SET status = 'QUEUED' WHERE broadcast_id = ?").run(broadcastId);
  void processBroadcastQueue();
  return { ok: true, broadcast: getBroadcastById(broadcastId)! };
}

export function cancelBroadcast(broadcastId: string): { ok: boolean; error?: string } {
  const existing = getBroadcastById(broadcastId);
  if (!existing) {
    return { ok: false, error: 'Broadcast tidak ditemukan.' };
  }
  if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
    return { ok: false, error: `Broadcast sudah berstatus ${existing.status}.` };
  }
  activeCancellationFlags.add(broadcastId);
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("UPDATE broadcasts SET status = 'CANCELLED', completed_at = ? WHERE broadcast_id = ?").run(now, broadcastId);
  db.prepare("UPDATE broadcast_recipients SET status = 'SKIPPED', updated_at = ? WHERE broadcast_id = ? AND status = 'PENDING'").run(
    now,
    broadcastId
  );
  syncBroadcastCounts(broadcastId);
  return { ok: true };
}

function syncBroadcastCounts(broadcastId: string): void {
  const db = getDb();
  const counts = db
    .prepare(`
      SELECT
        SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) as sent,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN status = 'SKIPPED' THEN 1 ELSE 0 END) as skipped
      FROM broadcast_recipients
      WHERE broadcast_id = ?
    `)
    .get(broadcastId) as { sent: number | null; failed: number | null; skipped: number | null };

  db.prepare('UPDATE broadcasts SET successful = ?, failed = ?, skipped = ? WHERE broadcast_id = ?').run(
    counts.sent || 0,
    counts.failed || 0,
    counts.skipped || 0,
    broadcastId
  );
}

export async function processBroadcastQueue(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const db = getDb();
    while (true) {
      const next = db
        .prepare("SELECT * FROM broadcasts WHERE status IN ('QUEUED', 'SENDING') ORDER BY created_at ASC LIMIT 1")
        .get() as Record<string, unknown> | undefined;

      if (!next) break;
      const broadcast = mapBroadcastRow(next);
      if (activeCancellationFlags.has(broadcast.broadcastId)) {
        activeCancellationFlags.delete(broadcast.broadcastId);
        continue;
      }

      if (!senderFn) {
        logger.warn({ broadcastId: broadcast.broadcastId }, 'Broadcast queued but WhatsApp sender is offline');
        break;
      }

      db.prepare("UPDATE broadcasts SET status = 'SENDING' WHERE broadcast_id = ?").run(broadcast.broadcastId);

      const pendingRecipients = db
        .prepare("SELECT * FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'PENDING' ORDER BY id ASC")
        .all(broadcast.broadcastId) as Array<Record<string, unknown>>;

      for (const r of pendingRecipients) {
        if (activeCancellationFlags.has(broadcast.broadcastId)) {
          break;
        }
        const recipientId = Number(r.id);
        const jid = String(r.jid);
        const userId = String(r.user_id);

        // Re-check opt-in right before sending
        const userRow = db
          .prepare('SELECT announcement_opt_in, status FROM users WHERE id = ?')
          .get(userId) as { announcement_opt_in: number; status: string } | undefined;

        if (
          !userRow ||
          !userRow.announcement_opt_in ||
          userRow.status !== 'ACTIVE' ||
          jid.endsWith('@newsletter') ||
          jid.endsWith('@broadcast')
        ) {
          db.prepare("UPDATE broadcast_recipients SET status = 'SKIPPED', updated_at = ? WHERE id = ?").run(
            new Date().toISOString(),
            recipientId
          );
          syncBroadcastCounts(broadcast.broadcastId);
          continue;
        }

        let delivered = false;
        let lastErr = '';
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            await senderFn(jid, broadcast.message);
            delivered = true;
            db.prepare("UPDATE broadcast_recipients SET status = 'SENT', attempts = ?, updated_at = ? WHERE id = ?").run(
              attempt,
              new Date().toISOString(),
              recipientId
            );
            break;
          } catch (err) {
            lastErr = sanitizeErrorMessage(err);
            await new Promise((res) => setTimeout(res, 800));
          }
        }

        if (!delivered) {
          db.prepare(
            "UPDATE broadcast_recipients SET status = 'FAILED', attempts = 2, error_message = ?, updated_at = ? WHERE id = ?"
          ).run(lastErr, new Date().toISOString(), recipientId);
        }

        syncBroadcastCounts(broadcast.broadcastId);
        // Rate limit delay between messages (1.2s - 1.6s)
        await new Promise((res) => setTimeout(res, 1200 + Math.floor(Math.random() * 400)));
      }

      syncBroadcastCounts(broadcast.broadcastId);
      if (!activeCancellationFlags.has(broadcast.broadcastId)) {
        db.prepare("UPDATE broadcasts SET status = 'COMPLETED', completed_at = ? WHERE broadcast_id = ?").run(
          new Date().toISOString(),
          broadcast.broadcastId
        );
      }
      activeCancellationFlags.delete(broadcast.broadcastId);
    }
  } finally {
    workerRunning = false;
  }
}

export function getBroadcastById(broadcastId: string): BroadcastRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM broadcasts WHERE broadcast_id = ?').get(broadcastId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapBroadcastRow(row) : null;
}

export function listBroadcasts(limit = 30): BroadcastRecord[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM broadcasts ORDER BY created_at DESC LIMIT ?').all(limit) as Array<
    Record<string, unknown>
  >;
  return rows.map(mapBroadcastRow);
}

export function listBroadcastRecipients(broadcastId: string, limit = 100): BroadcastRecipientRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM broadcast_recipients WHERE broadcast_id = ? ORDER BY id ASC LIMIT ?')
    .all(broadcastId, limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    broadcastId: String(r.broadcast_id),
    userId: String(r.user_id),
    jid: String(r.jid),
    phone: String(r.phone),
    status: r.status as BroadcastRecipientRecord['status'],
    attempts: Number(r.attempts) || 0,
    errorMessage: r.error_message ? String(r.error_message) : null,
    updatedAt: String(r.updated_at),
  }));
}
