/**
 * Home.
 *
 * Every shelf renders real data or an honest state. There are no placeholder
 * songs: recommendations come from the server's explainable engine, "because
 * you played" shelves come from real history, and when the API key is missing
 * the search-backed shelves say so instead of inventing content.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '@/components/Icon';
import { Shelf, TrackCard, TrackRow } from '@/components/Track';
import { Notice, Skeleton, StatePanel } from '@/components/States';
import { GlassButton } from '@/components/primitives';
import { api, describeFailure, type Recommendations, type TrackDto } from '@/lib/api';
import type { RouteName } from '@/lib/router';

const CATEGORIES = [
  { id: 'pop', label: 'Pop', query: 'popular pop hits' },
  { id: 'hiphop', label: 'Hip-hop', query: 'hip hop hits' },
  { id: 'indie', label: 'Indie', query: 'indie songs' },
  { id: 'electronic', label: 'Electronic', query: 'electronic music' },
  { id: 'lofi', label: 'Lo-fi', query: 'lofi beats' },
  { id: 'rock', label: 'Rock', query: 'rock classics' },
  { id: 'rnb', label: 'R&B', query: 'rnb songs' },
  { id: 'focus', label: 'Focus', query: 'deep focus music' },
];

export interface HomeViewProps {
  user: { displayName: string; isGuest: boolean } | null;
  likeCount: number;
  currentTrackId: string | null;
  isPlaying: boolean;
  onPlay: (track: TrackDto, queue?: TrackDto[]) => void;
  onLike: (track: TrackDto) => void;
  likedIds: Set<string>;
  onNavigate: (route: RouteName) => void;
  onCategory: (query: string) => void;
  searchConfigured: boolean;
  onConnect: () => void;
}

interface HomeData {
  recs: Recommendations | null;
  recent: (TrackDto & { playedAt: number })[];
  likes: (TrackDto & { likedAt: number })[];
}

const greeting = (): string => {
  const hour = new Date().getHours();
  if (hour < 5) return 'Still up';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
};

const relative = (ts: number): string => {
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
};

export function HomeView(props: HomeViewProps): React.JSX.Element {
  const [data, setData] = useState<HomeData>({ recs: null, recent: [], likes: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [recs, history, likes] = await Promise.all([api.recommendations(12), api.history(), api.likes()]);

    if (!recs.ok && recs.failure.kind === 'network') {
      setError(describeFailure(recs.failure));
      setLoading(false);
      return;
    }
    setData({
      recs: recs.ok ? recs.data : null,
      recent: history.ok ? history.data.recent : [],
      likes: likes.ok ? likes.data.items : [],
    });
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const recTracks = useMemo(
    () =>
      (data.recs?.items ?? []).map((item) => ({
        id: `yt:${item.track.providerTrackId}`,
        provider: 'youtube',
        providerTrackId: item.track.providerTrackId.replace(/^youtube:/, ''),
        title: item.track.title,
        artist: item.track.artist,
        album: null,
        thumbnail: item.track.thumbnail,
        durationMs: item.track.durationMs,
        embeddable: item.track.embeddable,
        reason: item.reason,
      })),
    [data.recs],
  );

  const personalised = Boolean(data.recs && !data.recs.coldStart && recTracks.length > 0);

  return (
    <div className="view home">
      <header className="view__head">
        <div>
          <p className="eyebrow">
            {greeting()}
            {props.user ? `, ${props.user.displayName.split(' ')[0]}` : ''}
          </p>
          <h1 className="view__title">
            {personalised ? 'Picked from your listening' : 'Find something to play'}
          </h1>
          <p className="view__lede">
            {personalised
              ? 'Ranked by artists you play, what you like and what you follow — each row says why.'
              : 'Search real YouTube results, or paste any YouTube link to play it instantly.'}
          </p>
        </div>
        <button type="button" className="cta-search" onClick={() => props.onNavigate('explore')}>
          <Icon name="search" size={18} />
          <span>Search songs, artists, albums</span>
          <kbd>/</kbd>
        </button>
      </header>

      {error && (
        <StatePanel
          icon="wifiOff"
          tone="error"
          title="Could not reach the server"
          body={error}
          action={{ label: 'Try again', onClick: () => void load() }}
        />
      )}

      {!error && !props.searchConfigured && (
        <Notice tone="info">
          Live YouTube search is off until <code>YOUTUBE_API_KEY</code> is set on the server. Pasting a link works now.
        </Notice>
      )}

      {/* Continue listening ------------------------------------------------ */}
      {data.recent.length > 0 && (
        <Shelf title="Continue listening" subtitle="Where you left off" id="shelf-continue">
          {data.recent.slice(0, 8).map((track) => (
            <TrackCard
              key={track.id}
              track={track}
              playing={props.currentTrackId === track.providerTrackId && props.isPlaying}
              onPlay={(t) => props.onPlay(t, data.recent)}
              onLike={props.onLike}
              liked={props.likedIds.has(track.id)}
              meta={`Played ${relative(track.playedAt)}`}
            />
          ))}
        </Shelf>
      )}

      {/* Recommendations --------------------------------------------------- */}
      <Shelf
        title={personalised ? 'For you' : 'Popular right now'}
        subtitle={
          personalised
            ? data.recs?.seeds.length
              ? `Because you listen to ${data.recs.seeds.slice(0, 2).join(' and ')}`
              : 'From your likes and listening history'
            : data.recs?.coldStart
              ? 'Play a few songs and this shelf becomes yours'
              : undefined
        }
        id="shelf-for-you"
        action={
          <button type="button" className="linkbtn" onClick={() => void load()}>
            <Icon name="repeat" size={15} /> Refresh
          </button>
        }
      >
        {loading ? (
          <Skeleton count={5} />
        ) : recTracks.length === 0 ? (
          <StatePanel
            icon="sparkle"
            title="Nothing to recommend yet"
            body={
              props.searchConfigured
                ? 'Play or like a few tracks and this shelf fills with real picks.'
                : 'Add a YouTube API key on the server to fetch fresh music for recommendations.'
            }
            action={props.searchConfigured ? undefined : { label: 'How to connect', onClick: props.onConnect }}
          />
        ) : (
          recTracks.map((track) => (
            <TrackCard
              key={track.providerTrackId}
              track={track}
              playing={props.currentTrackId === track.providerTrackId && props.isPlaying}
              onPlay={(t) => props.onPlay(t, recTracks)}
              onLike={props.onLike}
              liked={props.likedIds.has(track.id)}
              meta={track.reason}
            />
          ))
        )}
      </Shelf>

      {/* Liked ------------------------------------------------------------- */}
      {data.likes.length > 0 && (
        <Shelf
          title="Liked songs"
          subtitle={`${props.likeCount} saved`}
          id="shelf-liked"
          action={
            <button type="button" className="linkbtn" onClick={() => props.onNavigate('library')}>
              Open library <Icon name="chevronRight" size={14} />
            </button>
          }
        >
          {data.likes.slice(0, 8).map((track) => (
            <TrackCard
              key={track.id}
              track={track}
              playing={props.currentTrackId === track.providerTrackId && props.isPlaying}
              onPlay={(t) => props.onPlay(t, data.likes)}
              onLike={props.onLike}
              liked
            />
          ))}
        </Shelf>
      )}

      {/* Categories -------------------------------------------------------- */}
      <Shelf title="Browse by mood" id="shelf-categories" layout="grid">
        {CATEGORIES.map((category) => (
          <button
            key={category.id}
            type="button"
            className="genre"
            data-genre={category.id}
            onClick={() => props.onCategory(category.query)}
          >
            <span className="genre__glow" />
            <span className="genre__label">{category.label}</span>
            <span className="genre__arrow">
              <Icon name="arrow-up-right" size={16} />
            </span>
          </button>
        ))}
      </Shelf>

      {/* Recently played list (denser complement to the shelf) ------------- */}
      {data.recent.length > 3 && (
        <section className="panel" aria-labelledby="recent-title">
          <header className="panel__head">
            <h2 id="recent-title">
              <Icon name="clock" size={17} /> Recently played
            </h2>
            <button type="button" className="linkbtn" onClick={() => props.onNavigate('library')}>
              See all
            </button>
          </header>
          <ul className="tlist">
            {data.recent.slice(0, 5).map((track) => (
              <TrackRow
                key={track.id}
                track={track}
                playing={props.currentTrackId === track.providerTrackId && props.isPlaying}
                onPlay={(t) => props.onPlay(t, data.recent)}
                onLike={props.onLike}
                liked={props.likedIds.has(track.id)}
                meta={relative(track.playedAt)}
              />
            ))}
          </ul>
        </section>
      )}

      {/* Rooms promo ------------------------------------------------------- */}
      <section className="promo glass" data-tier="panel">
        <div className="promo__art" aria-hidden="true">
          <span className="promo__ring" />
          <span className="promo__ring promo__ring--2" />
          <span className="promo__ring promo__ring--3" />
          <Icon name="radio" size={30} />
        </div>
        <div className="promo__body">
          <h2>Listen together, in sync</h2>
          <p>
            Host a room and everyone hears the same second — drift-corrected, with a shared queue, chat and
            automatic host handover.
          </p>
          <div className="promo__actions">
            <GlassButton variant="accent" onClick={() => props.onNavigate('rooms')}>
              Open rooms
            </GlassButton>
          </div>
        </div>
      </section>
    </div>
  );
}
