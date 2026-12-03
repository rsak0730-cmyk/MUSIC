type VercelRequest = { method?: string; query: Record<string, string | string[] | undefined> };
type VercelResponse = {
  setHeader(name: string, value: string): void;
  status(code: number): VercelResponse;
  json(body: unknown): VercelResponse;
  end(): VercelResponse;
};

const API = 'https://www.googleapis.com/youtube/v3';
const decode = (value: string) => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
function durationMs(iso: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return 0;
  const [, d, h, min, s] = m;
  return (Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(s ?? 0)) * 1000;
}
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Do not cache errors or preflight responses. Successful public searches are
  // cached at Vercel's edge for 15 minutes; stale results can serve for an hour
  // while Vercel refreshes them in the background.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return res.status(503).json({ error: 'provider_not_configured', provider: 'youtube' });
  const q = String(req.query.q ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!q) return res.status(400).json({ error: 'query_required' });
  const limit = Math.min(25, Math.max(1, Number(req.query.limit) || 20));
  const cursor = String(req.query.cursor ?? '').slice(0, 500);
  try {
    const p = new URLSearchParams({ part: 'snippet', type: 'video', videoEmbeddable: 'true', videoCategoryId: '10', maxResults: String(limit), q, key });
    if (cursor) p.set('pageToken', cursor);
    const sr = await fetch(`${API}/search?${p}`, { signal: AbortSignal.timeout(9000) });
    const sb = await sr.json() as { nextPageToken?: string; items?: { id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string; thumbnails?: Record<string, { url?: string }> } }[]; error?: { errors?: { reason?: string }[] } };
    if (!sr.ok || sb.error) {
      const reason = sb.error?.errors?.[0]?.reason;
      if (sr.status === 403 || reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') return res.status(429).json({ error: 'quota_exceeded', provider: 'youtube' });
      return res.status(502).json({ error: 'provider_unavailable', provider: 'youtube' });
    }
    const raw = (sb.items ?? []).filter(x => x.id?.videoId);
    const ids = raw.map(x => x.id!.videoId!);
    const dp = new URLSearchParams({ part: 'contentDetails,status,snippet', id: ids.join(','), key });
    const dr = ids.length ? await fetch(`${API}/videos?${dp}`, { signal: AbortSignal.timeout(9000) }) : null;
    const db = dr?.ok ? await dr.json() as { items?: { id?: string; contentDetails?: { duration?: string }; status?: { embeddable?: boolean }; snippet?: { title?: string; channelTitle?: string } }[] } : { items: [] };
    const details = new Map((db.items ?? []).filter(x => x.id).map(x => [x.id!, { title: decode(x.snippet?.title ?? 'Unknown title'), artist: decode(x.snippet?.channelTitle ?? 'Unknown artist'), durationMs: durationMs(x.contentDetails?.duration ?? ''), embeddable: x.status?.embeddable !== false }]));
    const items = raw.flatMap(x => {
      const id = x.id!.videoId!, d = details.get(id);
      if (d?.embeddable === false) return [];
      return [{ id: `yt:${id}`, provider: 'youtube', providerId: 'youtube', providerTrackId: id, title: d?.title ?? decode(x.snippet?.title ?? 'Unknown title'), artist: d?.artist ?? decode(x.snippet?.channelTitle ?? 'Unknown artist'), album: null, thumbnail: x.snippet?.thumbnails?.high?.url ?? x.snippet?.thumbnails?.medium?.url ?? `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, durationMs: d?.durationMs ?? 0, embeddable: true }];
    });
    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
    return res.status(200).json({ items, nextCursor: sb.nextPageToken ?? null, source: 'live' });
  } catch {
    return res.status(502).json({ error: 'provider_unavailable', provider: 'youtube' });
  }
}
