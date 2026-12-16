import type {
  AdminAccessDiagnostics,
  AdminRecord,
  AuditLogRecord,
  BotConfig,
  BroadcastRecipientRecord,
  BroadcastRecord,
  BugReportRecord,
  BugStatus,
  DashboardOverview,
  JobStatus,
  MediaSessionRecord,
  NativeSoundStickerTelemetry,
  Permission,
  PlatformProviderId,
  ProviderStatusRecord,
  SessionState,
  SoundStickerCompatibility,
  StickerJobRecord,
  StudioMonitorData,
  SystemHealthSnapshot,
  SystemUpdateState,
  UpdateHistoryRecord,
  UserRecord,
} from '../shared/types';

export interface AuthStateInfo {
  mode: 'bootstrap' | 'login';
  usernameHint: string;
  envManaged: boolean;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // Non-JSON response
  }
  if (!res.ok) {
    throw new ApiError(res.status, (data.error as string) || `Request gagal (${res.status})`);
  }
  return data as T;
}

export const api = {
  getAuthState: () => requestJson<AuthStateInfo>('/api/auth/state'),
  bootstrapAdmin: (username: string, password: string) =>
    requestJson<{ username: string; token: string; expiresAt: string }>('/api/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  login: (username: string, password: string) =>
    requestJson<{ username: string; token: string; expiresAt: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  getOverview: (token: string) => requestJson<DashboardOverview>('/api/dashboard/overview', {}, token),

  runSoundStickerSelfTest: (token: string) =>
    requestJson<{ telemetry: NativeSoundStickerTelemetry; compatibility: SoundStickerCompatibility }>(
      '/api/sound-sticker/test',
      { method: 'POST' },
      token
    ),

  getStudioMonitor: (token: string) => requestJson<StudioMonitorData>('/api/studio/monitor', {}, token),

  toggleStudio: (token: string, enabled?: boolean) =>
    requestJson<{ studioEnabled: boolean; config: BotConfig }>(
      '/api/studio/toggle',
      {
        method: 'POST',
        body: JSON.stringify(typeof enabled === 'boolean' ? { enabled } : {}),
      },
      token
    ),

  listSessions: (token: string, state: SessionState | 'ACTIVE' | 'ALL' = 'ACTIVE', limit = 60) =>
    requestJson<{
      sessions: MediaSessionRecord[];
      summary: DashboardOverview['sessionsSummary'];
    }>(`/api/sessions?state=${encodeURIComponent(state)}&limit=${limit}`, {}, token),

  cancelSession: (token: string, sessionId: string) =>
    requestJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST' }, token),

  listProviders: (token: string) =>
    requestJson<{ providers: ProviderStatusRecord[] }>('/api/providers', {}, token),

  toggleProvider: (token: string, provider: PlatformProviderId, enabled: boolean) =>
    requestJson<{ provider: ProviderStatusRecord }>(
      `/api/providers/${encodeURIComponent(provider)}`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) },
      token
    ),

  requestPairingCode: (token: string, phoneNumber: string) =>
    requestJson<{ ok: boolean; pairingCode?: string; whatsapp: DashboardOverview['whatsapp'] }>(
      '/api/whatsapp/pair',
      { method: 'POST', body: JSON.stringify({ phoneNumber }) },
      token
    ),
  switchQrFallback: (token: string) =>
    requestJson<{ ok: boolean; whatsapp: DashboardOverview['whatsapp'] }>(
      '/api/whatsapp/qr-fallback',
      { method: 'POST' },
      token
    ),
  reconnectWhatsApp: (token: string) =>
    requestJson<{ ok: boolean }>('/api/whatsapp/reconnect', { method: 'POST' }, token),
  disconnectWhatsApp: (token: string, clearAuth: boolean) =>
    requestJson<{ ok: boolean }>(
      '/api/whatsapp/disconnect',
      { method: 'POST', body: JSON.stringify({ clearAuth }) },
      token
    ),

  listUsers: (
    token: string,
    params: { search?: string; filter?: string; sort?: string; order?: string; page?: number; pageSize?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.filter) qs.set('filter', params.filter);
    if (params.sort) qs.set('sort', params.sort);
    if (params.order) qs.set('order', params.order);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return requestJson<{
      users: UserRecord[];
      total: number;
      page: number;
      pageSize: number;
      stats: {
        totalUsers: number;
        activeToday: number;
        activeWeek: number;
        newToday: number;
        newMonth: number;
        totalUsage: number;
        totalSuccess: number;
        totalFailed: number;
        topMediaType: string;
        peakHour: string;
      };
    }>(`/api/users?${qs.toString()}`, {}, token);
  },

  getUserDetail: (token: string, id: string) =>
    requestJson<{ user: UserRecord; jobs: StickerJobRecord[] }>(`/api/users/${encodeURIComponent(id)}`, {}, token),

  deleteUser: (token: string, id: string) =>
    requestJson<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' }, token),

  downloadUsersCsv: async (token: string) => {
    const res = await fetch('/api/users/export.csv', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new ApiError(res.status, 'Gagal mengunduh CSV.');
    return res.text();
  },

  listJobs: (
    token: string,
    limitOrParams: number | { search?: string; status?: JobStatus | 'ALL'; inputType?: string; limit?: number } = 20
  ) => {
    const params = typeof limitOrParams === 'number' ? { limit: limitOrParams } : limitOrParams;
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.search) qs.set('search', params.search);
    if (params.status && params.status !== 'ALL') qs.set('status', params.status);
    if (params.inputType && params.inputType !== 'ALL') qs.set('inputType', params.inputType);
    return requestJson<{ jobs: StickerJobRecord[] }>(`/api/jobs?${qs.toString()}`, {}, token);
  },

  cancelJob: (token: string, jobId: string) =>
    requestJson<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }, token),

  listAdmins: (token: string) => requestJson<{ admins: AdminRecord[] }>('/api/admins', {}, token),
  addAdmin: (token: string, payload: { phone: string; pushName?: string; permissions: Permission[] }) =>
    requestJson<{ admin: AdminRecord }>('/api/admins', { method: 'POST', body: JSON.stringify(payload) }, token),
  updateAdminPermissions: (token: string, phone: string, permissions: Permission[]) =>
    requestJson<{ admin: AdminRecord }>(
      `/api/admins/${encodeURIComponent(phone)}/permissions`,
      { method: 'PATCH', body: JSON.stringify({ permissions }) },
      token
    ),
  removeAdmin: (token: string, phone: string) =>
    requestJson<{ ok: boolean }>(`/api/admins/${encodeURIComponent(phone)}`, { method: 'DELETE' }, token),
  listAuditLogs: (token: string) => requestJson<{ logs: AuditLogRecord[] }>('/api/audit-logs?limit=100', {}, token),

  listBroadcasts: (token: string) =>
    requestJson<{ broadcasts: BroadcastRecord[]; eligibleRecipients: number }>('/api/broadcasts', {}, token),
  createBroadcast: (token: string, message: string, confirmImmediately = false) =>
    requestJson<{ broadcast: BroadcastRecord; targetCount: number }>(
      '/api/broadcasts',
      { method: 'POST', body: JSON.stringify({ message, confirmImmediately }) },
      token
    ),
  confirmBroadcast: (token: string, id: string) =>
    requestJson<{ broadcast: BroadcastRecord }>(`/api/broadcasts/${encodeURIComponent(id)}/confirm`, { method: 'POST' }, token),
  cancelBroadcast: (token: string, id: string) =>
    requestJson<{ ok: boolean }>(`/api/broadcasts/${encodeURIComponent(id)}/cancel`, { method: 'POST' }, token),
  getBroadcastRecipients: (token: string, id: string) =>
    requestJson<{ recipients: BroadcastRecipientRecord[] }>(
      `/api/broadcasts/${encodeURIComponent(id)}/recipients`,
      {},
      token
    ),

  listBugs: (token: string, status: BugStatus | 'ALL' = 'ALL') =>
    requestJson<{ bugs: BugReportRecord[]; stats: Record<BugStatus | 'TOTAL', number> }>(
      `/api/bugs?status=${encodeURIComponent(status)}`,
      {},
      token
    ),
  updateBug: (token: string, bugId: string, payload: { status?: BugStatus; adminNote?: string }) =>
    requestJson<{ bug: BugReportRecord }>(
      `/api/bugs/${encodeURIComponent(bugId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      token
    ),

  getConfig: (token: string) => requestJson<{ config: BotConfig }>('/api/config', {}, token),
  updateConfig: (token: string, payload: Partial<BotConfig>) =>
    requestJson<{ config: BotConfig }>('/api/config', { method: 'PUT', body: JSON.stringify(payload) }, token),
  resetWelcome: (token: string) =>
    requestJson<{ config: BotConfig }>('/api/config/reset-welcome', { method: 'POST' }, token),
  createBackup: (token: string) =>
    requestJson<{ ok: boolean; filename: string; sizeBytes: number }>('/api/system/backup', { method: 'POST' }, token),
  runCleanup: (token: string) =>
    requestJson<{ ok: boolean; deletedJobs: number; deletedPreviews: number }>(
      '/api/system/cleanup',
      { method: 'POST' },
      token
    ),

  getUpdates: (token: string) =>
    requestJson<{
      state: SystemUpdateState;
      history: UpdateHistoryRecord[];
      qualityGate: {
        passed: boolean;
        nodeVersion: string;
        nodeSupported: boolean;
        lockfilePresent: boolean;
        nativeSoundStickerOk: boolean;
        mediaEngineReady: boolean;
        databaseIntegrityOk: boolean;
        details: string[];
      };
    }>('/api/updates', {}, token),

  checkUpdates: (token: string) =>
    requestJson<{
      state: SystemUpdateState;
      historyEntry: UpdateHistoryRecord;
      policy: { decision: string; reason: string; requiresOwnerApproval: boolean };
    }>('/api/updates/check', { method: 'POST' }, token),

  rollbackUpdates: (token: string, reason: string) =>
    requestJson<{ ok: boolean; message: string }>(
      '/api/updates/rollback',
      { method: 'POST', body: JSON.stringify({ reason }) },
      token
    ),

  getSystemHealth: (token: string) =>
    requestJson<{ health: SystemHealthSnapshot }>('/api/system/health', {}, token),

  getAdminDiagnostics: (token: string) =>
    requestJson<{ diagnostics: AdminAccessDiagnostics }>('/api/admins/diagnostics', {}, token),
};
