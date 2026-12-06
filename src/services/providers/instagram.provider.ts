import type { PlatformProvider, ProviderResolveOutcome } from './provider.interface';

const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am']);

export const NON_DOWNLOADABLE_PROVIDER_MESSAGE =
  'Maaf, sumber link ini belum mendukung pengambilan video secara langsung. Kamu bisa mengirimkan file video aslinya melalui WhatsApp.';

export const instagramProvider: PlatformProvider = {
  id: 'instagram',
  displayName: 'Instagram Reels / Post',
  capability: 'METADATA_ONLY',
  supportedFeatures: ['URL Recognition', 'Honest Unsupported Notice'],
  notes: 'Instagram memerlukan autentikasi Meta API/login untuk mengunduh media; pengambilan langsung tanpa izin dinonaktifkan.',
  matches(url: URL): boolean {
    return INSTAGRAM_HOSTS.has(url.hostname.toLowerCase());
  },
  async resolve(): Promise<ProviderResolveOutcome> {
    return {
      ok: false,
      provider: 'instagram',
      capability: 'METADATA_ONLY',
      reason: NON_DOWNLOADABLE_PROVIDER_MESSAGE,
    };
  },
};
