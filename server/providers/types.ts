/**
 * Provider contracts. The presentation layer depends only on these shapes, so
 * a new licensed source can be added without touching UI or room code.
 */

export type ProviderId = 'youtube' | 'local';

/** What a provider can and cannot do. Sent to the client verbatim. */
export interface Capabilities {
  /** How playback happens in the browser. */
  playback: 'iframe' | 'audio' | 'none';
  /** Audio keeps playing when the tab is hidden / screen off. */
  backgroundAudio: boolean;
  /** Media can be downloaded for offline listening. */
  offline: boolean;
  /** Playback is free of advertising. */
  adFree: boolean;
  /** Arbitrary seeking into the stream is supported. */
  seek: boolean;
  /** Playback-rate control (used by the sync engine). */
  rate: boolean;
  /** Programmatic mute/volume. */
  volume: boolean;
  /** Licensed lyric text is available. */
  lyrics: boolean;
}

export interface SearchPage {
  items: SearchHit[];
  nextCursor: string | null;
  /** Where the page came from — surfaced for quota transparency. */
  source: 'live' | 'cache';
}

export interface SearchHit {
  providerId: ProviderId;
  providerTrackId: string;
  title: string;
  artist: string;
  album?: string | null;
  thumbnail: string | null;
  durationMs: number;
  embeddable: boolean;
}

export interface TrackDetail {
  provider: ProviderId;
  providerTrackId: string;
  title: string;
  artist: string;
  album: string | null;
  thumbnail: string | null;
  durationMs: number;
  embeddable: boolean;
}

export interface DiscoveryProvider {
  readonly id: ProviderId;
  search(query: string, options: { cursor?: string | null; limit?: number }): Promise<SearchPage>;
  suggestions(prefix: string): Promise<string[]>;
  /** Editorial/trending shelf. YouTube has no such endpoint; it returns null. */
  trending?(): Promise<SearchHit[] | null>;
}

export interface MetadataProvider {
  readonly id: ProviderId;
  getTracks(ids: string[]): Promise<TrackDetail[]>;
}

export interface LyricsProvider {
  readonly id: string;
  available: boolean;
  get(track: TrackDetail): Promise<{ lines: string[]; source: string } | null>;
}

export interface PlaybackProvider {
  readonly id: ProviderId;
  readonly capabilities: Capabilities;
}
