import type { PlatformProviderId, ProviderCapability } from '../../shared/types';

export interface ProviderMediaResult {
  provider: PlatformProviderId;
  mediaKind: 'video' | 'image' | 'audio';
  title: string;
  author?: string;
  videoBuffer?: Buffer;
  imageBuffer?: Buffer;
  audioBuffer?: Buffer;
  sourceUrl: string;
  mimeType: string;
}

export interface ProviderResolveOutcome {
  ok: boolean;
  provider: PlatformProviderId;
  capability: ProviderCapability;
  media?: ProviderMediaResult;
  metadata?: {
    title?: string;
    author?: string;
    thumbnailUrl?: string;
  };
  reason?: string;
}

export interface PlatformProvider {
  id: PlatformProviderId;
  displayName: string;
  capability: ProviderCapability;
  supportedFeatures: string[];
  notes: string;
  matches(url: URL): boolean;
  resolve(url: URL): Promise<ProviderResolveOutcome>;
}
