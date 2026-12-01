/**
 * Artist page.
 *
 * ## What this page actually is
 * YouTube has no artist entity: an "artist" is the channel that published the
 * track, which is how the backend derives `artist` during search. So this page
 * is built from the same real sources as search — a channel query for the hero
 * and its tracks — and it says so in the fine print rather than implying a
 * curated discography that the provider cannot supply.
 *
 * When search is not configured the page shows an honest unavailable state. It
 * never renders placeholder songs.
 *
 * ## Design
 * The artwork dominates: a large hero cover with the artist name in the type
 * scale reserved for the masthead, over the live aurora. Exactly one glass
 * surface here (the play control cluster) so the page reads as content, not as
 * a panel — the material is for controls and navigation, per the design rule.
 */

import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import { Artwork, TrackRow, formatDuration } from '@/components/Track';
import { Skeleton, StatePanel } from '@/components/States';
import { GlassButton } from '@/components/primitives';
import { GlassSurface } from '@/glass/GlassSurface';
import { api, describeFailure, type ArtistPage, type TrackDto } from '@/lib/api';

export interface ArtistViewProps {
  providerId: string;
  /** Channel title, used as the search term that builds the page. */
  name: string;
  currentTrackId: string | null;
  isPlaying: boolean;
  onBack: () => void;
  onPlay: (track: TrackDto, queue?: TrackDto[]) => void;
  likedIds: Set<string>;
  onLike: (track: TrackDto) => void;
  /** Navigates to another artist (tapping a credit inside a track row). */
  onArtist?: (name: string) => void;
}

export function ArtistView(props: ArtistViewProps): React.JSX.Element {
  const [data, setData] = useState<ArtistPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const res = await api.artist(props.providerId, props.name);
    if (!res.ok) {
      setError(describeFailure(res.failure));
      return;
    }
    setData(res.data);
  }, [props.providerId, props.name]);

  useEffect(() => {
    setData(null);
    void load();
  }, [load]);

  const loadMore = async (): Promise<void> => {
    if (!data?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    const res = await api.search(props.name, data.nextCursor);
    if (res.ok && !res.data.error) {
      setData({
        ...data,
        tracks: [...data.tracks, ...res.data.items],
        nextCursor: res.data.nextCursor,
        source: res.data.source === 'live' ? 'live' : 'cache',
      });
    }
    setLoadingMore(false);
  };

  if (error) {
    return (
      <div className="view">
        <button type="button" className="backbtn" onClick={props.onBack}>
          <Icon name="arrow-left" size={18} /> Back
        </button>
        <StatePanel
          icon="wifiOff"
          tone="error"
          title={`${props.name} is unavailable`}
          body={error}
          action={{ label: 'Try again', onClick: () => void load() }}
        />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="view">
        <button type="button" className="backbtn" onClick={props.onBack}>
          <Icon name="arrow-left" size={18} /> Back
        </button>
        <div className="artisthero">
          <Skeleton count={1} variant="card" />
        </div>
        <Skeleton count={5} variant="row" />
      </div>
    );
  }

  const tracks = data.tracks;
  const total = tracks.reduce((sum, track) => sum + track.durationMs, 0);
  const heroArt = data.artist.thumbnail ?? tracks[0]?.thumbnail ?? null;

  return (
    <div className="view artistview">
      <button type="button" className="backbtn" onClick={props.onBack}>
        <Icon name="arrow-left" size={18} /> Back
      </button>

      {/* The artwork is the hero. It is also the anchor the glass renderer
          refracts, so the material and the content share one light source. */}
      <header className="artisthero" data-artwork-focus>
        <div className="artisthero__art">
          <Artwork src={heroArt} size={232} radius={20} />
        </div>
        <div className="artisthero__text">
          <p className="eyebrow">Artist</p>
          <h1 className="artisthero__name">{data.artist.name}</h1>
          <p className="artisthero__meta">
            {tracks.length} track{tracks.length === 1 ? '' : 's'}
            {total > 0 && ` · ${formatDuration(total)}`}
            {data.source === 'cache' && ' · from cache'}
          </p>
          <GlassSurface material="controls" layer={20}>
            <div className="artisthero__actions">
              <GlassButton
                variant="accent"
                icon="play"
                disabled={tracks.length === 0}
                onClick={() => tracks[0] && props.onPlay(tracks[0], tracks)}
              >
                Play
              </GlassButton>
              <GlassButton
                variant="glass"
                icon="shuffle"
                disabled={tracks.length < 2}
                onClick={() => {
                  const shuffled = [...tracks].sort(() => Math.random() - 0.5);
                  if (shuffled[0]) props.onPlay(shuffled[0], shuffled);
                }}
              >
                Shuffle
              </GlassButton>
            </div>
          </GlassSurface>
        </div>
      </header>

      {tracks.length === 0 ? (
        <StatePanel
          icon="search"
          title="No playable tracks"
          body={`Nothing from ${data.artist.name} is embeddable right now. That is a provider limit, not a gap in SyncBeat.`}
        />
      ) : (
        <section className="section" aria-label={`Tracks by ${data.artist.name}`}>
          <ol className="tracklist">
            {tracks.map((track, index) => (
              <TrackRow
                key={`${track.id}-${index}`}
                track={track}
                // TrackRow pads and zero-bases the index itself.
                index={index}
                playing={props.isPlaying && track.id === props.currentTrackId}
                liked={props.likedIds.has(track.id)}
                onPlay={() => props.onPlay(track, tracks)}
                onLike={() => props.onLike(track)}
              />
            ))}
          </ol>
          {data.nextCursor && (
            <div className="tracklist__more">
              <GlassButton variant="glass" loading={loadingMore} onClick={() => void loadMore()}>
                Load more
              </GlassButton>
            </div>
          )}
        </section>
      )}

      <p className="artistview__note">
        Built from the YouTube channel that publishes these tracks. SyncBeat has no
        separate artist catalogue — this is the provider&rsquo;s data, not a curated one.
      </p>
    </div>
  );
}
