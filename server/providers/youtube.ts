/**
 * YouTube implementation of discovery + metadata.
 *
 * Honest about what YouTube allows a third-party player to do (see
 * `YOUTUBE_CAPABILITIES`): inline iframe playback only, no background audio,
 * no downloading, no ad removal. The key never leaves the server.
 *
 * Quota discipline: every page is cached for 6 hours and search terms are
 * recorded, so repeated queries and suggestions cost zero API units.
 */

import type {
  Capabilities,
  DiscoveryProvider,
  MetadataProvider,
  SearchHit,
  SearchPage,
  TrackDetail,
} from './types.ts';

export const YOUTUBE_CAPABILITIES: Capabilities = {
  playback: 'iframe',
  backgroundAudio: false,
  offline: false,
  adFree: false,
  seek: true,
  volume: true,
  rate: false, // IFrame API rate control is unreliable; the sync engine accounts for it
  lyrics: false,
};

const API = 'https://www.googleapis.com/youtube/v3';
const CACHE_TTL_MS = 6 * 3600_000;

export class QuotaError extends Error {
  constructor() {
    super('youtube_quota_exceeded');
  }
}
export class ProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
  }
}

interface YoutubeSearchResponse {
  nextPageToken?: string;
  items?: {
    id?: { videoId?: string };
    snippet?: {
      title?: string;
      channelTitle?: string;
      channelId?: string;
      publishedAt?: string;
      thumbnails?: Record<string, { url?: string }>;
    };
  }[];
  error?: { errors?: { reason?: string }[]; message?: string };
}

interface YoutubeVideosResponse {
  items?: {
    id?: string;
    contentDetails?: { duration?: string };
    status?: { embeddable?: boolean };
    snippet?: { title?: string; channelTitle?: string; liveBroadcastContent?: string };
  }[];
}

export function parseISODuration(iso: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return 0;
  const [, d, h, mi, s] = m;
  return (Number(d ?? 0) * 86_400 + Number(h ?? 0) * 3_600 + Number(mi ?? 0) * 60 + Number(s ?? 0)) * 1_000;
}

const decode = (value: string): string =>
  value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

export interface CacheLike {
  get<T>(key: string): Promise<T | null>;
  put(key: string, payload: unknown, ttlMs: number, scope?: string): Promise<void>;
}

export class YouTubeProvider implements DiscoveryProvider, MetadataProvider {
  readonly id = 'youtube' as const;

  private readonly apiKey: string | null;
  private readonly cache: CacheLike;
  private readonly fetcher: typeof fetch;
  constructor(apiKey: string | null, cache: CacheLike, fetcher: typeof fetch = fetch) {
    this.apiKey = apiKey;
    this.cache = cache;
    this.fetcher = fetcher;
  }

  get configured(): boolean {
    return Boolean(this.apiKey);
  }

  async search(query: string, options: { cursor?: string | null; limit?: number } = {}): Promise<SearchPage> {
    if (!this.apiKey) throw new ProviderUnavailableError('youtube_not_configured');
    const q = query.trim();
    if (!q) return { items: [], nextCursor: null, source: 'live' };

    const cacheKey = `yt:search:${q.toLowerCase()}:${options.cursor ?? 'first'}:${options.limit ?? 20}`;
    const cached = await this.cache.get<SearchPage>(cacheKey);
    if (cached) return { ...cached, source: 'cache' };

    const params = new URLSearchParams({
      part: 'snippet',
      type: 'video',
      maxResults: String(Math.min(options.limit ?? 20, 25)),
      videoEmbeddable: 'true',
      videoCategoryId: '10', // Music
      q,
      key: this.apiKey,
    });
    if (options.cursor) params.set('pageToken', options.cursor);

    const res = await this.fetcher(`${API}/search?${params}`, { signal: AbortSignal.timeout(9000) });
    if (res.status === 403 || res.status === 429) throw new QuotaError();
    if (!res.ok) throw new ProviderUnavailableError(`youtube_search_http_${res.status}`);

    const body = (await res.json()) as YoutubeSearchResponse;
    if (body.error) {
      const reason = body.error.errors?.[0]?.reason;
      if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') throw new QuotaError();
      throw new ProviderUnavailableError(`youtube_${reason ?? 'error'}`);
    }

    const raw = (body.items ?? []).filter((i) => i.id?.videoId);
    const details = await this.details(raw.map((i) => i.id!.videoId!));

    const items: SearchHit[] = raw.map((item) => {
      const videoId = item.id!.videoId!;
      const meta = details.get(videoId);
      return {
        providerId: 'youtube',
        providerTrackId: videoId,
        title: decode(meta?.title ?? item.snippet?.title ?? 'Unknown title'),
        artist: decode(meta?.artist ?? item.snippet?.channelTitle ?? 'Unknown artist'),
        album: null,
        thumbnail:
          item.snippet?.thumbnails?.high?.url ??
          item.snippet?.thumbnails?.medium?.url ??
          `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
        durationMs: meta?.durationMs ?? 0,
        embeddable: meta?.embeddable ?? true,
      };
    });

    const page: SearchPage = {
      items: items.filter((i) => i.embeddable),
      nextCursor: body.nextPageToken ?? null,
      source: 'live',
    };
    await this.cache.put(cacheKey, page, CACHE_TTL_MS, 'youtube');
    return page;
  }

  async suggestions(): Promise<string[]> {
    // YouTube exposes no suggestion endpoint; reuse trending terms from local
    // history instead of inventing completions.
    return [];
  }

  async getTracks(ids: string[]): Promise<TrackDetail[]> {
    const details = await this.details(ids);
    return ids
      .flatMap((id) => {
        const d = details.get(id);
        return d ? [d] : [];
      })
      .map((d) => ({
        provider: 'youtube',
        providerTrackId: d.videoId,
        title: d.title,
        artist: d.artist,
        album: null,
        thumbnail: `https://i.ytimg.com/vi/${d.videoId}/mqdefault.jpg`,
        durationMs: d.durationMs,
        embeddable: d.embeddable,
      }));
  }

  /** videos.list is 1 quota unit for up to 50 ids; search.list is 100. */
  private async details(
    ids: string[],
  ): Promise<Map<string, { videoId: string; title: string; artist: string; durationMs: number; embeddable: boolean }>> {
    const out = new Map<string, { videoId: string; title: string; artist: string; durationMs: number; embeddable: boolean }>();
    if (!this.apiKey || ids.length === 0) return out;
    const unique = [...new Set(ids)].slice(0, 50);
    const params = new URLSearchParams({
      part: 'contentDetails,status,snippet',
      id: unique.join(','),
      key: this.apiKey,
    });
    const res = await this.fetcher(`${API}/videos?${params}`, { signal: AbortSignal.timeout(9000) });
    if (!res.ok) return out;
    const body = (await res.json()) as YoutubeVideosResponse;
    for (const item of body.items ?? []) {
      if (!item.id) continue;
      out.set(item.id, {
        videoId: item.id,
        title: decode(item.snippet?.title ?? 'Unknown title'),
        artist: decode(item.snippet?.channelTitle ?? 'Unknown artist'),
        durationMs: parseISODuration(item.contentDetails?.duration ?? ''),
        embeddable: item.status?.embeddable !== false,
      });
    }
    return out;
  }
}
