/**
 * Explore.
 *
 * A real search over the server's YouTube proxy: live results, cursor
 * pagination, local suggestions, and a direct-link escape hatch. Every result
 * comes from the API — no invented rows, no "trending" list the provider does
 * not expose.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { GlassSurface } from '@/glass/GlassSurface';
import { Icon } from '@/components/Icon';
import { Shelf, TrackRow } from '@/components/Track';
import { Notice, Skeleton, StatePanel } from '@/components/States';
import { Field, GlassButton } from '@/components/primitives';
import { api, describeFailure, type SearchHit, type TrackDto } from '@/lib/api';

export interface ExploreViewProps {
  initialQuery?: string;
  searchConfigured: boolean;
  currentTrackId: string | null;
  isPlaying: boolean;
  likedIds: Set<string>;
  onPlay: (track: TrackDto, queue?: TrackDto[]) => void;
  onLike: (track: TrackDto) => void;
  onAddToPlaylist: (track: TrackDto) => void;
  onFollow: (hit: SearchHit) => void;
  onQueryChange: (query: string) => void;
  /** Opens the artist page for a result's channel. */
  onArtist?: (name: string) => void;
}

const RECENT_KEY = 'syncbeat.explore.recent';
const loadRecent = (): string[] => {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as string[]).slice(0, 6) : [];
  } catch {
    return [];
  }
};

export function ExploreView(props: ExploreViewProps): React.JSX.Element {
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [results, setResults] = useState<SearchHit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [source, setSource] = useState<string>('live');
  const [status, setStatus] = useState<'idle' | 'loading' | 'more' | 'done' | 'error'>('idle');
  const [failure, setFailure] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const [directInput, setDirectInput] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (props.initialQuery) {
      setQuery(props.initialQuery);
      void runSearch(props.initialQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.initialQuery]);

  const remember = (term: string): void => {
    const next = [term, ...recent.filter((t) => t.toLowerCase() !== term.toLowerCase())].slice(0, 6);
    setRecent(next);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      /* storage full or blocked: not worth failing the search over */
    }
  };

  const runSearch = useCallback(
    async (term: string, nextCursor?: string | null) => {
      const trimmed = term.trim();
      if (!trimmed) return;
      const isPaging = Boolean(nextCursor);
      setStatus(isPaging ? 'more' : 'loading');
      setFailure(null);
      setHint(null);
      if (!isPaging) {
        setResults([]);
        remember(trimmed);
      }

      const res = await api.search(trimmed, nextCursor);
      if (!res.ok) {
        setStatus('error');
        setFailure(describeFailure(res.failure));
        if (res.failure.kind === 'http') setHint(res.failure.hint ?? null);
        return;
      }
      if (res.data.error === 'search_not_configured') {
        setStatus('error');
        setFailure(res.data.hint ?? 'Search is not configured on this server.');
        return;
      }
      const mapped: SearchHit[] = res.data.items.map((item) => ({
        ...item,
        id: item.id ?? `yt:${item.providerTrackId}`,
      }));
      setResults((prev) => (isPaging ? [...prev, ...mapped] : mapped));
      setCursor(res.data.nextCursor);
      setSource(res.data.source);
      setStatus(res.data.nextCursor ? 'idle' : 'done');
      props.onQueryChange(trimmed);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recent],
  );

  useEffect(() => {
    if (!query.trim()) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void api.suggestions(query).then((res) => {
        if (!cancelled && res.ok) setSuggestions(res.data.suggestions.filter((s) => s.toLowerCase() !== query.toLowerCase()));
      });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const onDirect = async (): Promise<void> => {
    const trimmed = directInput.trim();
    if (!trimmed) return;
    setFailure(null);
    const res = await api.resolve(trimmed);
    if (!res.ok) {
      setFailure(describeFailure(res.failure));
      return;
    }
    props.onPlay(res.data.track, [res.data.track]);
    setDirectInput('');
  };

  const listQueue: TrackDto[] = results;

  return (
    <div className="view explore">
      <header className="view__head view__head--tight">
        <div>
          <p className="eyebrow">Explore</p>
          <h1 className="view__title">Search the catalogue</h1>
        </div>
      </header>

      <GlassSurface material="search" layer={15}>
      <form
        className="searchbar glass"
        data-material="search"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch(query);
          inputRef.current?.blur();
        }}
        role="search"
      >
        <Icon name="search" size={20} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Songs, artists, albums…"
          aria-label="Search songs, artists and albums"
          enterKeyHint="search"
          autoComplete="off"
        />
        {query && (
          <button
            type="button"
            className="iconbtn"
            onClick={() => {
              setQuery('');
              setResults([]);
              setStatus('idle');
            }}
            aria-label="Clear search"
          >
            <Icon name="x" size={16} />
          </button>
        )}
        <GlassButton type="submit" variant="accent" size="sm" loading={status === 'loading'}>
          Search
        </GlassButton>
      </form>
      </GlassSurface>

      {suggestions.length > 0 && status !== 'loading' && (
        <div className="suggest" role="listbox" aria-label="Suggestions">
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              className="suggest__item"
              role="option"
              aria-selected={false}
              onClick={() => {
                setQuery(suggestion);
                void runSearch(suggestion);
              }}
            >
              <Icon name="search" size={14} /> {suggestion}
            </button>
          ))}
        </div>
      )}

      {!props.searchConfigured && (
        <Notice tone="info">
          Live search needs <code>YOUTUBE_API_KEY</code> on the server. Until then, paste a YouTube link below — that
          path uses no quota.
        </Notice>
      )}

      {failure && (
        <StatePanel
          icon="wifiOff"
          tone="error"
          title="Search did not complete"
          body={[failure, hint].filter(Boolean).join(' — ')}
          action={{ label: 'Retry', onClick: () => void runSearch(query) }}
        />
      )}

      {status === 'loading' && <Skeleton count={6} variant="row" />}

      {results.length > 0 && (
        <section className="panel" aria-label="Search results">
          <header className="panel__head">
            <h2>
              {results.length} result{results.length === 1 ? '' : 's'}
              <span className={`badge badge--${source === 'cache' ? 'muted' : 'live'}`}>
                {source === 'cache' ? 'cached' : 'live'}
              </span>
            </h2>
          </header>
          <ul className="tlist">
            {results.map((hit, i) => (
              <TrackRow
                key={hit.id ?? hit.providerTrackId}
                index={i}
                track={hit}
                playing={props.currentTrackId === hit.providerTrackId && props.isPlaying}
                onPlay={(t) => props.onPlay(t, listQueue)}
                onLike={props.onLike}
                liked={props.likedIds.has(hit.id ?? `yt:${hit.providerTrackId}`)}
                onArtist={props.onArtist}
                trailing={
                  <>
                    <button
                      type="button"
                      className="iconbtn"
                      onClick={() => props.onFollow(hit)}
                      aria-label={`Follow ${hit.artist}`}
                      title={`Follow ${hit.artist}`}
                    >
                      <Icon name="plus" size={17} />
                    </button>
                    <button
                      type="button"
                      className="iconbtn"
                      onClick={() => props.onAddToPlaylist(hit)}
                      aria-label={`Add ${hit.title} to a playlist`}
                    >
                      <Icon name="list" size={17} />
                    </button>
                  </>
                }
              />
            ))}
          </ul>
          {cursor && (
            <div className="panel__foot">
              <GlassButton
                variant="glass"
                loading={status === 'more'}
                icon="chevronDown"
                onClick={() => void runSearch(query, cursor)}
              >
                Load more
              </GlassButton>
            </div>
          )}
        </section>
      )}

      {status === 'idle' && results.length === 0 && (
        <>
          {recent.length > 0 && (
            <Shelf title="Recent searches" id="shelf-recent-searches">
              {recent.map((term) => (
                <button
                  key={term}
                  type="button"
                  className="resume"
                  onClick={() => {
                    setQuery(term);
                    void runSearch(term);
                  }}
                >
                  <span className="resume__art">
                    <Icon name="clock" size={18} />
                  </span>
                  <span className="resume__text">
                    <span className="resume__title">{term}</span>
                    <span className="resume__sub">Search again</span>
                  </span>
                </button>
              ))}
            </Shelf>
          )}

          <section className="panel" aria-labelledby="direct-title">
            <header className="panel__head">
              <h2 id="direct-title">
                <Icon name="link" size={17} /> Play from a link
              </h2>
            </header>
            <p className="panel__lede">
              Paste a YouTube URL or video id. Resolution needs no API key and costs no quota.
            </p>
            <div className="directrow">
              <Field
                label="YouTube link or id"
                value={directInput}
                onChange={(e) => setDirectInput(e.target.value)}
                placeholder="https://youtube.com/watch?v=…"
                hint="Also supports youtu.be, Shorts, and embed links."
              />
              <GlassButton onClick={() => void onDirect()} disabled={!directInput.trim()}>
                Play
              </GlassButton>
            </div>
          </section>

          <StatePanel
            icon="compass"
            title="Try a search"
            body="Results are real YouTube data fetched by this server, cached for six hours to protect the API quota."
          />
        </>
      )}

      {status === 'done' && results.length === 0 && (
        <StatePanel
          icon="search"
          title="No playable results"
          body="Every match was restricted or non-embeddable. Try a different spelling, or paste the exact link below."
        />
      )}
    </div>
  );
}
