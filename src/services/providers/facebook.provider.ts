import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';
import { NON_DOWNLOADABLE_PROVIDER_MESSAGE } from './instagram.provider';

const FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'fb.watch',
  'www.fb.watch',
]);

export const facebookProvider: PlatformProvider = {
  id: 'facebook',
  displayName: 'Facebook / FB Watch',
  capability: 'UNSUPPORTED',
  supportedFeatures: ['URL Recognition'],
  notes: 'Video Facebook membutuhkan izin akses Graph API / login resmi dan belum mendukung ekstraksi video langsung.',
  matches(url: URL): boolean {
    return FACEBOOK_HOSTS.has(url.hostname.toLowerCase());
  },
  async resolve(): Promise<ProviderResolveOutcome> {
    return {
      ok: false,
      provider: 'facebook',
      capability: 'UNSUPPORTED',
      reason: NON_DOWNLOADABLE_PROVIDER_MESSAGE,
    };
  },
};
