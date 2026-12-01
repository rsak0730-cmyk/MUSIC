import { parseYouTubeUrl, type MediaItem } from '@shared/protocol';

export interface SearchResult {
  videoId: string;
  title: string;
  artist: string;
  thumbnail: string;
  durationMs: number;
}

export interface SearchError {
  kind: 'no-key' | 'quota' | 'network' | 'blocked' | 'unknown';
  message: string;
}

/** Runtime config served by our own origin; the API key is never in the bundle. */
export interface RuntimeConfig {
  protocol: number;
  wsPath: string;
  youtubeApiKey: string | null;
  features: Record<string, boolean>;
}

export async function loadConfig(fetcher: typeof fetch = fetch): Promise<RuntimeConfig> {
  const fallback: RuntimeConfig = {
    protocol: 2,
    wsPath: '/ws',
    youtubeApiKey: null,
    features: { reactions: true, queue: true, hostMigration: true, chat: true },
  };
  try {
    const res = await fetcher('/api/config', { headers: { accept: 'application/json' } });
    if (!res.ok) return fallback;
    return { ...fallback, ...((await res.json()) as Partial<RuntimeConfig>) };
  } catch {
    return fallback;
  }
}

export function parseISODuration(iso: string): number {
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!match) return 0;
  const [, d, h, m, s] = match;
  return (
    (Number(d ?? 0) * 86_400 + Number(h ?? 0) * 3_600 + Number(m ?? 0) * 60 + Number(s ?? 0)) * 1_000
  );
}

interface SearchResponse {
  items?: { id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string } }[];
}

interface VideosResponse {
  items?: { id?: string; contentDetails?: { duration?: string }; statistics?: { viewCount?: string } }[];
}

/**
 * YouTube Data API search scoped to embeddable music videos.
 *
 * The key is supplied at runtime (runtime config or Settings) rather than baked
 * into the bundle. Every failure is mapped to an actionable message so the UI
 * can explain *why* search is unavailable instead of silently failing.
 */
export async function searchMusic(
  query: string,
  apiKey: string | null,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<{ results: SearchResult[] } | { error: SearchError }> {
  if (!apiKey) {
    return {
      error: {
        kind: 'no-key',
        message: 'Add a YouTube Data API key in Settings to search. You can still paste a YouTube link.',
      },
    };
  }
  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    maxResults: '12',
    videoEmbeddable: 'true',
    videoCategoryId: '10',
    q: query,
    key: apiKey,
  });

  try {
    const res = await fetcher(`https://www.googleapis.com/youtube/v3/search?${params}`, { signal });
    if (res.status === 403 || res.status === 429) {
      return { error: { kind: 'quota', message: 'YouTube quota exceeded for this key. Try again later or use a link.' } };
    }
    if (!res.ok) {
      return { error: { kind: 'unknown', message: `Search failed (HTTP ${res.status}).` } };
    }
    const data = (await res.json()) as SearchResponse;
    const items = (data.items ?? []).filter((i) => i.id?.videoId);
    if (items.length === 0) return { results: [] };

    const ids = items.map((i) => i.id!.videoId!).join(',');
    const details = await fetcher(
      `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids}&key=${apiKey}`,
      { signal },
    );
    const durations = new Map<string, number>();
    if (details.ok) {
      const body = (await details.json()) as VideosResponse;
      for (const item of body.items ?? []) {
        if (item.id && item.contentDetails?.duration) {
          durations.set(item.id, parseISODuration(item.contentDetails.duration));
        }
      }
    }

    return {
      results: items.map((item) => {
        const videoId = item.id!.videoId!;
        return {
          videoId,
          title: decodeHtml(item.snippet?.title ?? 'Unknown title'),
          artist: decodeHtml(item.snippet?.channelTitle ?? 'Unknown artist'),
          thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
          durationMs: durations.get(videoId) ?? 0,
        };
      }),
    };
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    return { error: { kind: 'network', message: 'Could not reach YouTube. Check your connection.' } };
  }
}

export function toMediaItem(result: SearchResult, deviceId: string, name: string): MediaItem {
  return {
    id: `m_${result.videoId}_${Math.random().toString(36).slice(2, 7)}`,
    videoId: result.videoId,
    title: result.title,
    artist: result.artist,
    thumbnail: result.thumbnail,
    durationMs: result.durationMs,
    addedById: deviceId,
    addedByName: name,
  };
}

export function itemFromUrl(input: string, deviceId: string, name: string): MediaItem | null {
  const parsed = parseYouTubeUrl(input);
  if (!parsed) return null;
  return {
    id: `m_${parsed.videoId}_${Math.random().toString(36).slice(2, 7)}`,
    videoId: parsed.videoId,
    title: 'Shared link',
    artist: name,
    thumbnail: parsed.thumbnail,
    durationMs: 0,
    addedById: deviceId,
    addedByName: name,
  };
}

function decodeHtml(value: string): string {
  const el = document.createElement('textarea');
  el.innerHTML = value;
  return el.value;
}
