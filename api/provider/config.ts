type VercelRequest = { method?: string; query: Record<string, string | string[] | undefined> };
type VercelResponse = {
  setHeader(name: string, value: string): void;
  status(code: number): VercelResponse;
  json(body: unknown): VercelResponse;
  end(): VercelResponse;
};
export default function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
  return res.status(200).json({ providers: {
    youtube: { configured: Boolean(process.env.YOUTUBE_API_KEY), playback: 'iframe' },
    audius: { configured: Boolean(process.env.AUDIUS_API_KEY), playback: 'external' },
    jamendo: { configured: Boolean(process.env.JAMENDO_CLIENT_ID), playback: 'audio' },
  } });
}
