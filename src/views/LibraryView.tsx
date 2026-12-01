/**
 * Library — liked songs, playlists (full CRUD), followed artists, history.
 *
 * Tabs are real filters over server state; nothing is duplicated client-side
 * except the optimistic like toggle, which reconciles against the API result.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '@/components/Icon';
import { Artwork, Shelf, TrackRow, formatDuration } from '@/components/Track';
import { Skeleton, StatePanel } from '@/components/States';
import { Field, GlassButton } from '@/components/primitives';
import { api, describeFailure, type PlaylistDto, type TrackDto } from '@/lib/api';

export type LibraryTab = 'liked' | 'playlists' | 'artists' | 'history';

export interface LibraryViewProps {
  tab: LibraryTab;
  onTab: (tab: LibraryTab) => void;
  signedIn: boolean;
  onSignIn: () => void;
  currentTrackId: string | null;
  isPlaying: boolean;
  onPlay: (track: TrackDto, queue?: TrackDto[]) => void;
  onLike: (track: TrackDto) => void;
  likedIds: Set<string>;
  onOpenPlaylist: (id: string) => void;
  onPlayPlaylist: (playlist: PlaylistDto, tracks: TrackDto[]) => void;
  /** Lets the shell refresh the like badge after deletions. */
  onLibraryChanged: () => void;
}

const relative = (ts: number): string => {
  const days = Math.round((Date.now() - ts) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
};

export function LibraryView(props: LibraryViewProps): React.JSX.Element {
  const [likes, setLikes] = useState<(TrackDto & { likedAt: number })[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistDto[]>([]);
  const [artists, setArtists] = useState<{ id: string; name: string; providerId: string; thumbnail: string | null }[]>([]);
  const [history, setHistory] = useState<{ recent: (TrackDto & { playedAt: number })[]; history: (TrackDto & { playedAt: number; source: string })[] }>({
    recent: [],
    history: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    if (!props.signedIn) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const [likeRes, playlistRes, artistRes, historyRes] = await Promise.all([
      api.likes(),
      api.playlists(),
      api.artists(),
      api.history(),
    ]);
    if (!likeRes.ok) {
      setError(describeFailure(likeRes.failure));
      setLoading(false);
      return;
    }
    setError(null);
    setLikes(likeRes.data.items);
    if (playlistRes.ok) setPlaylists(playlistRes.data.playlists);
    if (artistRes.ok) setArtists(artistRes.data.artists);
    if (historyRes.ok) setHistory(historyRes.data);
    setLoading(false);
  }, [props.signedIn]);

  useEffect(() => {
    void load();
  }, [load]);

  const createPlaylist = async (): Promise<void> => {
    const title = newTitle.trim();
    if (!title) return;
    const res = await api.createPlaylist({ title });
    if (res.ok) {
      setPlaylists((prev) => [res.data.playlist, ...prev]);
      setNewTitle('');
      setCreating(false);
    } else {
      setError(describeFailure(res.failure));
    }
  };

  const removePlaylist = async (playlist: PlaylistDto): Promise<void> => {
    const res = await api.deletePlaylist(playlist.id);
    if (res.ok) {
      setPlaylists((prev) => prev.filter((p) => p.id !== playlist.id));
      props.onLibraryChanged();
    }
  };

  const unfollow = async (artistId: string): Promise<void> => {
    const res = await api.unfollow(artistId);
    if (res.ok) setArtists((prev) => prev.filter((a) => a.id !== artistId));
  };

  const unlike = async (track: TrackDto): Promise<void> => {
    // Optimistic: the shelf should feel instant; a failure restores the row.
    setLikes((prev) => prev.filter((l) => l.id !== track.id));
    props.onLike(track); // tells the shell to keep its badge/list in sync
    const res = await api.unlike(track.id);
    if (!res.ok) void load();
  };

  const filteredLikes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return likes;
    return likes.filter((l) => l.title.toLowerCase().includes(q) || l.artist.toLowerCase().includes(q));
  }, [likes, search]);

  if (!props.signedIn) {
    return (
      <div className="view library">
        <header className="view__head">
          <div>
            <p className="eyebrow">Library</p>
            <h1 className="view__title">Your music, everywhere</h1>
          </div>
        </header>
        <StatePanel
          icon="user"
          title="Sign in to save your library"
          body="Likes, playlists, follows and history are stored in PostgreSQL on the server, so they follow you across devices and survive restarts. Guests can still play music and join rooms."
          action={{ label: 'Sign in or create an account', onClick: props.onSignIn }}
        />
      </div>
    );
  }

  const tabs: { id: LibraryTab; label: string; count?: number }[] = [
    { id: 'liked', label: 'Liked', count: likes.length },
    { id: 'playlists', label: 'Playlists', count: playlists.length },
    { id: 'artists', label: 'Artists', count: artists.length },
    { id: 'history', label: 'History', count: history.history.length },
  ];

  return (
    <div className="view library">
      <header className="view__head">
        <div>
          <p className="eyebrow">Library</p>
          <h1 className="view__title">Your collection</h1>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Library sections">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={props.tab === tab.id}
            className="tab"
            data-active={props.tab === tab.id || undefined}
            onClick={() => props.onTab(tab.id)}
          >
            {tab.label}
            {tab.count !== undefined && tab.count > 0 && <span className="tab__count">{tab.count}</span>}
          </button>
        ))}
      </div>

      {error && <StatePanel icon="wifiOff" tone="error" title="Library unavailable" body={error} action={{ label: 'Retry', onClick: () => void load() }} />}
      {loading && !error && <Skeleton count={5} variant="row" />}

      {!loading && !error && props.tab === 'liked' && (
        <>
          {likes.length > 4 && (
            <div className="filterbar">
              <Icon name="search" size={16} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter liked songs"
                aria-label="Filter liked songs"
              />
            </div>
          )}
          {likes.length === 0 ? (
            <StatePanel icon="heart" title="No liked songs yet" body="Tap the heart on any track to keep it here." action={{ label: 'Explore music', onClick: () => props.onTab('playlists') }} />
          ) : (
            <section className="panel" aria-label="Liked songs">
              <header className="panel__head">
                <h2>
                  {filteredLikes.length} song{filteredLikes.length === 1 ? '' : 's'}
                  <span className="panel__total">
                    {formatDuration(filteredLikes.reduce((sum, t) => sum + t.durationMs, 0))} total
                  </span>
                </h2>
                <GlassButton
                  size="sm"
                  variant="accent"
                  icon="play"
                  onClick={() => filteredLikes[0] && props.onPlay(filteredLikes[0], filteredLikes)}
                  disabled={filteredLikes.length === 0}
                >
                  Play all
                </GlassButton>
              </header>
              <ul className="tlist">
                {filteredLikes.map((track, i) => (
                  <TrackRow
                    key={track.id}
                    index={i}
                    track={track}
                    playing={props.currentTrackId === track.providerTrackId && props.isPlaying}
                    onPlay={(t) => props.onPlay(t, filteredLikes)}
                    onLike={() => void unlike(track)}
                    liked={props.likedIds.has(track.id)}
                    meta={`Liked ${relative(track.likedAt)}`}
                  />
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {!loading && !error && props.tab === 'playlists' && (
        <>
          <div className="panel__head panel__head--bare">
            <h2>{playlists.length} playlist{playlists.length === 1 ? '' : 's'}</h2>
            <GlassButton size="sm" icon="plus" onClick={() => setCreating((v) => !v)}>
              New playlist
            </GlassButton>
          </div>

          {creating && (
            <form
              className="inlineform glass"
              onSubmit={(e) => {
                e.preventDefault();
                void createPlaylist();
              }}
            >
              <Field
                label="Playlist name"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Late night drive"
                autoFocus
                maxLength={80}
              />
              <GlassButton type="submit" variant="accent" disabled={!newTitle.trim()}>
                Create
              </GlassButton>
              <GlassButton type="button" variant="ghost" onClick={() => setCreating(false)}>
                Cancel
              </GlassButton>
            </form>
          )}

          {playlists.length === 0 ? (
            <StatePanel icon="list" title="No playlists yet" body="Create one and add tracks from Explore or any player." action={{ label: 'Create playlist', onClick: () => setCreating(true) }} />
          ) : (
            <ul className="plgrid">
              {playlists.map((playlist) => (
                <li key={playlist.id} className="plcard">
                  <button type="button" className="plcard__open" onClick={() => props.onOpenPlaylist(playlist.id)}>
                    <span className="plcard__art" aria-hidden="true">
                      <Icon name="list" size={26} />
                    </span>
                    <span className="plcard__text">
                      <span className="plcard__title">{playlist.title}</span>
                      <span className="plcard__sub">
                        {playlist.trackCount} track{playlist.trackCount === 1 ? '' : 's'} · {relative(playlist.updatedAt)}
                      </span>
                    </span>
                  </button>
                  <div className="plcard__actions">
                    <button
                      type="button"
                      className="iconbtn"
                      aria-label={`Delete ${playlist.title}`}
                      onClick={() => void removePlaylist(playlist)}
                    >
                      <Icon name="trash" size={16} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {!loading && !error && props.tab === 'artists' && (
        <>
          {artists.length === 0 ? (
            <StatePanel
              icon="user"
              title="No followed artists"
              body="Hit + on any search result to follow the channel behind it."
            />
          ) : (
            <Shelf title="Followed artists" id="shelf-artists">
              {artists.map((artist) => (
                <article className="acard" key={artist.id}>
                  <Artwork src={artist.thumbnail} alt={artist.name} size={110} radius={55} />
                  <span className="acard__name">{artist.name}</span>
                  <button type="button" className="chipbtn" onClick={() => void unfollow(artist.id)}>
                    Following
                  </button>
                </article>
              ))}
            </Shelf>
          )}
        </>
      )}

      {!loading && !error && props.tab === 'history' && (
        <>
          {history.history.length === 0 ? (
            <StatePanel icon="clock" title="No listening history" body="Tracks you play are recorded here, and power your recommendations." />
          ) : (
            <section className="panel" aria-labelledby="history-title">
              <header className="panel__head">
                <h2 id="history-title">{history.history.length} plays</h2>
              </header>
              <ul className="tlist">
                {history.history.map((track, i) => (
                  <TrackRow
                    key={`${track.id}-${track.playedAt}-${i}`}
                    track={track}
                    playing={props.currentTrackId === track.providerTrackId && props.isPlaying}
                    onPlay={(t) => props.onPlay(t, history.history)}
                    onLike={props.onLike}
                    liked={props.likedIds.has(track.id)}
                    meta={`${relative(track.playedAt)} · ${track.source}`}
                  />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

export interface PlaylistDetailProps {
  playlistId: string;
  currentTrackId: string | null;
  isPlaying: boolean;
  onBack: () => void;
  onPlay: (track: TrackDto, queue?: TrackDto[]) => void;
  likedIds: Set<string>;
  onLike: (track: TrackDto) => void;
}

export function PlaylistDetail(props: PlaylistDetailProps): React.JSX.Element {
  const [data, setData] = useState<{ playlist: PlaylistDto; items: (TrackDto & { position: number })[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');

  const load = useCallback(async () => {
    const res = await api.playlist(props.playlistId);
    if (!res.ok) {
      setError(describeFailure(res.failure));
      return;
    }
    setData(res.data);
    setTitle(res.data.playlist.title);
  }, [props.playlistId]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (trackId: string): Promise<void> => {
    const res = await api.removeFromPlaylist(props.playlistId, trackId);
    if (res.ok) setData((prev) => (prev ? { ...prev, items: prev.items.filter((i) => i.id !== trackId) } : prev));
  };

  const move = async (index: number, delta: number): Promise<void> => {
    if (!data) return;
    const next = [...data.items];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setData({ ...data, items: next });
    await api.reorderPlaylist(props.playlistId, next.map((i) => i.id));
  };

  const rename = async (): Promise<void> => {
    if (!title.trim()) return;
    const res = await api.updatePlaylist(props.playlistId, { title: title.trim() });
    if (res.ok) {
      setData((prev) => (prev ? { ...prev, playlist: res.data.playlist } : prev));
      setEditing(false);
    }
  };

  if (error) {
    return (
      <div className="view">
        <button type="button" className="backbtn" onClick={props.onBack}>
          <Icon name="arrow-left" size={18} /> Back
        </button>
        <StatePanel icon="wifiOff" tone="error" title="Playlist unavailable" body={error} />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="view">
        <Skeleton count={6} variant="row" />
      </div>
    );
  }

  const total = data.items.reduce((sum, t) => sum + t.durationMs, 0);

  return (
    <div className="view">
      <button type="button" className="backbtn" onClick={props.onBack}>
        <Icon name="arrow-left" size={18} /> Library
      </button>

      <header className="plhead">
        <div className="plhead__art" aria-hidden="true">
          <Icon name="list" size={40} />
        </div>
        <div className="plhead__text">
          {editing ? (
            <form
              className="plhead__rename"
              onSubmit={(e) => {
                e.preventDefault();
                void rename();
              }}
            >
              <Field label="Playlist name" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
              <GlassButton type="submit" size="sm" variant="accent">
                Save
              </GlassButton>
            </form>
          ) : (
            <h1 className="plhead__title" onDoubleClick={() => setEditing(true)}>
              {data.playlist.title}
            </h1>
          )}
          <p className="plhead__meta">
            {data.items.length} track{data.items.length === 1 ? '' : 's'}
            {total > 0 && ` · ${formatDuration(total)}`}
          </p>
          <div className="plhead__actions">
            <GlassButton
              variant="accent"
              icon="play"
              disabled={data.items.length === 0}
              onClick={() => data.items[0] && props.onPlay(data.items[0], data.items)}
            >
              Play
            </GlassButton>
            <GlassButton variant="glass" icon="drag" onClick={() => setEditing(true)}>
              Rename
            </GlassButton>
          </div>
        </div>
      </header>

      {data.items.length === 0 ? (
        <StatePanel icon="plus" title="This playlist is empty" body="Add tracks from Explore using the list button on any result." />
      ) : (
        <ul className="tlist tlist--editable">
          {data.items.map((track, index) => (
            <TrackRow
              key={track.id}
              index={index}
              track={track}
              playing={props.currentTrackId === track.providerTrackId && props.isPlaying}
              onPlay={(t) => props.onPlay(t, data.items)}
              onLike={props.onLike}
              liked={props.likedIds.has(track.id)}
              trailing={
                <>
                  <button type="button" className="iconbtn" aria-label="Move up" onClick={() => void move(index, -1)} disabled={index === 0}>
                    <Icon name="chevronDown" size={16} className="flip" />
                  </button>
                  <button
                    type="button"
                    className="iconbtn"
                    aria-label="Move down"
                    onClick={() => void move(index, 1)}
                    disabled={index === data.items.length - 1}
                  >
                    <Icon name="chevronDown" size={16} />
                  </button>
                  <button type="button" className="iconbtn" aria-label={`Remove ${track.title}`} onClick={() => void remove(track.id)}>
                    <Icon name="trash" size={16} />
                  </button>
                </>
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
