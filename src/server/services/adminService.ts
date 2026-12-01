import crypto from 'node:crypto';
import { appConfig } from '../config';
import { getDb } from '../db/database';
import {
  ALL_PERMISSIONS,
  type AdminRecord,
  type AdminRole,
  type AuditLogRecord,
  type Permission,
} from '../../shared/types';

export function normalizePhone(input: string): string {
  const raw = input.split('@')[0].split(':')[0];
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0')) {
    digits = '62' + digits.slice(1);
  }
  return digits;
}

export function normalizeJid(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    const [left, domain] = trimmed.split('@');
    const cleanLeft = left.split(':')[0];
    if (domain === 'lid') {
      return `${cleanLeft}@lid`;
    }
    return `${normalizePhone(cleanLeft)}@s.whatsapp.net`;
  }
  const phone = normalizePhone(trimmed);
  return phone ? `${phone}@s.whatsapp.net` : '';
}

export function isValidPermission(perm: string): perm is Permission {
  return (ALL_PERMISSIONS as readonly string[]).includes(perm);
}

const DEFAULT_ADMIN_PERMISSIONS: Permission[] = [
  'VIEW_USERS',
  'VIEW_USER_ACTIVITY',
  'VIEW_STATISTICS',
  'VIEW_BUG_REPORTS',
  'MANAGE_BUG_REPORTS',
  'VIEW_CONNECTION_STATUS',
];

function mapRow(row: Record<string, unknown>): AdminRecord {
  let perms: Permission[] = [];
  try {
    const parsed = JSON.parse(String(row.permissions || '[]'));
    if (Array.isArray(parsed)) {
      perms = parsed.filter((p): p is Permission => typeof p === 'string' && isValidPermission(p));
    }
  } catch {
    perms = [];
  }
  const role: AdminRole = row.role === 'OWNER' ? 'OWNER' : 'ADMIN';
  return {
    id: String(row.id),
    jid: String(row.jid),
    phone: String(row.phone),
    pushName: row.push_name ? String(row.push_name) : null,
    role,
    permissions: role === 'OWNER' ? [...ALL_PERMISSIONS] : perms,
    createdAt: String(row.created_at),
    createdBy: String(row.created_by),
    isActive: Boolean(row.is_active),
  };
}

export function ensureInitialOwner(): void {
  const rawOwner = appConfig.ownerJid || appConfig.adminJid || appConfig.waPhoneNumber;
  if (!rawOwner) return;
  const jid = normalizeJid(rawOwner);
  const phone = normalizePhone(jid);
  if (!jid || !phone) return;

  const db = getDb();
  const existing = db.prepare('SELECT id, role FROM admins WHERE jid = ? OR phone = ?').get(jid, phone) as
    | { id: string; role: string }
    | undefined;
  const now = new Date().toISOString();
  if (!existing) {
    db.prepare(`
      INSERT INTO admins (id, jid, phone, push_name, role, permissions, created_at, created_by, is_active)
      VALUES (?, ?, ?, ?, 'OWNER', ?, ?, 'SYSTEM_ENV', 1)
    `).run(crypto.randomUUID(), jid, phone, 'Owner', JSON.stringify(ALL_PERMISSIONS), now);
  } else if (existing.role !== 'OWNER') {
    db.prepare("UPDATE admins SET role = 'OWNER', permissions = ?, is_active = 1 WHERE id = ?").run(
      JSON.stringify(ALL_PERMISSIONS),
      existing.id
    );
  }
}

export function listAdmins(): AdminRecord[] {
  ensureInitialOwner();
  const db = getDb();
  const rows = db.prepare("SELECT * FROM admins ORDER BY CASE WHEN role = 'OWNER' THEN 0 ELSE 1 END, created_at ASC").all() as Array<
    Record<string, unknown>
  >;
  return rows.map(mapRow);
}

export function findAdminByJidOrPhone(jidOrPhone: string): AdminRecord | null {
  ensureInitialOwner();
  const normJid = normalizeJid(jidOrPhone);
  const phone = normalizePhone(jidOrPhone);
  if (!normJid && !phone) return null;

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM admins WHERE (jid = ? OR phone = ?) AND is_active = 1 LIMIT 1')
    .get(normJid, phone) as Record<string, unknown> | undefined;
  return row ? mapRow(row) : null;
}

export function hasPermission(jidOrPhone: string, permission: Permission): boolean {
  const admin = findAdminByJidOrPhone(jidOrPhone);
  if (!admin || !admin.isActive) return false;
  if (admin.role === 'OWNER') return true;
  return admin.permissions.includes(permission);
}

export function recordAuditLog(params: {
  actorJid: string;
  actorPhone: string;
  action: string;
  target: string;
  result: 'SUCCESS' | 'DENIED' | 'FAILED';
  details?: string;
}): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO audit_logs (actor_jid, actor_phone, action, target, result, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.actorJid,
    params.actorPhone,
    params.action,
    params.target,
    params.result,
    params.details ?? null,
    new Date().toISOString()
  );
}

export function listAuditLogs(limit = 100): AuditLogRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
    .all(Math.min(500, Math.max(1, limit))) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    actorJid: String(r.actor_jid),
    actorPhone: String(r.actor_phone),
    action: String(r.action),
    target: String(r.target),
    result: (r.result as AuditLogRecord['result']) || 'SUCCESS',
    details: r.details ? String(r.details) : null,
    createdAt: String(r.created_at),
  }));
}

export function addAdmin(params: {
  phoneOrJid: string;
  pushName?: string | null;
  permissions?: Permission[];
  actorJid: string;
  actorPhone: string;
}): { ok: boolean; admin?: AdminRecord; error?: string } {
  const jid = normalizeJid(params.phoneOrJid);
  const phone = normalizePhone(params.phoneOrJid);
  if (!jid || phone.length < 8 || phone.length > 16) {
    return { ok: false, error: 'Nomor WhatsApp atau JID tidak valid.' };
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM admins WHERE jid = ? OR phone = ?').get(jid, phone) as
    | Record<string, unknown>
    | undefined;

  const perms =
    params.permissions && params.permissions.length > 0
      ? params.permissions.filter(isValidPermission)
      : [...DEFAULT_ADMIN_PERMISSIONS];

  const now = new Date().toISOString();
  if (existing) {
    if (existing.role === 'OWNER') {
      return { ok: false, error: 'Owner sudah terdaftar dan tidak dapat diubah menjadi admin biasa.' };
    }
    db.prepare(`
      UPDATE admins SET is_active = 1, permissions = ?, push_name = COALESCE(?, push_name)
      WHERE id = ?
    `).run(JSON.stringify(perms), params.pushName ?? null, String(existing.id));

    const updated = db.prepare('SELECT * FROM admins WHERE id = ?').get(String(existing.id)) as Record<string, unknown>;
    recordAuditLog({
      actorJid: params.actorJid,
      actorPhone: params.actorPhone,
      action: 'REACTIVATE_ADMIN',
      target: phone,
      result: 'SUCCESS',
      details: `Permissions: ${perms.join(', ')}`,
    });
    return { ok: true, admin: mapRow(updated) };
  }

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO admins (id, jid, phone, push_name, role, permissions, created_at, created_by, is_active)
    VALUES (?, ?, ?, ?, 'ADMIN', ?, ?, ?, 1)
  `).run(id, jid, phone, params.pushName ?? null, JSON.stringify(perms), now, params.actorPhone || params.actorJid);

  const created = db.prepare('SELECT * FROM admins WHERE id = ?').get(id) as Record<string, unknown>;
  recordAuditLog({
    actorJid: params.actorJid,
    actorPhone: params.actorPhone,
    action: 'ADD_ADMIN',
    target: phone,
    result: 'SUCCESS',
    details: `Permissions: ${perms.join(', ')}`,
  });
  return { ok: true, admin: mapRow(created) };
}

export function removeAdmin(params: {
  phoneOrJid: string;
  actorJid: string;
  actorPhone: string;
}): { ok: boolean; error?: string } {
  const jid = normalizeJid(params.phoneOrJid);
  const phone = normalizePhone(params.phoneOrJid);
  const db = getDb();
  const existing = db.prepare('SELECT * FROM admins WHERE jid = ? OR phone = ?').get(jid, phone) as
    | Record<string, unknown>
    | undefined;

  if (!existing) {
    return { ok: false, error: 'Administrator tidak ditemukan.' };
  }
  if (existing.role === 'OWNER') {
    recordAuditLog({
      actorJid: params.actorJid,
      actorPhone: params.actorPhone,
      action: 'REMOVE_ADMIN',
      target: phone,
      result: 'DENIED',
      details: 'Attempted to remove OWNER',
    });
    return { ok: false, error: 'Owner tidak dapat dihapus atau diturunkan hak aksesnya.' };
  }

  db.prepare('DELETE FROM admins WHERE id = ?').run(String(existing.id));
  recordAuditLog({
    actorJid: params.actorJid,
    actorPhone: params.actorPhone,
    action: 'REMOVE_ADMIN',
    target: String(existing.phone),
    result: 'SUCCESS',
  });
  return { ok: true };
}

export function setAdminPermissions(params: {
  phoneOrJid: string;
  permissions: Permission[];
  actorJid: string;
  actorPhone: string;
}): { ok: boolean; admin?: AdminRecord; error?: string } {
  const jid = normalizeJid(params.phoneOrJid);
  const phone = normalizePhone(params.phoneOrJid);
  const db = getDb();
  const existing = db.prepare('SELECT * FROM admins WHERE jid = ? OR phone = ?').get(jid, phone) as
    | Record<string, unknown>
    | undefined;

  if (!existing) {
    return { ok: false, error: 'Administrator tidak ditemukan.' };
  }
  if (existing.role === 'OWNER') {
    return { ok: false, error: 'Owner secara otomatis memiliki seluruh hak akses.' };
  }

  const valid = Array.from(new Set(params.permissions.filter(isValidPermission)));
  db.prepare('UPDATE admins SET permissions = ? WHERE id = ?').run(JSON.stringify(valid), String(existing.id));
  const updated = db.prepare('SELECT * FROM admins WHERE id = ?').get(String(existing.id)) as Record<string, unknown>;
  recordAuditLog({
    actorJid: params.actorJid,
    actorPhone: params.actorPhone,
    action: 'SET_PERMISSIONS',
    target: String(existing.phone),
    result: 'SUCCESS',
    details: valid.join(', ') || 'NONE',
  });
  return { ok: true, admin: mapRow(updated) };
}
