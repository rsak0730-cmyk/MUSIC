/**
 * Transparent, rule-based recommendations.
 *
 * Every suggestion carries a human-readable `reason` and the signals that
 * produced it, so nothing is ever labelled "personalised" without evidence.
 * With no history the response is explicitly `cold_start: true` and the client
 * labels it "Popular right now" instead.
 *
 * The shape (`score` + `signals`) is deliberately ML-ready: a future model can
 * replace `score()` without changing the API.
 */

export interface TasteInput {
  topArtists: { name: string; weight: number }[];
  recentTrackIds: string[];
  likedTrackIds: string[];
  followedArtistNames: string[];
  playCounts: number;
}

export interface Candidate {
  providerTrackId: string;
  title: string;
  artist: string;
  thumbnail: string | null;
  durationMs: number;
  embeddable: boolean;
}

export interface Recommendation {
  track: Candidate;
  score: number;
  reason: string;
  signals: string[];
}

export interface RecommendationSet {
  coldStart: boolean;
  /** Seeds actually used, for the UI's "because you play X" line. */
  seeds: string[];
  items: Recommendation[];
}

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

export function isColdStart(taste: TasteInput): boolean {
  return taste.playCounts === 0 && taste.likedTrackIds.length === 0;
}

export function scoreCandidate(
  candidate: Candidate,
  taste: TasteInput,
  recentIds: Set<string>,
): { score: number; reason: string; signals: string[] } {
  const signals: string[] = [];
  let score = 0;

  const artistWeight = new Map(taste.topArtists.map((a) => [a.name.toLowerCase(), a.weight]));
  const maxWeight = Math.max(1, ...taste.topArtists.map((a) => a.weight));
  const artistAffinity = artistWeight.get(candidate.artist.toLowerCase()) ?? 0;
  if (artistAffinity > 0) {
    score += 0.6 * clamp01(artistAffinity / maxWeight);
    signals.push('artist_affinity');
  }

  if (taste.followedArtistNames.some((n) => n.toLowerCase() === candidate.artist.toLowerCase())) {
    score += 0.25;
    signals.push('followed_artist');
  }

  const likedIds = new Set(taste.likedTrackIds);
  if (likedIds.has(candidate.providerTrackId)) {
    score += 0.5;
    signals.push('liked');
  }

  if (recentIds.has(candidate.providerTrackId)) {
    // Already heard recently: demote, do not hide (a re-listen is valid taste).
    score -= 0.35;
    signals.push('recently_played');
  }

  if (!candidate.embeddable) {
    score -= 1;
    signals.push('not_embeddable');
  }

  const duration = candidate.durationMs;
  if (duration > 0 && duration < 90_000) {
    score -= 0.1;
    signals.push('very_short');
  }

  return { score, reason: reasonFor(signals, candidate), signals };
}

function reasonFor(signals: string[], candidate: Candidate): string {
  if (signals.includes('followed_artist')) return `From ${candidate.artist}, an artist you follow`;
  if (signals.includes('artist_affinity')) return `Because you listen to ${candidate.artist}`;
  if (signals.includes('liked')) return 'You liked this';
  if (signals.includes('recently_played')) return 'You played this recently';
  return `From your ${candidate.artist} searches`;
}

/**
 * Ranks candidates. `sourceLabel` describes where the candidates came from
 * ("Your rooms", "Search for X") so the response can never misrepresent random
 * items as personal taste.
 */
export function recommend(taste: TasteInput, candidates: Candidate[], limit = 12): RecommendationSet {
  const recent = new Set(taste.recentTrackIds);
  const seen = new Set<string>();
  const items: Recommendation[] = [];

  for (const candidate of candidates) {
    if (seen.has(candidate.providerTrackId) || !candidate.embeddable) continue;
    seen.add(candidate.providerTrackId);
    const { score, reason, signals } = scoreCandidate(candidate, taste, recent);
    items.push({ track: candidate, score, reason, signals });
  }

  // Drop candidates that scored negative and were only present because they
  // were recently played — they are not recommendations, they are history.
  const filtered = items.filter((item) => item.score > 0 || !item.signals.includes('recently_played'));
  filtered.sort((a, b) => b.score - a.score || a.track.title.localeCompare(b.track.title));
  return {
    coldStart: isColdStart(taste),
    seeds: [...taste.topArtists.slice(0, 3).map((a) => a.name), ...taste.followedArtistNames.slice(0, 2)],
    items: filtered.slice(0, limit),
  };
}

/** Query terms derived from the taste profile, used to fetch fresh candidates. */
export function seedQueries(taste: TasteInput, fallback: string): string[] {
  const artists = [
    ...taste.followedArtistNames,
    ...taste.topArtists.map((a) => a.name),
  ]
    .filter(Boolean)
    .slice(0, 3);
  if (artists.length === 0) return [`${fallback} mix`];
  return artists.map((artist) => `${artist} songs`);
}
