/**
 * Provider registry. This is the seam that keeps the music engine independent
 * of YouTube: services ask the registry, never a concrete provider.
 *
 * Only providers that are actually implemented are registered. There is no
 * stub "Spotify" or "Apple Music" entry pretending to exist.
 */

import type { CacheLike } from './youtube.ts';
import { YouTubeProvider, YOUTUBE_CAPABILITIES } from './youtube.ts';
import type { Capabilities, DiscoveryProvider, LyricsProvider, MetadataProvider, ProviderId } from './types.ts';

export const LOCAL_CAPABILITIES: Capabilities = {
  playback: 'audio',
  backgroundAudio: true, // locally owned files, no third-party terms apply
  offline: true,
  adFree: true,
  seek: true,
  volume: true,
  rate: true,
  lyrics: true,
};

/** No legally distributable lyrics source is configured by default. */
class UnconfiguredLyricsProvider implements LyricsProvider {
  readonly id = 'none';
  readonly available = false;
  async get(): Promise<null> {
    return null;
  }
}

export interface ProviderRegistry {
  discovery(id: ProviderId): DiscoveryProvider | null;
  metadata(id: ProviderId): MetadataProvider | null;
  capabilities(id: ProviderId): Capabilities | null;
  lyrics: LyricsProvider;
  /** Public capability report for the UI. */
  report(): Record<string, Capabilities>;
  youtube: YouTubeProvider;
}

export function createProviders(options: {
  youtubeApiKey: string | null;
  cache: CacheLike;
  fetcher?: typeof fetch;
}): ProviderRegistry {
  const youtube = new YouTubeProvider(options.youtubeApiKey, options.cache, options.fetcher);

  return {
    youtube,
    discovery(id) {
      if (id === 'youtube') return youtube.configured ? youtube : null;
      return null;
    },
    metadata(id) {
      if (id === 'youtube') return youtube.configured ? youtube : null;
      return null;
    },
    capabilities(id) {
      if (id === 'youtube') return YOUTUBE_CAPABILITIES;
      if (id === 'local') return LOCAL_CAPABILITIES;
      return null;
    },
    lyrics: new UnconfiguredLyricsProvider(),
    report() {
      return {
        youtube: YOUTUBE_CAPABILITIES,
        // Registered capability only: the local-file provider is a documented
        // extension point, not a shipped feature, and the UI says so.
        local: LOCAL_CAPABILITIES,
      };
    },
  };
}

export { QuotaError, ProviderUnavailableError } from './youtube.ts';
export type { Capabilities, SearchHit, SearchPage, TrackDetail } from './types.ts';
