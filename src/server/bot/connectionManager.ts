import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  isJidBroadcast,
  isJidStatusBroadcast,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type CacheStore,
  type WAMessage,
  type WASocket,
  type WAVersion,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import { appConfig } from '../config';
import { logger, sanitizeErrorMessage } from '../logger';
import { listAdmins, normalizePhone } from '../services/adminService';
import {
  detectProtocolMismatch,
  markWaVersionWorking,
  recordProtocolMismatchEvent,
  resolveCompatibleWaVersion,
} from '../../services/update/compatibility.manager';
import { persistPnLidMapping } from './senderIdentity';
import type { WhatsAppRuntimeStatus } from '../../shared/types';

export type IncomingMessageHandler = (sock: WASocket, messages: WAMessage[]) => Promise<void>;

export type DisconnectAction = 'logout' | 'intentional_stop' | 'restart_required' | 'reconnect';

export interface BaileysLoggerLike {
  level: string;
  child(obj: Record<string, unknown>): BaileysLoggerLike;
  trace(obj: unknown, msg?: string): void;
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export function isStreamRestart515Log(obj: unknown, msg?: string): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const record = obj as Record<string, unknown>;
  const fullErrorNode = record.fullErrorNode as { tag?: unknown; attrs?: { code?: unknown } } | undefined;
  const reasonNode = record.reasonNode as { attrs?: { code?: unknown } } | undefined;

  const fullCode = fullErrorNode?.attrs?.code;
  const reasonCode = reasonNode?.attrs?.code;

  if (String(fullCode) === '515' || String(reasonCode) === '515') {
    return true;
  }

  if (msg === 'stream errored out' && fullErrorNode?.tag === 'stream:error' && String(fullCode) === '515') {
    return true;
  }

  if (typeof record.trace === 'string' && record.trace.includes('Stream Errored (restart required)')) {
    return true;
  }

  return false;
}

export function isAppStateMissingKeyLog(obj: unknown, msg?: string): boolean {
  if (typeof msg === 'string' && msg.includes('blocked on missing key')) {
    return true;
  }
  if (!obj || typeof obj !== 'object') return false;
  const record = obj as Record<string, unknown>;
  const errStr = typeof record.error === 'string' ? record.error : '';
  return errStr.includes('failed to find key') && errStr.includes('to decode');
}

const TRANSIENT_DECRYPT_PATTERNS = [
  'No session found to decrypt message',
  'No SenderKeyRecord found for decryption',
  'No session record',
  'Key used already or never filled',
  'Received message with old counter',
  'InvalidMessageException',
  'Bad MAC',
];

export function extractLogErrorMessage(errVal: unknown): string {
  if (!errVal) return '';
  if (errVal instanceof Error) return errVal.message || errVal.name || '';
  if (typeof errVal === 'string') return errVal;
  if (typeof errVal === 'object') {
    const rec = errVal as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message) return rec.message;
    if (rec.err) return extractLogErrorMessage(rec.err);
    if (rec.error) return extractLogErrorMessage(rec.error);
    if (Object.keys(rec).length === 0) return '';
    return sanitizeErrorMessage(errVal);
  }
  return String(errVal);
}

export function isTransientDecryptErrorMessage(errText: string): boolean {
  if (!errText) return false;
  return TRANSIENT_DECRYPT_PATTERNS.some((pattern) => errText.includes(pattern));
}

export function isNewsletterAckErrorLog(obj: unknown, msg?: string): boolean {
  if (msg !== 'received error in ack' || !obj || typeof obj !== 'object') return false;
  const rec = obj as Record<string, unknown>;
  const attrs = rec.attrs as { from?: unknown } | undefined;
  return typeof attrs?.from === 'string' && attrs.from.endsWith('@newsletter');
}

export function isTransientDecryptErrorLog(obj: unknown, msg?: string): boolean {
  if (msg !== 'failed to decrypt message' || !obj || typeof obj !== 'object') return false;
  const rec = obj as Record<string, unknown>;
  const errMsg = extractLogErrorMessage(rec.err ?? rec.error);
  return isTransientDecryptErrorMessage(errMsg);
}

export function classifyTransactionRollbackLog(
  obj: unknown,
  msg?: string
): { transient: boolean; reason: string } | null {
  if (msg !== 'transaction failed, rolling back') return null;
  const rec = (obj && typeof obj === 'object' ? obj : {}) as Record<string, unknown>;
  const reason = extractLogErrorMessage(rec.error ?? rec.err);
  if (isTransientDecryptErrorMessage(reason)) {
    return { transient: true, reason };
  }
  return {
    transient: false,
    reason: reason || 'Signal store transaction rolled back',
  };
}

export function classifyDisconnectAction(
  statusCode: number | undefined,
  intentionalStop: boolean
): DisconnectAction {
  if (statusCode === DisconnectReason.loggedOut) {
    return 'logout';
  }
  if (intentionalStop) {
    return 'intentional_stop';
  }
  if (statusCode === DisconnectReason.restartRequired) {
    return 'restart_required';
  }
  return 'reconnect';
}

export function createBaileysLogger(baseLogger: BaileysLoggerLike): BaileysLoggerLike {
  const forward = (
    fn: (obj: unknown, msg?: string) => void,
    obj: unknown,
    msg?: string
  ): void => {
    if (msg !== undefined) {
      fn.call(baseLogger, obj, msg);
    } else {
      fn.call(baseLogger, obj);
    }
  };

  return {
    get level() {
      return baseLogger.level;
    },
    set level(value: string) {
      baseLogger.level = value;
    },
    child(bindings: Record<string, unknown>) {
      return createBaileysLogger(baseLogger.child(bindings));
    },
    trace(obj: unknown, msg?: string) {
      forward(baseLogger.trace, obj, msg);
    },
    debug(obj: unknown, msg?: string) {
      forward(baseLogger.debug, obj, msg);
    },
    info(obj: unknown, msg?: string) {
      if (isStreamRestart515Log(obj, msg)) {
        baseLogger.info(
          { code: '515' },
          'WhatsApp connection cycling for required stream restart (code 515)'
        );
        return;
      }
      if (isAppStateMissingKeyLog(obj, msg)) {
        const rec = (obj && typeof obj === 'object' ? obj : {}) as Record<string, unknown>;
        baseLogger.info(
          { collection: rec.name, attempt: rec.attempt, version: rec.version },
          'Waiting for WhatsApp app-state sync key share; retrying snapshot'
        );
        return;
      }
      if (msg === 'connection errored' && obj && typeof obj === 'object' && 'trace' in obj) {
        const traceText = String((obj as Record<string, unknown>).trace || '');
        const firstLine = traceText.split('\n')[0]?.replace(/^Error:\s*/i, '').trim() || 'socket_closed';
        baseLogger.info({ reason: firstLine }, 'WhatsApp socket disconnected; connection handler managing recovery');
        return;
      }
      forward(baseLogger.info, obj, msg);
    },
    warn(obj: unknown, msg?: string) {
      if (isAppStateMissingKeyLog(obj, msg)) {
        const rec = (obj && typeof obj === 'object' ? obj : {}) as Record<string, unknown>;
        baseLogger.info(
          { collection: rec.name, attempt: rec.attempt, version: rec.version, parked: true },
          'App-state sync collection parked until key share arrives from primary device'
        );
        return;
      }
      if (isNewsletterAckErrorLog(obj, msg)) {
        const attrs = ((obj as Record<string, unknown>)?.attrs || {}) as Record<string, unknown>;
        baseLogger.info(
          { from: attrs.from, msgId: attrs.id, code: attrs.error },
          'Ignored WhatsApp channel/newsletter ack error'
        );
        return;
      }
      forward(baseLogger.warn, obj, msg);
    },
    error(obj: unknown, msg?: string) {
      if (isStreamRestart515Log(obj, msg)) {
        baseLogger.info(
          { code: '515' },
          'WhatsApp requested expected stream restart (code 515) after pairing'
        );
        return;
      }
      if (isAppStateMissingKeyLog(obj, msg)) {
        const rec = (obj && typeof obj === 'object' ? obj : {}) as Record<string, unknown>;
        baseLogger.info(
          { collection: rec.name, attempt: rec.attempt, version: rec.version },
          'App-state sync waiting for sync key share'
        );
        return;
      }
      if (isTransientDecryptErrorLog(obj, msg)) {
        const rec = (obj && typeof obj === 'object' ? obj : {}) as Record<string, unknown>;
        const key = (rec.key && typeof rec.key === 'object' ? rec.key : {}) as Record<string, unknown>;
        const errMsg = extractLogErrorMessage(rec.err ?? rec.error);
        baseLogger.info(
          {
            chatJid: key.remoteJid,
            senderJid: rec.author || key.participant,
            messageType: rec.messageType,
            reason: errMsg,
          },
          'Waiting for Signal/group sender key retry to decrypt message'
        );
        return;
      }
      const rollbackInfo = classifyTransactionRollbackLog(obj, msg);
      if (rollbackInfo) {
        if (rollbackInfo.transient) {
          baseLogger.info(
            { reason: rollbackInfo.reason },
            'Signal key transaction rolled back; Baileys retry recovery will handle it'
          );
        } else {
          baseLogger.error({ err: rollbackInfo.reason }, msg);
        }
        return;
      }
      forward(baseLogger.error, obj, msg);
    },
  };
}

class InMemoryTtlCacheStore implements CacheStore {
  private readonly store = new Map<string, { value: unknown; expiresAt: number }>();
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 2000
  ) {}

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T): void {
    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  del(key: string): void {
    this.store.delete(key);
  }

  flushAll(): void {
    this.store.clear();
  }
}

class WhatsAppConnectionManager {
  private sock: WASocket | null = null;
  private isStarting = false;
  private intentionalStop = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pairingTimer: NodeJS.Timeout | null = null;
  private pendingCredsSave: Promise<void> = Promise.resolve();
  private startedAtMs: number | null = null;
  private activeWaVersion: WAVersion | null = null;
  private lastMismatchAlertAtMs = 0;
  private messageHandler: IncomingMessageHandler | null = null;
  private readonly msgRetryCounterCache = new InMemoryTtlCacheStore(60 * 60 * 1000, 2000);
  private readonly recentMessageCache = new InMemoryTtlCacheStore(30 * 60 * 1000, 600);

  private status: WhatsAppRuntimeStatus = {
    connectionState: 'disconnected',
    pairingMethod: 'pairing_code',
    pairingCode: null,
    pairingCodeRequestedAt: null,
    pairingPhone: appConfig.waPhoneNumber || null,
    qrDataUrl: null,
    connectedJid: null,
    connectedPhone: null,
    lastDisconnectReason: null,
    reconnectAttempts: 0,
    hasRegisteredAuth: false,
    waWebVersion: null,
    waWebSource: null,
    compatibilityStatus: null,
    lastConnectionUpdateAt: null,
    lastIncomingMessageAt: null,
    lastHandledMessageAt: null,
    lastSuccessConnectAt: null,
    lastFailedConnectAt: null,
  };

  setMessageHandler(handler: IncomingMessageHandler): void {
    this.messageHandler = handler;
  }

  getSocket(): WASocket | null {
    return this.sock;
  }

  getStatus(includeSensitivePairingCode = false): WhatsAppRuntimeStatus {
    const hasAuthCreds = fs.existsSync(path.join(appConfig.authDir, 'creds.json'));
    return {
      ...this.status,
      hasRegisteredAuth: this.status.hasRegisteredAuth || hasAuthCreds,
      pairingCode: includeSensitivePairingCode ? this.status.pairingCode : null,
      qrDataUrl: includeSensitivePairingCode ? this.status.qrDataUrl : null,
    };
  }

  getUptimeSeconds(): number {
    if (!this.startedAtMs || this.status.connectionState !== 'connected') {
      return Math.floor(process.uptime());
    }
    return Math.floor((Date.now() - this.startedAtMs) / 1000);
  }

  async sendOwnerAlert(text: string): Promise<boolean> {
    if (!this.sock || this.status.connectionState !== 'connected') {
      return false;
    }
    try {
      const admins = listAdmins();
      const owner = admins.find((a) => a.role === 'OWNER' && a.isActive) || admins.find((a) => a.isActive);
      const targetJid = owner?.pnJid || owner?.jid;
      if (!targetJid) return false;
      await this.sock.sendMessage(targetJid, { text });
      return true;
    } catch {
      return false;
    }
  }

  async start(options: { phoneNumber?: string; preferQrFallback?: boolean } = {}): Promise<void> {
    if (this.isStarting || this.sock) {
      logger.info('WhatsApp socket start skipped because a socket is already active or starting');
      return;
    }

    this.isStarting = true;
    this.intentionalStop = false;
    this.clearTimers();

    const phone = normalizePhone(options.phoneNumber || this.status.pairingPhone || appConfig.waPhoneNumber || '');
    if (phone) {
      this.status.pairingPhone = phone;
    }

    this.status.connectionState = this.status.reconnectAttempts > 0 ? 'reconnecting' : 'connecting';
    this.status.lastDisconnectReason = null;

    try {
      fs.mkdirSync(appConfig.authDir, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(appConfig.authDir);
      this.status.hasRegisteredAuth = Boolean(state.creds?.registered);

      const compatResolution = await resolveCompatibleWaVersion();
      const waVersion = compatResolution.version;
      this.activeWaVersion = waVersion;
      this.status.waWebVersion = compatResolution.versionString;
      this.status.waWebSource = compatResolution.source;
      this.status.compatibilityStatus = compatResolution.compatibilityStatus;
      logger.info(
        {
          waVersion,
          source: compatResolution.source,
          compatibilityStatus: compatResolution.compatibilityStatus,
        },
        'Resolved compatible WhatsApp Web version'
      );

      const baileysLogger = createBaileysLogger(
        logger.child({ module: 'baileys' }) as unknown as BaileysLoggerLike
      );
      const keysLogger = createBaileysLogger(
        logger.child({ module: 'baileys-keys' }) as unknown as BaileysLoggerLike
      );

      const sock = makeWASocket({
        version: waVersion,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, keysLogger),
        },
        logger: baileysLogger,
        browser: Browsers.ubuntu('Chrome'),
        printQRInTerminal: false,
        markOnlineOnConnect: true,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        msgRetryCounterCache: this.msgRetryCounterCache,
        shouldIgnoreJid: (jid) => Boolean(isJidStatusBroadcast(jid) || isJidBroadcast(jid)),
        getMessage: async (key) => {
          if (!key?.remoteJid || !key?.id) return undefined;
          return this.recentMessageCache.get(`${key.remoteJid}:${key.id}`);
        },
      });

      this.sock = sock;
      let pairingRequestedForSocket = false;

      sock.ev.on('creds.update', () => {
        if (this.sock !== sock) return;
        this.pendingCredsSave = this.pendingCredsSave
          .then(() => saveCreds())
          .then(() => {
            this.status.hasRegisteredAuth = Boolean(state.creds?.registered);
          })
          .catch((err) => {
            logger.warn({ err: sanitizeErrorMessage(err) }, 'Failed to persist WhatsApp credentials');
          });
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;
        this.status.lastConnectionUpdateAt = new Date().toISOString();

        // Prioritize Pairing Code if unregistered and phone number is configured
        if (
          !state.creds?.registered &&
          !options.preferQrFallback &&
          this.status.pairingPhone &&
          !pairingRequestedForSocket &&
          (qr || connection === 'connecting')
        ) {
          pairingRequestedForSocket = true;
          this.pairingTimer = setTimeout(async () => {
            this.pairingTimer = null;
            if (!this.sock || this.sock !== sock || state.creds?.registered) return;
            try {
              const code = await sock.requestPairingCode(this.status.pairingPhone!);
              if (this.sock !== sock) return;
              this.status.pairingMethod = 'pairing_code';
              this.status.pairingCode = code;
              this.status.pairingCodeRequestedAt = new Date().toISOString();
              this.status.qrDataUrl = null;
              logger.info(
                { phoneEnding: this.status.pairingPhone?.slice(-4) },
                'WhatsApp pairing code generated (view in authenticated admin dashboard or Railway logs)'
              );
              console.log(`[STICKER SOUND BOT] Pairing Code (${this.status.pairingPhone}): ${code}`);
            } catch (err) {
              if (this.sock !== sock) return;
              logger.warn(
                { err: sanitizeErrorMessage(err) },
                'Pairing code request failed; QR fallback remains available'
              );
              this.status.pairingMethod = 'qr_fallback';
            }
          }, 1500);
          this.pairingTimer.unref();
        }

        // QR fallback when pairing code is unavailable/failed or explicitly requested
        if (qr && (!this.status.pairingPhone || options.preferQrFallback || this.status.pairingMethod === 'qr_fallback')) {
          try {
            this.status.pairingMethod = 'qr_fallback';
            this.status.qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
          } catch (err) {
            logger.warn({ err: sanitizeErrorMessage(err) }, 'Failed to render QR fallback image');
          }
        }

        if (connection === 'open') {
          this.status.connectionState = 'connected';
          this.status.reconnectAttempts = 0;
          this.status.pairingCode = null;
          this.status.qrDataUrl = null;
          this.status.hasRegisteredAuth = true;
          this.status.lastDisconnectReason = null;
          this.status.connectedJid = sock.user?.id || null;
          this.status.connectedPhone = sock.user?.id ? normalizePhone(sock.user.id) : this.status.pairingPhone;
          this.status.pairingMethod = 'stored_session';
          this.status.lastSuccessConnectAt = new Date().toISOString();
          this.status.compatibilityStatus = 'COMPATIBLE';
          this.startedAtMs = Date.now();
          if (this.activeWaVersion) {
            markWaVersionWorking(this.activeWaVersion);
          }
          logger.info({ connectedPhone: this.status.connectedPhone }, 'WhatsApp connection established');
        } else if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
          const reasonMsg = sanitizeErrorMessage(lastDisconnect?.error || 'Connection closed');

          if (this.pairingTimer) {
            clearTimeout(this.pairingTimer);
            this.pairingTimer = null;
          }

          this.sock = null;

          const action = classifyDisconnectAction(statusCode, this.intentionalStop);
          if (action === 'logout') {
            this.status.lastDisconnectReason = reasonMsg;
            this.status.lastFailedConnectAt = new Date().toISOString();
            this.status.connectionState = 'disconnected';
            this.status.connectedJid = null;
            this.status.connectedPhone = null;
            this.status.hasRegisteredAuth = false;
            this.status.pairingCode = null;
            this.status.qrDataUrl = null;
            logger.warn('WhatsApp logged out; clearing stored auth credentials');
            this.clearAuthFiles();
            return;
          }

          if (action === 'intentional_stop') {
            this.status.connectionState = 'disconnected';
            return;
          }

          if (action === 'restart_required') {
            logger.info('WhatsApp stream restart required (515); flushing credentials and restarting socket cleanly');
            this.status.connectionState = 'connecting';
            this.status.reconnectAttempts = 0;
            this.status.pairingCode = null;
            this.status.qrDataUrl = null;
            this.status.lastDisconnectReason = null;
            await this.pendingCredsSave;
            this.scheduleImmediateRestart();
            return;
          }

          this.status.lastDisconnectReason = reasonMsg;
          this.status.lastFailedConnectAt = new Date().toISOString();

          if (detectProtocolMismatch(statusCode, reasonMsg)) {
            this.status.compatibilityStatus = 'MISMATCH_DETECTED';
            recordProtocolMismatchEvent(`${statusCode ?? 'unknown'}: ${reasonMsg}`);
            logger.warn({ statusCode, reasonMsg }, 'Detected possible WhatsApp protocol / WA Web version mismatch');
            if (Date.now() - this.lastMismatchAlertAtMs > 15 * 60 * 1000) {
              this.lastMismatchAlertAtMs = Date.now();
            }
          }

          this.scheduleReconnect();
        }
      });

      sock.ev.on('lid-mapping.update', ({ lid, pn }) => {
        if (this.sock !== sock) return;
        persistPnLidMapping(pn, lid);
      });

      sock.ev.on('messages.upsert', async (event) => {
        if (this.sock !== sock) return;
        for (const incoming of event.messages) {
          if (incoming.key?.remoteJid && incoming.key?.id && incoming.message) {
            this.recentMessageCache.set(`${incoming.key.remoteJid}:${incoming.key.id}`, incoming.message);
          }
        }
        if (event.type !== 'notify' || !this.messageHandler) return;
        this.status.lastIncomingMessageAt = new Date().toISOString();
        try {
          await this.messageHandler(sock, event.messages);
          this.status.lastHandledMessageAt = new Date().toISOString();
        } catch (err) {
          logger.error({ err: sanitizeErrorMessage(err) }, 'Unhandled error inside messageHandler');
        }
      });
    } catch (err) {
      this.status.connectionState = 'disconnected';
      this.status.lastDisconnectReason = sanitizeErrorMessage(err);
      this.status.lastFailedConnectAt = new Date().toISOString();
      this.sock = null;
      logger.error({ err: this.status.lastDisconnectReason }, 'Failed to start WhatsApp socket');
      if (!this.intentionalStop) {
        this.scheduleReconnect();
      }
    } finally {
      this.isStarting = false;
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pairingTimer) {
      clearTimeout(this.pairingTimer);
      this.pairingTimer = null;
    }
  }

  private scheduleImmediateRestart(delayMs = 250): void {
    if (this.reconnectTimer || this.intentionalStop) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.intentionalStop) return;
      if (this.isStarting) {
        this.scheduleImmediateRestart(150);
        return;
      }
      void this.start();
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.intentionalStop) return;
    this.status.reconnectAttempts += 1;
    const delayMs = Math.min(60_000, 2000 * Math.pow(2, Math.min(5, this.status.reconnectAttempts - 1)));
    this.status.connectionState = 'reconnecting';
    logger.info({ delayMs, attempt: this.status.reconnectAttempts }, 'Scheduling WhatsApp reconnect');

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.start();
    }, delayMs);
    this.reconnectTimer.unref();
  }

  async requestNewPairingCode(phoneNumber: string): Promise<{ ok: boolean; pairingCode?: string; error?: string }> {
    const cleanPhone = normalizePhone(phoneNumber);
    if (cleanPhone.length < 8 || cleanPhone.length > 16) {
      return { ok: false, error: 'Nomor WhatsApp tidak valid. Gunakan format internasional (contoh: 6281234567890).' };
    }

    this.status.pairingPhone = cleanPhone;
    this.status.pairingMethod = 'pairing_code';

    if (this.sock && !this.status.hasRegisteredAuth) {
      try {
        const code = await this.sock.requestPairingCode(cleanPhone);
        this.status.pairingCode = code;
        this.status.pairingCodeRequestedAt = new Date().toISOString();
        this.status.qrDataUrl = null;
        console.log(`[STICKER SOUND BOT] Pairing Code (${cleanPhone}): ${code}`);
        return { ok: true, pairingCode: code };
      } catch (err) {
        return { ok: false, error: sanitizeErrorMessage(err) };
      }
    }

    // Restart socket cleanly to initiate pairing
    await this.stop(false);
    this.clearAuthFiles();
    await this.start({ phoneNumber: cleanPhone, preferQrFallback: false });

    // Wait briefly (up to 6s) for pairing code generation
    for (let i = 0; i < 12; i++) {
      if (this.status.pairingCode) {
        return { ok: true, pairingCode: this.status.pairingCode };
      }
      await new Promise((res) => setTimeout(res, 500));
    }

    return {
      ok: Boolean(this.status.pairingCode || this.status.qrDataUrl),
      pairingCode: this.status.pairingCode || undefined,
      error: this.status.pairingCode ? undefined : 'Pairing code sedang diproses atau beralih ke QR fallback.',
    };
  }

  async switchToQrFallback(): Promise<void> {
    await this.stop(false);
    this.clearAuthFiles();
    this.status.pairingMethod = 'qr_fallback';
    await this.start({ preferQrFallback: true });
  }

  async stop(clearAuth = false): Promise<void> {
    this.intentionalStop = true;
    this.clearTimers();

    const prevSock = this.sock;
    this.sock = null;

    if (prevSock) {
      try {
        if (clearAuth) {
          await prevSock.logout().catch(() => {});
        }
        prevSock.end(undefined);
      } catch {
        // Ignore close errors
      }
    }
    if (clearAuth) {
      this.clearAuthFiles();
    }
    this.status.connectionState = 'disconnected';
    this.status.pairingCode = null;
    this.status.qrDataUrl = null;
    this.status.connectedJid = null;
    this.status.connectedPhone = null;
  }

  private clearAuthFiles(): void {
    try {
      if (fs.existsSync(appConfig.authDir)) {
        fs.rmSync(appConfig.authDir, { recursive: true, force: true });
        fs.mkdirSync(appConfig.authDir, { recursive: true });
      }
      this.status.hasRegisteredAuth = false;
    } catch (err) {
      logger.warn({ err: sanitizeErrorMessage(err) }, 'Failed to clear auth files');
    }
  }

  async sendTextMessage(jid: string, text: string): Promise<void> {
    if (!this.sock || this.status.connectionState !== 'connected') {
      throw new Error('WhatsApp belum terhubung.');
    }
    await this.sock.sendMessage(jid, { text });
  }
}

export const whatsappManager = new WhatsAppConnectionManager();
