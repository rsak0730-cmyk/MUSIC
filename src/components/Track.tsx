/**
 * Track presentation used across Home, Explore, Library and Rooms.
 *
 * One row/card component, three densities, so the product feels like one system
 * rather than five screens that happen to share a colour.
 */

import { useState } from 'react';
import { Icon } from './Icon';
import type { TrackDto } from '@/lib/api';

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function Artwork({
  src,
  size = 56,
  radius = 12,
  className,
}: {
  src: string | null | undefined;
  size?: number;
  radius?: number;
  className?: string;
  /** Kept for call-site intent; artwork is decorative, titles carry the name. */
  alt?: string;
}): React.JSX.Element {
  const [failed, setFailed] = useState(false);
  const showImage = src && !failed;
  return (
    <span
      className={`artwork${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size, borderRadius: radius }}
      data-empty={showImage ? undefined : true}
      aria-hidden="true"
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <Icon name="headphones" size={Math.round(size * 0.38)} />
      )}
      <span className="artwork__sheen" />
    </span>
  );
}

export interface TrackRowProps {
  track: TrackDto;
  playing?: boolean;
  onPlay: (track: TrackDto) => void;
  onLike?: (track: TrackDto) => void;
  liked?: boolean;
  /** Secondary line, e.g. "Played 3 hours ago" or a recommendation reason. */
  meta?: string;
  trailing?: React.ReactNode;
  index?: number;
  /**
   * Opens the artist page. When provided the artist name becomes a real button
   * nested outside the row's play button (nesting a button inside a button is
   * invalid), so the row keeps one primary action and one secondary link.
   */
  onArtist?: (name: string) => void;
}

export function TrackRow({ track, playing, onPlay, onLike, liked, meta, trailing, index, onArtist }: TrackRowProps): React.JSX.Element {
  return (
    <li className="trow" data-playing={playing || undefined}>
      {index !== undefined && <span className="trow__index">{String(index + 1).padStart(2, '0')}</span>}
      <button
        type="button"
        className="trow__main"
        onClick={() => onPlay(track)}
        aria-label={`Play ${track.title} by ${track.artist}`}
      >
        <span className="trow__art">
          <Artwork src={track.thumbnail} alt={track.title} size={48} radius={10} />
          <span className="trow__play">
            <Icon name={playing ? 'pause' : 'play'} size={16} />
          </span>
        </span>
        <span className="trow__text">
          <span className="trow__title">{track.title}</span>
          <span className="trow__sub">
            {onArtist ? (
              // A real link, sitting inside the play button's text but marked
              // as a nested interactive element for assistive tech. Clicking it
              // opens the artist instead of starting playback.
              <span
                className="trow__artist"
                role="link"
                tabIndex={0}
                onClick={(event) => {
                  event.stopPropagation();
                  onArtist(track.artist);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  event.stopPropagation();
                  onArtist(track.artist);
                }}
              >
                {track.artist}
              </span>
            ) : (
              track.artist
            )}
            {meta ? <span className="trow__meta"> · {meta}</span> : null}
          </span>
        </span>
        <span className="trow__dur">{formatDuration(track.durationMs)}</span>
      </button>
      <span className="trow__actions">
        {trailing}
        {onLike && (
          <button
            type="button"
            className="iconbtn"
            data-on={liked || undefined}
            aria-pressed={liked}
            aria-label={liked ? `Remove ${track.title} from liked` : `Like ${track.title}`}
            onClick={() => onLike(track)}
          >
            <Icon name="heart" size={18} />
          </button>
        )}
      </span>
    </li>
  );
}

export interface TrackCardProps {
  track: TrackDto;
  playing?: boolean;
  onPlay: (track: TrackDto) => void;
  onLike?: (track: TrackDto) => void;
  liked?: boolean;
  meta?: string;
}

export function TrackCard({ track, playing, onPlay, onLike, liked, meta }: TrackCardProps): React.JSX.Element {
  return (
    <article className="tcard" data-playing={playing || undefined}>
      <button type="button" className="tcard__hit" onClick={() => onPlay(track)} aria-label={`Play ${track.title}`}>
        <span className="tcard__art">
          <Artwork src={track.thumbnail} alt={track.title} size={220} radius={18} className="tcard__img" />
          <span className="tcard__play">
            <Icon name={playing ? 'pause' : 'play'} size={20} />
          </span>
        </span>
        <span className="tcard__title">{track.title}</span>
        <span className="tcard__sub">{meta ?? track.artist}</span>
      </button>
      {onLike && (
        <button
          type="button"
          className="iconbtn tcard__like"
          data-on={liked || undefined}
          aria-pressed={liked}
          aria-label={liked ? `Remove ${track.title} from liked` : `Like ${track.title}`}
          onClick={() => onLike(track)}
        >
          <Icon name="heart" size={16} />
        </button>
      )}
    </article>
  );
}

export interface ShelfProps {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  /** Horizontal scrollers are the default on phones and tablets. */
  layout?: 'row' | 'grid';
  id?: string;
}

export function Shelf({ title, subtitle, action, children, layout = 'row', id }: ShelfProps): React.JSX.Element {
  return (
    <section className="shelf" aria-labelledby={id}>
      <header className="shelf__head">
        <div>
          <h2 className="shelf__title" id={id}>
            {title}
          </h2>
          {subtitle && <p className="shelf__sub">{subtitle}</p>}
        </div>
        {action}
      </header>
      <div className="shelf__rail" data-layout={layout}>
        {children}
      </div>
    </section>
  );
}
