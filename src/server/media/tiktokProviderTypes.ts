export interface ResolvedVideoSource {
  providerName: string;
  title: string;
  videoBuffer: Buffer;
  audioBuffer?: Buffer;
  sourceUrl: string;
  mimeType: string;
}

export interface VideoProvider {
  name: string;
  supports(url: URL): boolean;
  resolve(url: URL): Promise<ResolvedVideoSource>;
}
