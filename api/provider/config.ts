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

  // YouTube is the only enabled catalogue and playback provider in this build.
  // Other credentials may remain in Vercel, but are intentionally not exposed
  // as configured providers until their adapters and playback flows exist.
  return res.status(200).json({
    providers: {
      youtube: {
        configured: Boolean(process.env.YOUTUBE_API_KEY),
        playback: 'iframe',
      },
    },
  });
}
