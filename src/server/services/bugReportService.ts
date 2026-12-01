import crypto from 'node:crypto';
import { appConfig } from '../config';
import { getDb } from '../db/database';
import { logger, sanitizeErrorMessage } from '../logger';
import { listAdmins } from './adminService';
import type { BugReportRecord, BugStatus } from '../../shared/types';

export type AdminNotifier = (jid: string, text: string) => Promise<void>;

let notifierCallback: AdminNotifier | null = null;
const lastNotifiedByAdmin = new Map<string, number>();

export function setBugNotifier(notifier: AdminNotifier): void {
  notifierCallback = notifier;
}

function mapBugRow(r: Record<string, unknown>): BugReportRecord {
  return {
    bugId: String(r.bug_id),
    userId: String(r.user_id),
    reporterPhone: String(r.reporter_phone),
    reporterName: r.reporter_name ? String(r.reporter_name) : null,
    category: String(r.category),
    description: String(r.description),
    relatedJobId: r.related_job_id ? String(r.related_job_id) : null,
    diagnosticSummary: r.diagnostic_summary ? String(r.diagnostic_summary) : null,
    status: (r.status as BugStatus) || 'NEW',
    adminNote: r.admin_note ? String(r.admin_note) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function classifyBugCategory(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes('tiktok')) return 'TikTok URL';
  if (lower.includes('suara') || lower.includes('audio') || lower.includes('sound')) return 'Sound Sticker / Audio';
  if (lower.includes('video')) return 'Video Processing';
  if (lower.includes('gambar') || lower.includes('foto') || lower.includes('stiker')) return 'Image / Sticker';
  if (lower.includes('lama') || lower.includes('lambat') || lower.includes('respon')) return 'Performance';
  return 'General';
}

export async function createBugReport(params: {
  userId: string;
  reporterPhone: string;
  reporterName?: string | null;
  category?: string;
  description: string;
  relatedJobId?: string | null;
  diagnosticSummary?: string | null;
  notifyAdmins?: boolean;
}): Promise<BugReportRecord> {
  const db = getDb();
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const bugId = `BUG-${datePart}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const category = params.category || classifyBugCategory(params.description);
  const safeDiag = params.diagnosticSummary ? sanitizeErrorMessage(params.diagnosticSummary) : null;

  db.prepare(`
    INSERT INTO bug_reports (
      bug_id, user_id, reporter_phone, reporter_name, category,
      description, related_job_id, diagnostic_summary, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?)
  `).run(
    bugId,
    params.userId,
    params.reporterPhone,
    params.reporterName || null,
    category,
    params.description.trim().slice(0, 1500),
    params.relatedJobId || null,
    safeDiag,
    now,
    now
  );

  const created = getBugReportById(bugId)!;

  if (params.notifyAdmins !== false && notifierCallback) {
    const admins = listAdmins().filter((a) => a.isActive && (a.role === 'OWNER' || a.permissions.includes('VIEW_BUG_REPORTS')));
    const currentMs = Date.now();
    for (const admin of admins) {
      const last = lastNotifiedByAdmin.get(admin.jid) || 0;
      if (currentMs - last < 30_000) continue; // Avoid excessive duplicate notifications
      lastNotifiedByAdmin.set(admin.jid, currentMs);
      const alertMsg =
        `*Laporan Bug Baru (${bugId})*\n` +
        `Pelapor: ${params.reporterName || params.reporterPhone}\n` +
        `Kategori: ${category}\n` +
        `Detail: ${params.description.slice(0, 220)}\n\n` +
        `Ketik *!bugdetail ${bugId}* untuk memeriksa.`;
      notifierCallback(admin.jid, alertMsg).catch((err) => {
        logger.warn({ err: sanitizeErrorMessage(err), adminJid: admin.jid }, 'Failed to notify admin of bug report');
      });
    }
  }

  return created;
}

export function buildSafeDiagnosticSummary(params: {
  errorType: string;
  moduleName: string;
  jobId?: string;
  detail: string;
}): string {
  return JSON.stringify({
    errorType: params.errorType,
    module: params.moduleName,
    jobId: params.jobId || null,
    version: appConfig.appVersion,
    timestamp: new Date().toISOString(),
    detail: sanitizeErrorMessage(params.detail),
  });
}

export function getBugReportById(bugId: string): BugReportRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM bug_reports WHERE bug_id = ?').get(bugId.trim().toUpperCase()) as
    | Record<string, unknown>
    | undefined;
  return row ? mapBugRow(row) : null;
}

export function listBugReports(params: {
  status?: BugStatus | 'ALL';
  userId?: string;
  limit?: number;
} = {}): BugReportRecord[] {
  const db = getDb();
  const limit = Math.min(200, Math.max(1, params.limit || 50));
  const conds: string[] = [];
  const binds: Array<string | number> = [];

  if (params.status && params.status !== 'ALL') {
    conds.push('status = ?');
    binds.push(params.status);
  }
  if (params.userId) {
    conds.push('user_id = ?');
    binds.push(params.userId);
  }

  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM bug_reports ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...binds, limit) as Array<Record<string, unknown>>;
  return rows.map(mapBugRow);
}

export function updateBugReport(params: {
  bugId: string;
  status?: BugStatus;
  adminNote?: string;
}): BugReportRecord | null {
  const existing = getBugReportById(params.bugId);
  if (!existing) return null;

  const nextStatus = params.status || existing.status;
  const nextNote = params.adminNote !== undefined ? params.adminNote.trim().slice(0, 1000) : existing.adminNote;
  const now = new Date().toISOString();

  const db = getDb();
  db.prepare('UPDATE bug_reports SET status = ?, admin_note = ?, updated_at = ? WHERE bug_id = ?').run(
    nextStatus,
    nextNote,
    now,
    existing.bugId
  );

  return getBugReportById(existing.bugId);
}

export function getBugStats(): Record<BugStatus | 'TOTAL', number> {
  const db = getDb();
  const rows = db.prepare('SELECT status, COUNT(*) as cnt FROM bug_reports GROUP BY status').all() as Array<{
    status: BugStatus;
    cnt: number;
  }>;
  const stats: Record<BugStatus | 'TOTAL', number> = {
    NEW: 0,
    REVIEWING: 0,
    IN_PROGRESS: 0,
    RESOLVED: 0,
    REJECTED: 0,
    TOTAL: 0,
  };
  for (const r of rows) {
    if (r.status in stats) {
      stats[r.status] = r.cnt;
      stats.TOTAL += r.cnt;
    }
  }
  return stats;
}
