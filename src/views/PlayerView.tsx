/**
 * Full-screen player.
 *
 * Grows out of the mini player with a Motion layout morph (shared element
 * `layoutId="player-surface"`), so artwork and title do not jump — they travel.
 * The YouTube iframe is reparented into this surface once and stays mounted;
 * closing the sheet moves it back without reloading the video.
 */

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Icon } from '@/components/Icon';
import { Artwork, formatDuration } from '@/components/Track';
import { SyncStatus } from '@/components/SyncStatus';
import { Slider } from '@/components/primitives';
import { GlassSurface } from '@/glass/GlassSurface';
import { currentTrack, usePlayer } from '@/store/player';
import type { PlayerBridgeApi } from '@/hooks/usePlayerBridge';
import type { RoomPhase } from '@shared/protocol';
import type { SyncStatus as SyncStatusType } from '@shared/sync';
import type { PlaylistDto } from '@/lib/api';

export interface PlayerViewProps {
  open: boolean;
  onClose: () => void;
  bridge: PlayerBridgeApi;
  lyricsAvailable: boolean;
  lyricsReason: string;
  playlists: PlaylistDto[];
  onAddToPlaylist: (playlistId: string) => void;
  liked: boolean;
  onLike: () => void;
  onOpenRooms: () => void;
  roomPeers: number;
  /**
   * Present only when this device is in a room.
   *
   * When set, the seek slider no longer moves the local player directly: it
   * sends one request and waits for the server's broadcast. That is the
   * difference between "my scrubber moved" and "the room moved".
   */
  onSeekRequested?: (positionMs: number) => void;
  /** True when this device may drive the room; the slider is read-only otherwise. */
  canControlRoom?: boolean;
  /**
   * Present only in a room. Transport presses become requests to the server
   * instead of local actions.
   *
   * Both are needed together: `onToggle`/`onSkip` are how the room is driven, and
   * the local `bridge` handlers must not fire, or this device would act twice —
   * once now and once when the authoritative frame arrives.
   */
  onRoomTransport?: {
    toggle: () => void;
    seek: (positionMs: number) => void;
    skip: (direction: 'next' | 'previous') => void;
  };
  /** Present only in a room: drives the drift indicator. */
  sync?: { phase: RoomPhase; connection: 'connecting' | 'open' | 'reconnecting' | 'closed' | 'offline';
    ready: { ready: number; expect: number } | null; drift: SyncStatusType; driftMs: number; calibrated: boolean };
}

export function PlayerView(props: PlayerViewProps): React.JSX.Element | null {
  const { state, dispatch } = usePlayer();
  const track = currentTrack(state);
  const reduce = useReducedMotion();
  const [tab, setTab] = useState<'queue' | 'lyrics'>('queue');
  const [addOpen, setAddOpen] = useState(false);
  // Local preview position while the seek thumb is held. Reset on release, when
  // the authoritative position takes over again.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrimRef = useRef<HTMLDivElement>(null);

  // Escape closes; Android hardware Back is handled by the shell (it pops the
  // history entry that opening the player pushed).
  useEffect(() => {
    if (!props.open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    document.body.dataset.playerOpen = 'true';
    return () => {
      window.removeEventListener('keydown', onKey);
      delete document.body.dataset.playerOpen;
    };
  }, [props.open, props.onClose]);

  if (!track) return null;

  const progress = state.durationMs > 0 ? Math.min(state.positionMs, state.durationMs) : 0;
  const remaining = Math.max(0, state.durationMs - progress);

  return (
    <AnimatePresence>
      {props.open && (
        <motion.div
          className="player"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          role="dialog"
          aria-modal="true"
          aria-label={`Now playing: ${track.title} by ${track.artist}`}
          ref={scrimRef}
        >
          <div
            className="player__scrim"
            onClick={(event) => {
              if (event.target === scrimRef.current) props.onClose();
            }}
          />

          <GlassSurface material="dialog" layer={60}>
          <motion.section
            className="player__surface"
            layoutId="player-surface"
            transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 320, damping: 34, mass: 0.9 }}
          >
            <div className="player__glow" aria-hidden="true" />

            <header className="player__head">
              <button type="button" className="iconbtn iconbtn--lg" onClick={props.onClose} aria-label="Close player">
                <Icon name="chevronDown" size={22} />
              </button>
              <div className="player__context">
                <span className="eyebrow">{state.mode === 'room' ? 'Listening room' : 'Playing from your queue'}</span>
                {state.mode === 'room' && (
                  <span className="player__roomnote">
                    <Icon name="people" size={13} /> {props.roomPeers} listening
                  </span>
                )}
              </div>
              <button type="button" className="iconbtn iconbtn--lg" onClick={() => setAddOpen((v) => !v)} aria-label="Add to playlist">
                <Icon name="plus" size={20} />
              </button>
            </header>

            {addOpen && (
              <GlassSurface material="menu" layer={70}>
              <motion.div
                className="player__addmenu"
                initial={{ opacity: 0, y: -8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0 }}
              >
                <p className="player__addmenu-title">Add to playlist</p>
                {props.playlists.length === 0 ? (
                  <p className="player__addmenu-empty">No playlists yet — create one in Library.</p>
                ) : (
                  props.playlists.map((playlist) => (
                    <button
                      key={playlist.id}
                      type="button"
                      className="player__addmenu-item"
                      onClick={() => {
                        props.onAddToPlaylist(playlist.id);
                        setAddOpen(false);
                      }}
                    >
                      <Icon name="list" size={15} />
                      {playlist.title}
                      <span>{playlist.trackCount}</span>
                    </button>
                  ))
                )}
              </motion.div>
              </GlassSurface>
            )}

            <div className="player__stage">
              <motion.div
                className="player__art"
                layout
                transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 260, damping: 30 }}
              >
                <span data-artwork-focus>
                  <Artwork src={track.thumbnail} size={340} radius={26} className="player__artimg" />
                </span>
                <span className="player__artglow" aria-hidden="true" />
              </motion.div>

              {/* The live iframe lives here; it is moved, never re-created. */}
              <div className="player__videohost" ref={props.bridge.hostRef}>
                {!props.bridge.playerReady && <span className="player__videohint">Loading YouTube player…</span>}
              </div>
            </div>

            <div className="player__meta">
              <div className="player__titles">
                <motion.h1 layout="position" className="player__title">
                  {track.title}
                </motion.h1>
                <p className="player__artist">{track.artist}</p>
              </div>
              <button
                type="button"
                className="iconbtn iconbtn--lg"
                data-on={props.liked || undefined}
                aria-pressed={props.liked}
                aria-label={props.liked ? 'Remove from liked' : 'Like this track'}
                onClick={props.onLike}
              >
                <Icon name="heart" size={22} />
              </button>
            </div>

            {props.bridge.blocked && (
              <div className="player__blocked" role="alert">
                <Icon name="info" size={16} />
                <span>{props.bridge.blocked.reason}</span>
                <a href={props.bridge.blocked.watchUrl} target="_blank" rel="noreferrer noopener">
                  Open on YouTube <Icon name="external" size={13} />
                </a>
              </div>
            )}

            <div className="player__seek">
              <Slider
                label="Seek"
                max={Math.max(state.durationMs, 1)}
                value={scrub ?? progress}
                onChange={(value) => {
                  // While the thumb is down the UI previews only; the player is
                  // not touched. Jumping the real player on every pointer move
                  // would produce a burst of seeks and, in a room, a storm of
                  // requests that the server would rightly reject as stale.
                  setScrub(value);
                }}
                onCommit={(value) => {
                  setScrub(null);
                  if (props.onSeekRequested) {
                    // In a room: one request, answered by the authoritative
                    // broadcast. The local player moves when the server says so.
                    props.onSeekRequested(value);
                    return;
                  }
                  props.bridge.seek(value);
                }}
                format={(v) => formatDuration(v)}
                buffered={state.durationMs > 0 ? state.bufferedMs / state.durationMs : 0}
                disabled={props.canControlRoom === false}
              />
              <div className="player__times">
                <span>{formatDuration(scrub ?? progress)}</span>
                <span>-{formatDuration(remaining)}</span>
              </div>
              {props.sync ? (
                <div className="player__sync">
                  <SyncStatus
                    connection={props.sync.connection}
                    phase={props.sync.phase}
                    ready={props.sync.ready}
                    drift={props.sync.drift}
                    driftMs={props.sync.driftMs}
                    calibrated={props.sync.calibrated}
                  />
                  {props.canControlRoom === false ? (
                    <span className="player__follower">Following the host</span>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="player__transport">
              <button
                type="button"
                className="iconbtn iconbtn--lg"
                data-on={state.shuffle || undefined}
                aria-pressed={state.shuffle}
                aria-label="Shuffle"
                onClick={() => dispatch({ type: 'shuffle', enabled: !state.shuffle })}
              >
                <Icon name="shuffle" size={20} />
              </button>
              <button
                type="button"
                className="iconbtn iconbtn--lg"
                aria-label="Previous track"
                disabled={props.onRoomTransport !== undefined && props.canControlRoom === false}
                onClick={() =>
                  props.onRoomTransport
                    ? props.onRoomTransport.skip('previous')
                    : props.bridge.prev()
                }
              >
                <Icon name="prev" size={26} />
              </button>
              <button
                type="button"
                className="playbtn"
                aria-label={state.status === 'playing' ? 'Pause' : 'Play'}
                disabled={props.onRoomTransport !== undefined && props.canControlRoom === false}
                onClick={() => (props.onRoomTransport ? props.onRoomTransport.toggle() : props.bridge.toggle())}
                data-state={state.status}
              >
                <Icon name={state.status === 'playing' ? 'pause' : 'play'} size={28} />
                {state.status === 'loading' && <span className="playbtn__spin" />}
              </button>
              <button
                type="button"
                className="iconbtn iconbtn--lg"
                aria-label="Next track"
                disabled={props.onRoomTransport !== undefined && props.canControlRoom === false}
                onClick={() =>
                  props.onRoomTransport ? props.onRoomTransport.skip('next') : props.bridge.next()
                }
              >
                <Icon name="next" size={26} />
              </button>
              <button
                type="button"
                className="iconbtn iconbtn--lg"
                data-on={state.repeat !== 'off' || undefined}
                aria-label={`Repeat: ${state.repeat}`}
                onClick={() =>
                  dispatch({ type: 'repeat', mode: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off' })
                }
              >
                <Icon name={state.repeat === 'one' ? 'repeatOne' : 'repeat'} size={20} />
                {state.repeat !== 'off' && <span className="iconbtn__dot" />}
              </button>
            </div>

            <div className="player__bottom">
              <div className="segmented" role="tablist" aria-label="Player panel">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'queue'}
                  data-active={tab === 'queue' || undefined}
                  onClick={() => setTab('queue')}
                >
                  Queue <span>{state.queue.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'lyrics'}
                  data-active={tab === 'lyrics' || undefined}
                  onClick={() => setTab('lyrics')}
                >
                  Lyrics
                </button>
              </div>

              {tab === 'queue' ? (
                <ol className="player__queue">
                  {state.queue.map((item, index) => (
                    <li key={item.queueId} data-current={index === state.index || undefined}>
                      <button type="button" onClick={() => dispatch({ type: 'jump', index })} className="player__qitem">
                        <span className="player__qindex">
                          {index === state.index ? (
                            <span className="eq" aria-label="Now playing">
                              <i />
                              <i />
                              <i />
                            </span>
                          ) : (
                            String(index + 1).padStart(2, '0')
                          )}
                        </span>
                        <span className="player__qtext">
                          <span className="player__qtitle">{item.title}</span>
                          <span className="player__qartist">{item.artist}</span>
                        </span>
                        <span className="player__qdur">{formatDuration(item.durationMs)}</span>
                      </button>
                      <button
                        type="button"
                        className="iconbtn"
                        aria-label={`Remove ${item.title} from queue`}
                        onClick={() => dispatch({ type: 'remove', queueId: item.queueId })}
                      >
                        <Icon name="x" size={15} />
                      </button>
                    </li>
                  ))}
                  {state.queue.length === 0 && <li className="player__qempty">Queue is empty.</li>}
                </ol>
              ) : (
                <div className="player__lyrics" role="tabpanel" aria-label="Lyrics">
                  <div className="player__lyrics-inner">
                    <Icon name="info" size={18} />
                    <p className="player__lyrics-title">Lyrics are not available for this track</p>
                    <p className="player__lyrics-body">{props.lyricsReason}</p>
                  </div>
                </div>
              )}
            </div>
          </motion.section>
          </GlassSurface>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export interface MiniPlayerProps {
  onOpen: () => void;
  bridge: PlayerBridgeApi;
  roomPeers: number;
}

export function MiniPlayer({ onOpen, bridge, roomPeers }: MiniPlayerProps): React.JSX.Element | null {
  const { state, dispatch } = usePlayer();
  const track = currentTrack(state);
  if (!track) return null;

  const progress = state.durationMs > 0 ? (state.positionMs / state.durationMs) * 100 : 0;

  return (
    <GlassSurface material="player" layer={30}>
    <motion.div className="mini" layoutId="player-surface" transition={{ type: 'spring', stiffness: 320, damping: 34 }}>
      <button type="button" className="mini__open" onClick={onOpen} aria-label={`Open player: ${track.title}`}>
        <span className="mini__art">
          <Artwork src={track.thumbnail} size={44} radius={10} />
        </span>
        <span className="mini__text">
          <span className="mini__title">{track.title}</span>
          <span className="mini__sub">
            {state.mode === 'room' ? `${roomPeers} in room · ` : ''}
            {track.artist}
          </span>
        </span>
        <span className="mini__progress" aria-hidden="true">
          <span className="mini__progress-fill" style={{ width: `${progress}%` }} />
        </span>
      </button>
      <button type="button" className="iconbtn" aria-label="Previous" onClick={bridge.prev}>
        <Icon name="prev" size={18} />
      </button>
      <button
        type="button"
        className="mini__play"
        aria-label={state.status === 'playing' ? 'Pause' : 'Play'}
        onClick={bridge.toggle}
      >
        <Icon name={state.status === 'playing' ? 'pause' : 'play'} size={20} />
        {state.status === 'loading' && <span className="playbtn__spin" />}
      </button>
      <button type="button" className="iconbtn" aria-label="Next" onClick={bridge.next}>
        <Icon name="next" size={18} />
      </button>
      <button
        type="button"
        className="iconbtn mini__queue"
        aria-label="Show queue"
        onClick={() => dispatch({ type: 'shuffle', enabled: state.shuffle })}
        hidden
      />
    </motion.div>
    </GlassSurface>
  );
}
