import crypto from 'node:crypto';
import type { WASocket } from '@whiskeysockets/baileys';
import { appConfig } from '../config';
import { getDb } from '../db/database';
import {
  cleanPhoneDigits,
  countKnownPnLidMappings,
  extractPhoneFromPnJid,
  isLidJid,
  isPnJid,
  lookupMappingInDb,
  normalizeWhatsAppJid,
  persistPnLidMapping,
  sameWhatsAppIdentity,
  type SenderIdentity,
} from '../bot/senderIdentity';
import {
  ALL_PERMISSIONS,
  type AdminAccessDiagnostics,
  type AdminRecord,
  type AdminRole,
  type AuditLogRecord,
  type Permission,
} from '../../shared/types';

export function normalizePhone(input: string): string {
  return cleanPhoneDigits(input);
}

export function normalizeJid(input: string): string {
  return normalizeWhatsAppJid(input);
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
    pnJid: row.pn_jid ? String(row.pn_jid) : isPnJid(String(row.jid)) ? String(row.jid) : null,
    lidJid: row.lid_jid ? String(row.lid_jid) : isLidJid(String(row.jid)) ? String(row.jid) : null,
    aliasIdentity: row.alias_identity ? String(row.alias_identity) : null,
    lastResolvedAt: row.last_resolved_at ? String(row.last_resolved_at) : null,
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
  const lid = isLidJid(jid) ? jid : null;
  const pn = isPnJid(jid) ? jid : null;
  const phone = pn ? extractPhoneFromPnJid(pn) || normalizePhone(pn) : normalizePhone(jid);
  if (!jid || (!phone && !lid)) return;

  const db = getDb();
  const existing = db
    .prepare('SELECT id, role, pn_jid, lid_jid FROM admins WHERE jid = ? OR pn_jid = ? OR lid_jid = ? OR (? != \'\' AND phone = ?) LIMIT 1')
    .get(jid, pn || jid, lid || jid, phone, phone) as
    | { id: string; role: string; pn_jid?: string | null; lid_jid?: string | null }
    | undefined;
  const now = new Date().toISOString();
  if (!existing) {
    db.prepare(`
      INSERT INTO admins (id, jid, pn_jid, lid_jid, alias_identity, last_resolved_at, phone, push_name, role, permissions, created_at, created_by, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OWNER', ?, ?, 'SYSTEM_ENV', 1)
    `).run(
      crypto.randomUUID(),
      jid,
      pn,
      lid,
      appConfig.adminJid && appConfig.adminJid !== rawOwner ? normalizeJid(appConfig.adminJid) : null,
      now,
      phone,
      'Owner',
      JSON.stringify(ALL_PERMISSIONS),
      now
    );
  } else {
    if (existing.role !== 'OWNER') {
      db.prepare("UPDATE admins SET role = 'OWNER', permissions = ?, is_active = 1 WHERE id = ?").run(
        JSON.stringify(ALL_PERMISSIONS),
        existing.id
      );
    }
    if ((pn && !existing.pn_jid) || (lid && !existing.lid_jid)) {
      db.prepare('UPDATE admins SET pn_jid = COALESCE(pn_jid, ?), lid_jid = COALESCE(lid_jid, ?) WHERE id = ?').run(
        pn,
        lid,
        existing.id
      );
    }
  }
}

export function listAdmins(): AdminRecord[] {
  ensureInitialOwner();
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM admins ORDER BY CASE WHEN role = 'OWNER' THEN 0 ELSE 1 END, created_at ASC")
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapRow);
}

function enrichAdminIdentityCache(admin: AdminRecord, identity: SenderIdentity): AdminRecord {
  const nextPn = admin.pnJid || identity.pnJid;
  const nextLid = admin.lidJid || identity.lidJid;
  const now = new Date().toISOString();
  try {
    const db = getDb();
    db.prepare(`
      UPDATE admins SET
        pn_jid = COALESCE(?, pn_jid),
        lid_jid = COALESCE(?, lid_jid),
        last_resolved_at = ?
      WHERE id = ?
    `).run(nextPn || null, nextLid || null, now, admin.id);
    if (nextPn && nextLid) {
      persistPnLidMapping(nextPn, nextLid);
    }
  } catch {
    // Non-fatal
  }
  return {
    ...admin,
    pnJid: nextPn || null,
    lidJid: nextLid || null,
    lastResolvedAt: now,
  };
}

export function findAdminByIdentity(identity: SenderIdentity | string): AdminRecord | null {
  ensureInitialOwner();
  const db = getDb();
  const activeRows = db.prepare('SELECT * FROM admins WHERE is_active = 1').all() as Array<Record<string, unknown>>;

  if (typeof identity === 'string') {
    const raw = identity.trim();
    if (!raw) return null;
    const normJid = normalizeJid(raw);
    const phone = isLidJid(raw) ? '' : normalizePhone(raw);
    const mapped = normJid ? lookupMappingInDb(normJid) : { pnJid: null, lidJid: null };
    const candidates = [normJid, mapped.pnJid, mapped.lidJid].filter((x): x is string => Boolean(x));

    for (const row of activeRows) {
      const adm = mapRow(row);
      const admIds = [adm.jid, adm.pnJid, adm.lidJid, adm.aliasIdentity].filter((x): x is string => Boolean(x));
      if (candidates.some((c) => admIds.some((a) => sameWhatsAppIdentity(c, a)))) {
        return adm;
      }
      if (phone && !isLidJid(raw) && adm.phone === phone) {
        return adm;
      }
    }
    return null;
  }

  // Rich SenderIdentity matching: PN JID, LID JID, aliases, resolved phone, or same-user JID
  const candidates = new Set<string>(identity.candidateJids);
  if (identity.pnJid) candidates.add(identity.pnJid);
  if (identity.lidJid) candidates.add(identity.lidJid);
  if (identity.normalizedRawJid) candidates.add(identity.normalizedRawJid);

  for (const cand of Array.from(candidates)) {
    const mapped = lookupMappingInDb(cand);
    if (mapped.pnJid) candidates.add(mapped.pnJid);
    if (mapped.lidJid) candidates.add(mapped.lidJid);
  }

  const candList = Array.from(candidates);
  for (const row of activeRows) {
    const adm = mapRow(row);
    const admIds = [adm.jid, adm.pnJid, adm.lidJid, adm.aliasIdentity].filter((x): x is string => Boolean(x));
    const jidMatch = candList.some((c) => admIds.some((a) => sameWhatsAppIdentity(c, a)));
    const phoneMatch = Boolean(identity.phone && adm.phone && identity.phone === adm.phone);

    if (jidMatch || phoneMatch) {
      return enrichAdminIdentityCache(adm, identity);
    }
  }

  return null;
}

export function findAdminByJidOrPhone(jidOrPhone: string): AdminRecord | null {
  return findAdminByIdentity(jidOrPhone);
}

/**
 * Central admin authorization middleware supporting PN, LID, alias, normalized phone, and Owner override.
 */
export function checkAdminPermission(
  identityOrJid: SenderIdentity | string,
  requiredPermission?: Permission
): { allowed: boolean; admin: AdminRecord | null; reason?: string } {
  const admin = findAdminByIdentity(identityOrJid);
  if (!admin || !admin.isActive) {
    return { allowed: false, admin: null, reason: 'NOT_ADMIN' };
  }
  if (admin.role === 'OWNER') {
    return { allowed: true, admin };
  }
  if (!requiredPermission) {
    return { allowed: true, admin };
  }
  if (admin.permissions.includes(requiredPermission)) {
    return { allowed: true, admin };
  }
  return { allowed: false, admin, reason: `MISSING_PERMISSION:${requiredPermission}` };
}

export function hasPermission(identityOrJid: SenderIdentity | string, permission: Permission): boolean {
  return checkAdminPermission(identityOrJid, permission).allowed;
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
  pnJid?: string | null;
  lidJid?: string | null;
  aliasIdentity?: string | null;
}): { ok: boolean; admin?: AdminRecord; error?: string } {
  const rawInput = params.phoneOrJid.trim();
  const normalized = normalizeJid(rawInput);
  const inputIsLid = isLidJid(rawInput) || isLidJid(normalized);
  const mappedFromDb = normalized ? lookupMappingInDb(normalized) : { pnJid: null, lidJid: null };

  const pnJid =
    (params.pnJid ? normalizeJid(params.pnJid) : null) ||
    (!inputIsLid && isPnJid(normalized) ? normalized : null) ||
    mappedFromDb.pnJid ||
    null;

  const lidJid =
    (params.lidJid ? normalizeJid(params.lidJid) : null) ||
    (inputIsLid ? normalized : null) ||
    mappedFromDb.lidJid ||
    null;

  const phone = pnJid ? extractPhoneFromPnJid(pnJid) || normalizePhone(pnJid) : inputIsLid ? '' : normalizePhone(rawInput);
  const canonicalJid = pnJid || lidJid || normalized;

  if (!canonicalJid || (!inputIsLid && (phone.length < 8 || phone.length > 16))) {
    return { ok: false, error: 'Nomor WhatsApp atau JID tidak valid.' };
  }

  if (pnJid && lidJid) {
    persistPnLidMapping(pnJid, lidJid);
  }

  const db = getDb();
  const existing = db
    .prepare(
      "SELECT * FROM admins WHERE jid = ? OR pn_jid = ? OR lid_jid = ? OR (? != '' AND phone = ?) LIMIT 1"
    )
    .get(canonicalJid, pnJid || canonicalJid, lidJid || canonicalJid, phone, phone) as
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
      UPDATE admins SET
        is_active = 1,
        permissions = ?,
        pn_jid = COALESCE(?, pn_jid),
        lid_jid = COALESCE(?, lid_jid),
        alias_identity = COALESCE(?, alias_identity),
        last_resolved_at = ?,
        push_name = COALESCE(?, push_name)
      WHERE id = ?
    `).run(
      JSON.stringify(perms),
      pnJid,
      lidJid,
      params.aliasIdentity || null,
      now,
      params.pushName ?? null,
      String(existing.id)
    );

    const updated = db.prepare('SELECT * FROM admins WHERE id = ?').get(String(existing.id)) as Record<string, unknown>;
    recordAuditLog({
      actorJid: params.actorJid,
      actorPhone: params.actorPhone,
      action: 'REACTIVATE_ADMIN',
      target: phone || canonicalJid,
      result: 'SUCCESS',
      details: `Permissions: ${perms.join(', ')}`,
    });
    return { ok: true, admin: mapRow(updated) };
  }

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO admins (id, jid, pn_jid, lid_jid, alias_identity, last_resolved_at, phone, push_name, role, permissions, created_at, created_by, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ADMIN', ?, ?, ?, 1)
  `).run(
    id,
    canonicalJid,
    pnJid,
    lidJid,
    params.aliasIdentity || null,
    now,
    phone || lidJid || canonicalJid,
    params.pushName ?? null,
    JSON.stringify(perms),
    now,
    params.actorPhone || params.actorJid
  );

  const created = db.prepare('SELECT * FROM admins WHERE id = ?').get(id) as Record<string, unknown>;
  recordAuditLog({
    actorJid: params.actorJid,
    actorPhone: params.actorPhone,
    action: 'ADD_ADMIN',
    target: phone || canonicalJid,
    result: 'SUCCESS',
    details: `Permissions: ${perms.join(', ')}${lidJid ? ' [LID linked]' : ''}`,
  });
  return { ok: true, admin: mapRow(created) };
}

/**
 * Resolves WhatsApp existence and PN<->LID mapping via live Baileys socket when connected,
 * then persists full PN + LID identity fields to the Admin Registry.
 */
export async function addAdminWithSocketResolution(params: {
  phoneOrJid: string;
  pushName?: string | null;
  permissions?: Permission[];
  actorJid: string;
  actorPhone: string;
  sock?: WASocket | null;
}): Promise<{ ok: boolean; admin?: AdminRecord; error?: string; waRegistered?: boolean | null }> {
  const normalized = normalizeJid(params.phoneOrJid);
  let pnJid: string | null = isPnJid(normalized) ? normalized : null;
  let lidJid: string | null = isLidJid(normalized) ? normalized : null;
  let waRegistered: boolean | null = null;

  const sock = params.sock;
  if (sock) {
    if (pnJid && typeof sock.onWhatsApp === 'function') {
      try {
        const results = await sock.onWhatsApp(pnJid);
        const match = Array.isArray(results) ? results[0] : undefined;
        if (match) {
          waRegistered = Boolean(match.exists);
          if (match.jid && isPnJid(match.jid)) {
            pnJid = normalizeJid(match.jid);
          }
          const matchLid = (match as { lid?: string }).lid;
          if (matchLid && isLidJid(matchLid)) {
            lidJid = normalizeJid(matchLid);
          }
        }
      } catch {
        // Non-fatal if USync unavailable
      }
    }

    if (pnJid && !lidJid && sock.signalRepository?.lidMapping?.getLIDForPN) {
      try {
        const resolvedLid = await sock.signalRepository.lidMapping.getLIDForPN(pnJid);
        if (resolvedLid && isLidJid(resolvedLid)) {
          lidJid = normalizeJid(resolvedLid);
        }
      } catch {
        // Non-fatal
      }
    }

    if (lidJid && !pnJid && sock.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const resolvedPn = await sock.signalRepository.lidMapping.getPNForLID(lidJid);
        if (resolvedPn && isPnJid(resolvedPn)) {
          pnJid = normalizeJid(resolvedPn);
        }
      } catch {
        // Non-fatal
      }
    }
  }

  const res = addAdmin({
    phoneOrJid: params.phoneOrJid,
    pushName: params.pushName,
    permissions: params.permissions,
    actorJid: params.actorJid,
    actorPhone: params.actorPhone,
    pnJid,
    lidJid,
  });

  return { ...res, waRegistered };
}

export function removeAdmin(params: {
  phoneOrJid: string;
  actorJid: string;
  actorPhone: string;
}): { ok: boolean; error?: string } {
  const target = findAdminByIdentity(params.phoneOrJid);
  if (!target) {
    return { ok: false, error: 'Administrator tidak ditemukan.' };
  }
  if (target.role === 'OWNER') {
    recordAuditLog({
      actorJid: params.actorJid,
      actorPhone: params.actorPhone,
      action: 'REMOVE_ADMIN',
      target: target.phone,
      result: 'DENIED',
      details: 'Attempted to remove OWNER',
    });
    return { ok: false, error: 'Owner tidak dapat dihapus atau diturunkan hak aksesnya.' };
  }

  const db = getDb();
  db.prepare('DELETE FROM admins WHERE id = ?').run(target.id);
  recordAuditLog({
    actorJid: params.actorJid,
    actorPhone: params.actorPhone,
    action: 'REMOVE_ADMIN',
    target: target.phone,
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
  const target = findAdminByIdentity(params.phoneOrJid);
  if (!target) {
    return { ok: false, error: 'Administrator tidak ditemukan.' };
  }
  if (target.role === 'OWNER') {
    return { ok: false, error: 'Owner secara otomatis memiliki seluruh hak akses.' };
  }

  const db = getDb();
  const valid = Array.from(new Set(params.permissions.filter(isValidPermission)));
  db.prepare('UPDATE admins SET permissions = ? WHERE id = ?').run(JSON.stringify(valid), target.id);
  const updated = db.prepare('SELECT * FROM admins WHERE id = ?').get(target.id) as Record<string, unknown>;
  recordAuditLog({
    actorJid: params.actorJid,
    actorPhone: params.actorPhone,
    action: 'SET_PERMISSIONS',
    target: target.phone,
    result: 'SUCCESS',
    details: valid.join(', ') || 'NONE',
  });
  return { ok: true, admin: mapRow(updated) };
}

export function getAdminAccessDiagnostics(): AdminAccessDiagnostics {
  const admins = listAdmins();
  const owner = admins.find((a) => a.role === 'OWNER' && a.isActive) || null;
  const db = getDb();
  const lastDenied = db
    .prepare(
      "SELECT actor_jid, action, details, created_at FROM audit_logs WHERE result = 'DENIED' ORDER BY id DESC LIMIT 1"
    )
    .get() as { actor_jid: string; action: string; details: string | null; created_at: string } | undefined;

  return {
    ownerConfigured: Boolean(owner),
    ownerPhone: owner?.phone || null,
    ownerPnJid: owner?.pnJid || null,
    ownerLidJid: owner?.lidJid || null,
    totalAdmins: admins.length,
    activeAdmins: admins.filter((a) => a.isActive).length,
    lidMappedAdmins: admins.filter((a) => Boolean(a.lidJid)).length,
    knownPnLidMappingsCount: countKnownPnLidMappings(),
    permissionsSummary: admins.map((a) => ({
      id: a.id,
      role: a.role,
      phone: a.phone,
      hasPnJid: Boolean(a.pnJid),
      hasLidJid: Boolean(a.lidJid),
      permissionCount: a.role === 'OWNER' ? ALL_PERMISSIONS.length : a.permissions.length,
      lastResolvedAt: a.lastResolvedAt || null,
    })),
    lastAuthFailure: lastDenied
      ? {
          actorJid: lastDenied.actor_jid,
          action: lastDenied.action,
          details: lastDenied.details,
          createdAt: lastDenied.created_at,
        }
      : null,
  };
}
