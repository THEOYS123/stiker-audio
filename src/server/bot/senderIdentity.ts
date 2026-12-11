import {
  areJidsSameUser,
  isHostedLidUser,
  isHostedPnUser,
  isJidGroup,
  isLidUser,
  isPnUser,
  jidDecode,
  jidNormalizedUser,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { getDb } from '../db/database';

export type ChatContextType = 'private' | 'group' | 'broadcast' | 'unknown';

export interface SenderIdentity {
  chatJid: string;
  chatType: ChatContextType;
  rawSenderJid: string;
  normalizedRawJid: string;
  pnJid: string | null;
  lidJid: string | null;
  phone: string | null;
  addressingMode: string | null;
  canonicalJid: string;
  candidateJids: string[];
  resolutionSource: string;
}

export function cleanPhoneDigits(input: string | null | undefined): string {
  if (!input) return '';
  const left = input.trim().split('@')[0].split(':')[0];
  let digits = left.replace(/\D/g, '');
  if (digits.startsWith('0')) {
    digits = '62' + digits.slice(1);
  }
  return digits;
}

export function normalizeWhatsAppJid(input: string | null | undefined): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';

  if (trimmed.includes('@')) {
    const decoded = jidDecode(trimmed);
    if (decoded?.user) {
      if (isLidUser(trimmed) || isHostedLidUser(trimmed) || decoded.server === 'lid' || decoded.server === 'hosted.lid') {
        return `${decoded.user}@lid`;
      }
      if (isPnUser(trimmed) || isHostedPnUser(trimmed) || decoded.server === 's.whatsapp.net' || decoded.server === 'c.us' || decoded.server === 'hosted') {
        const phone = cleanPhoneDigits(decoded.user);
        return phone ? `${phone}@s.whatsapp.net` : jidNormalizedUser(trimmed);
      }
      if (isJidGroup(trimmed) || decoded.server === 'g.us') {
        return `${decoded.user}@g.us`;
      }
    }
    try {
      return jidNormalizedUser(trimmed);
    } catch {
      return trimmed;
    }
  }

  const digits = cleanPhoneDigits(trimmed);
  return digits ? `${digits}@s.whatsapp.net` : '';
}

export function extractPhoneFromPnJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  if (isLidJid(jid)) return null;
  const normalized = normalizeWhatsAppJid(jid);
  if (!normalized.endsWith('@s.whatsapp.net')) return null;
  const digits = cleanPhoneDigits(normalized);
  return digits.length >= 6 ? digits : null;
}

export function isLidJid(jid: string | null | undefined): boolean {
  if (!jid) return false;
  return Boolean(isLidUser(jid) || isHostedLidUser(jid) || jid.endsWith('@lid') || jid.endsWith('@hosted.lid'));
}

export function isPnJid(jid: string | null | undefined): boolean {
  if (!jid) return false;
  return Boolean(
    isPnUser(jid) ||
      isHostedPnUser(jid) ||
      jid.endsWith('@s.whatsapp.net') ||
      jid.endsWith('@c.us') ||
      jid.endsWith('@hosted')
  );
}

export function sameWhatsAppIdentity(jidA: string | null | undefined, jidB: string | null | undefined): boolean {
  if (!jidA || !jidB) return false;
  const normA = normalizeWhatsAppJid(jidA);
  const normB = normalizeWhatsAppJid(jidB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  try {
    return areJidsSameUser(normA, normB);
  } catch {
    return false;
  }
}

export function persistPnLidMapping(pnJid: string | null | undefined, lidJid: string | null | undefined): void {
  const normPn = normalizeWhatsAppJid(pnJid);
  const normLid = normalizeWhatsAppJid(lidJid);
  if (!normPn || !normLid || !isPnJid(normPn) || !isLidJid(normLid)) return;
  const phone = extractPhoneFromPnJid(normPn);
  const now = new Date().toISOString();

  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO pn_lid_mappings (pn_jid, lid_jid, phone, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(pn_jid, lid_jid) DO UPDATE SET
        phone = COALESCE(excluded.phone, pn_lid_mappings.phone),
        updated_at = excluded.updated_at
    `).run(normPn, normLid, phone, now);
  } catch {
    // Non-fatal if DB isn't initialized yet
  }
}

export function lookupMappingInDb(jidOrPhone: string): { pnJid: string | null; lidJid: string | null } {
  try {
    const db = getDb();
    const norm = normalizeWhatsAppJid(jidOrPhone);
    const digits = isLidJid(jidOrPhone) ? '' : cleanPhoneDigits(jidOrPhone);
    const row = db
      .prepare('SELECT pn_jid, lid_jid FROM pn_lid_mappings WHERE pn_jid = ? OR lid_jid = ? OR (? != \'\' AND phone = ?) ORDER BY updated_at DESC LIMIT 1')
      .get(norm, norm, digits, digits) as { pn_jid?: string; lid_jid?: string } | undefined;
    return {
      pnJid: row?.pn_jid || null,
      lidJid: row?.lid_jid || null,
    };
  } catch {
    return { pnJid: null, lidJid: null };
  }
}

export function countKnownPnLidMappings(): number {
  try {
    const db = getDb();
    const row = db.prepare('SELECT COUNT(*) as cnt FROM pn_lid_mappings').get() as { cnt: number };
    return row.cnt || 0;
  } catch {
    return 0;
  }
}

/**
 * Central sender identity resolver for Baileys 7.x PN + LID addressing.
 * Handles DM & group messages (`remoteJid`, `remoteJidAlt`, `participant`, `participantAlt`),
 * Baileys `signalRepository.lidMapping` (`getPNForLID`, `getLIDForPN`), and persisted DB mappings.
 */
export async function resolveSenderIdentity(msg: WAMessage, sock?: WASocket | null): Promise<SenderIdentity> {
  const key = msg.key || {};
  const chatJid = key.remoteJid || '';
  const chatType: ChatContextType = isJidGroup(chatJid)
    ? 'group'
    : chatJid === 'status@broadcast'
      ? 'broadcast'
      : isPnJid(chatJid) || isLidJid(chatJid)
        ? 'private'
        : 'unknown';

  const rawSenderJid = (chatType === 'group' ? key.participant : key.participant || chatJid) || chatJid;
  const normalizedRawJid = normalizeWhatsAppJid(rawSenderJid);
  const addressingMode = key.addressingMode || null;

  let pnJid: string | null = null;
  let lidJid: string | null = null;
  const sources: string[] = [];

  const inspectCandidate = (raw: string | undefined | null, label: string) => {
    if (!raw) return;
    const norm = normalizeWhatsAppJid(raw);
    if (!norm) return;
    if (isPnJid(norm) && !pnJid) {
      pnJid = norm;
      sources.push(`${label}:pn`);
    } else if (isLidJid(norm) && !lidJid) {
      lidJid = norm;
      sources.push(`${label}:lid`);
    }
  };

  inspectCandidate(rawSenderJid, 'sender');
  inspectCandidate(key.participantAlt, 'participantAlt');
  if (chatType === 'private') {
    inspectCandidate(key.remoteJidAlt, 'remoteJidAlt');
  }

  // If incoming message carried BOTH PN and LID alternates, persist immediately
  if (pnJid && lidJid) {
    persistPnLidMapping(pnJid, lidJid);
    try {
      await sock?.signalRepository?.lidMapping?.storeLIDPNMappings?.([{ lid: lidJid, pn: pnJid }]);
    } catch {
      // Non-fatal
    }
  }

  // Query Baileys lidMapping repository when one side is missing
  const lidMapping = sock?.signalRepository?.lidMapping;
  if (lidJid && !pnJid) {
    try {
      const mappedPn = await lidMapping?.getPNForLID?.(lidJid);
      if (mappedPn) {
        const norm = normalizeWhatsAppJid(mappedPn);
        if (isPnJid(norm)) {
          pnJid = norm;
          sources.push('signalMapping:getPNForLID');
          persistPnLidMapping(pnJid, lidJid);
        }
      }
    } catch {
      // Ignore lookup failures
    }
  }

  if (pnJid && !lidJid) {
    // Check SQLite cache first to avoid unnecessary USync network traffic on every message
    const dbMap = lookupMappingInDb(pnJid);
    if (dbMap.lidJid) {
      lidJid = dbMap.lidJid;
      sources.push('dbMapping:lid');
    } else if (lidMapping?.getLIDForPN) {
      try {
        const mappedLid = await lidMapping.getLIDForPN(pnJid);
        if (mappedLid) {
          const norm = normalizeWhatsAppJid(mappedLid);
          if (isLidJid(norm)) {
            lidJid = norm;
            sources.push('signalMapping:getLIDForPN');
            persistPnLidMapping(pnJid, lidJid);
          }
        }
      } catch {
        // Ignore lookup failures
      }
    }
  }

  // Fallback to SQLite pn_lid_mappings if still missing PN for a LID
  if (lidJid && !pnJid) {
    const dbMap = lookupMappingInDb(lidJid);
    if (dbMap.pnJid) {
      pnJid = dbMap.pnJid;
      sources.push('dbMapping:pn');
    }
  }

  // Also check admins table directly for pre-associated lid_jid -> pn_jid
  if (lidJid && !pnJid) {
    try {
      const db = getDb();
      const admRow = db
        .prepare('SELECT pn_jid, jid FROM admins WHERE (lid_jid = ? OR jid = ? OR alias_identity = ?) AND is_active = 1 LIMIT 1')
        .get(lidJid, lidJid, lidJid) as { pn_jid?: string; jid?: string } | undefined;
      if (admRow?.pn_jid && isPnJid(admRow.pn_jid)) {
        pnJid = normalizeWhatsAppJid(admRow.pn_jid);
        sources.push('adminRegistry:pn');
      } else if (admRow?.jid && isPnJid(admRow.jid)) {
        pnJid = normalizeWhatsAppJid(admRow.jid);
        sources.push('adminRegistry:jid');
      }
    } catch {
      // Ignore
    }
  }

  const phone = extractPhoneFromPnJid(pnJid);
  const canonicalJid = pnJid || normalizedRawJid || lidJid || rawSenderJid;

  const candidateSet = new Set<string>();
  for (const val of [
    normalizedRawJid,
    pnJid,
    lidJid,
    key.participant ? normalizeWhatsAppJid(key.participant) : null,
    key.participantAlt ? normalizeWhatsAppJid(key.participantAlt) : null,
    chatType === 'private' ? normalizeWhatsAppJid(key.remoteJid) : null,
    chatType === 'private' && key.remoteJidAlt ? normalizeWhatsAppJid(key.remoteJidAlt) : null,
  ]) {
    if (val) candidateSet.add(val);
  }

  return {
    chatJid,
    chatType,
    rawSenderJid,
    normalizedRawJid,
    pnJid,
    lidJid,
    phone,
    addressingMode,
    canonicalJid,
    candidateJids: Array.from(candidateSet),
    resolutionSource: sources.join(' + ') || (lidJid ? 'lid_unmapped' : 'raw'),
  };
}
