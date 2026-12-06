export const ALL_PERMISSIONS = [
  'MANAGE_ADMINS',
  'VIEW_USERS',
  'VIEW_USER_ACTIVITY',
  'VIEW_STATISTICS',
  'MANAGE_BOT_CONFIG',
  'MANAGE_WELCOME',
  'SEND_BROADCAST',
  'VIEW_BUG_REPORTS',
  'MANAGE_BUG_REPORTS',
  'VIEW_CONNECTION_STATUS',
  'MANAGE_SYSTEM',
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

export type AdminRole = 'OWNER' | 'ADMIN';

export interface AdminRecord {
  id: string;
  jid: string;
  phone: string;
  pushName: string | null;
  role: AdminRole;
  permissions: Permission[];
  createdAt: string;
  createdBy: string;
  isActive: boolean;
}

export interface UserRecord {
  id: string;
  jid: string;
  phone: string;
  pushName: string | null;
  firstSeen: string;
  lastSeen: string;
  totalUsage: number;
  successfulJobs: number;
  failedJobs: number;
  soundStickerCount: number;
  animatedStickerCount: number;
  staticStickerCount: number;
  tiktokCount: number;
  videoCount: number;
  imageCount: number;
  audioCount: number;
  announcementOptIn: boolean;
  welcomeSent: boolean;
  status: 'ACTIVE' | 'BLOCKED';
}

export type InputType = 'tiktok' | 'video' | 'video_audio' | 'image' | 'image_audio' | 'audio' | 'url';
export type OutputType = 'sound_sticker' | 'animated_sticker' | 'static_sticker' | 'fallback_sticker_audio';
export type JobStatus = 'QUEUED' | 'PROCESSING' | 'UPLOADING' | 'SENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED';

export type CropMode = 'FIT' | 'FILL' | 'CENTER';
export type QualityPreset = 'SMALL' | 'BALANCED' | 'HIGH';
export type AudioSourceMode = 'original' | 'replacement' | 'attached' | 'none';

export type SessionState =
  | 'MEDIA_RECEIVED'
  | 'AWAITING_MEDIA_CHOICE'
  | 'AWAITING_AUDIO'
  | 'AWAITING_FINAL_CONFIRMATION'
  | 'QUEUED'
  | 'PROCESSING'
  | 'UPLOADING'
  | 'SENDING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED';

export type SessionInputMediaType = 'video' | 'image' | 'url_video' | 'url_image';
export type SessionSelectedMode =
  | 'animated_sticker'
  | 'static_sticker'
  | 'sound_sticker_original'
  | 'sound_sticker_replace'
  | 'sound_sticker_image';

export interface MediaSessionRecord {
  sessionId: string;
  userId: string;
  userJid: string;
  chatJid: string;
  userPhone?: string;
  userPushName?: string | null;
  originalMessageId: string | null;
  promptMessageId: string | null;
  inputMediaType: SessionInputMediaType;
  sourcePlatform: string;
  sourceUrl: string | null;
  sessionState: SessionState;
  selectedMode: SessionSelectedMode | null;
  mediaPath: string | null;
  audioPath: string | null;
  audioSource: AudioSourceMode;
  replacementEnabled: boolean;
  hasOriginalAudio: boolean;
  trimStart: number | null;
  trimEnd: number | null;
  cropMode: CropMode;
  qualityPreset: QualityPreset;
  jobId: string | null;
  mediaSize: number | null;
  durationSeconds: number | null;
  createdAt: string;
  expiresAt: string;
  updatedAt: string;
}

export interface StickerUserSettings {
  userId: string;
  preferredQuality: QualityPreset;
  preferredCrop: CropMode;
  announcementOptIn: boolean;
  updatedAt: string;
}

export type PlatformProviderId =
  | 'tiktok'
  | 'instagram'
  | 'facebook'
  | 'youtube'
  | 'twitter'
  | 'pinterest'
  | 'direct-media';

export type ProviderCapability = 'SUPPORTED' | 'SUPPORTED_WITH_AUTH' | 'METADATA_ONLY' | 'UNSUPPORTED';

export interface ProviderStatusRecord {
  provider: PlatformProviderId;
  displayName: string;
  capability: ProviderCapability;
  enabled: boolean;
  supportedFeatures: string[];
  notes: string;
  lastChecked: string | null;
  lastSuccess: string | null;
  lastError: string | null;
  successCount: number;
  errorCount: number;
}

export interface NativeSoundStickerTelemetry {
  lastSuccessAt: string | null;
  lastSuccessJobId: string | null;
  lastFailureAt: string | null;
  lastFailureReason: string | null;
  lastFailureJobId: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestDetails: string | null;
}

export interface StickerJobRecord {
  jobId: string;
  sessionId?: string | null;
  userId: string;
  userPhone?: string;
  userPushName?: string | null;
  inputType: InputType;
  sourceType: string;
  sourcePlatform?: string | null;
  outputType: OutputType;
  audioMode?: AudioSourceMode | null;
  soundEnabled: boolean;
  soundMode: 'native_field_134' | 'native_experimental' | 'fallback_separate' | 'none';
  inputFileSize: number | null;
  outputFileSize: number | null;
  dimensions: string | null;
  durationSeconds: number | null;
  audioInfo: string | null;
  processingTimeMs: number | null;
  status: JobStatus;
  errorCode: string | null;
  errorMessage: string | null;
  previewPath: string | null;
  canRetry?: boolean;
  trimRange?: string | null;
  cropMode?: CropMode | null;
  qualityPreset?: QualityPreset | null;
  createdAt: string;
  completedAt: string | null;
}

export type BroadcastStatus = 'PENDING_CONFIRMATION' | 'QUEUED' | 'SENDING' | 'COMPLETED' | 'CANCELLED' | 'FAILED';

export interface BroadcastRecord {
  broadcastId: string;
  message: string;
  createdBy: string;
  totalRecipients: number;
  successful: number;
  failed: number;
  skipped: number;
  status: BroadcastStatus;
  createdAt: string;
  completedAt: string | null;
}

export interface BroadcastRecipientRecord {
  id: number;
  broadcastId: string;
  userId: string;
  jid: string;
  phone: string;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  attempts: number;
  errorMessage: string | null;
  updatedAt: string;
}

export type BugStatus = 'NEW' | 'REVIEWING' | 'IN_PROGRESS' | 'RESOLVED' | 'REJECTED';

export interface BugReportRecord {
  bugId: string;
  userId: string;
  reporterPhone: string;
  reporterName: string | null;
  category: string;
  description: string;
  relatedJobId: string | null;
  diagnosticSummary: string | null;
  status: BugStatus;
  adminNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BotConfig {
  botName: string;
  welcomeTitle: string;
  welcomeMessage: string;
  description: string;
  footer: string;
  infoText: string;
  language: 'id' | 'en';
  communicationStyle: 'friendly' | 'formal';
  soundStickersEnabled: boolean;
  soundStickerNativeOnly: boolean;
  soundStickerAllowFallback: boolean;
  mediaConfirmationEnabled: boolean;
  defaultVideoMode: 'animated_sticker' | 'sound_sticker_original';
  defaultImageMode: 'static_sticker' | 'sound_sticker_image';
  sessionTtlSeconds: number;
  maxVideoSizeMb: number;
  maxImageSizeMb: number;
  maxAudioSizeMb: number;
  maxStickerDuration: number;
  maxConcurrentJobsPerUser: number;
  cooldownSeconds: number;
  maxQueueSize: number;
  defaultCropMode: CropMode;
  defaultQualityPreset: QualityPreset;
  maintenanceMode: boolean;
  retentionDays: number;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: number;
  actorJid: string;
  actorPhone: string;
  action: string;
  target: string;
  result: 'SUCCESS' | 'DENIED' | 'FAILED';
  details: string | null;
  createdAt: string;
}

export type ConnectionState = 'connected' | 'disconnected' | 'connecting' | 'reconnecting';

export interface SoundStickerCompatibility {
  baileysVersion: string;
  nativeProtoField134: boolean;
  stickerAudioField26: boolean;
  normalizeUnwrapsField134: boolean;
  roundTripVerified: boolean;
  experimentalWireEncoderReady: boolean;
  configuredEnabled: boolean;
  nativeOnly: boolean;
  allowFallback: boolean;
  activeMode: 'native_field_134' | 'fallback_sticker_plus_audio' | 'disabled' | 'incompatible';
  configValid: boolean;
  configErrors: string[];
  notes: string;
}

export interface MediaCapabilities {
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  libwebpAnim: boolean;
  libopus: boolean;
  sharpAvailable: boolean;
}

export interface WhatsAppRuntimeStatus {
  connectionState: ConnectionState;
  pairingMethod: 'pairing_code' | 'qr_fallback' | 'stored_session';
  pairingCode: string | null;
  pairingCodeRequestedAt: string | null;
  pairingPhone: string | null;
  qrDataUrl: string | null;
  connectedJid: string | null;
  connectedPhone: string | null;
  lastDisconnectReason: string | null;
  reconnectAttempts: number;
  hasRegisteredAuth: boolean;
}

export interface DashboardOverview {
  botConfig: BotConfig;
  appVersion: string;
  uptimeSeconds: number;
  whatsapp: WhatsAppRuntimeStatus;
  mediaCapabilities: MediaCapabilities;
  soundStickerCompatibility: SoundStickerCompatibility;
  nativeSoundStickerTelemetry: NativeSoundStickerTelemetry;
  providersSummary: {
    total: number;
    enabled: number;
    supported: number;
  };
  sessionsSummary: {
    totalActive: number;
    awaitingChoice: number;
    awaitingAudio: number;
    processing: number;
    queued: number;
    expiredRecent: number;
  };
  processing: {
    totalSuccess: number;
    totalFailed: number;
    activeProcessing: number;
    queued: number;
    activeSessions: number;
  };
  system: {
    backend: 'healthy';
    mediaEngine: 'ready' | 'degraded';
    whatsapp: ConnectionState;
    storage: {
      dataDir: string;
      writable: boolean;
      dbSizeBytes: number;
    };
  };
  administration: {
    adminCount: number;
    userCount: number;
    activeUsers7d: number;
    newUsersToday: number;
    bugReportCount: number;
    openBugCount: number;
    broadcastCount: number;
  };
}
