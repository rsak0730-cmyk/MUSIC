/**
 * Listening rooms.
 *
 * Reuses the proven 2.0 sync engine (useRoom + useAudioSync) rather than
 * re-implementing it: create/join, shared queue, chat, reactions, peer list and
 * host migration all keep working. This view is the new presentation layer.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { GlassSurface } from '@/glass/GlassSurface';
import { useGlassSurface } from '@/glass/GlassProvider';
import { Icon } from '@/components/Icon';
import { Artwork } from '@/components/Track';
import { GlassButton, Field } from '@/components/primitives';
import { Notice, StatePanel } from '@/components/States';
import { ChatPanel } from '@/components/ChatPanel';
import { PeerList } from '@/components/PeerList';
import { humaniseError, type RoomApi } from '@/hooks/useRoom';
import { api, type TrackDto } from '@/lib/api';
import type { Settings } from '@/lib/settings';
import { SyncStatus } from '@/components/SyncStatus';

export interface RoomsViewProps {
  room: RoomApi;
  settings: Settings;
  user: { displayName: string } | null;
  recentRooms: { code: string; at: number }[];
  pendingRoom: string | null;
  onPendingHandled: () => void;
  onPlayInRoom: (track: TrackDto) => void;
  onRememberRoom: (code: string) => void;
  onOpenPlayer: () => void;
}

export function RoomsView(props: RoomsViewProps): React.JSX.Element {
  const { room, user } = props;
  const [code, setCode] = useState('');
  // The room-code field is a control, so it is a real glass plate.
  const codeField = useGlassSurface('search', 15);
  const [name, setName] = useState(props.settings.name || user?.displayName || '');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TrackDto[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const snapshot = room.snapshot;
  const isHost = room.role === 'host';
  const inRoom = Boolean(snapshot);
  const joinedRef = useRef<string | null>(null);

  useEffect(() => {
    setName((prev) => prev || props.settings.name || user?.displayName || '');
  }, [props.settings.name, user?.displayName]);

  // A deep link (?room=ABCDEF) or a "recent room" click should join once the
  // socket is open. Guarded so a reconnect does not re-send JOIN in a loop.
  useEffect(() => {
    if (!props.pendingRoom || room.connection !== 'open' || inRoom) return;
    if (joinedRef.current === props.pendingRoom) return;
    joinedRef.current = props.pendingRoom;
    room.send({ type: 'JOIN_ROOM', code: props.pendingRoom, name: name || 'Listener' });
    props.onPendingHandled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pendingRoom, room.connection, inRoom, name]);

  // PWA shortcut "/rooms?action=host": create a room as soon as the socket is up.
  const hostShortcutRef = useRef(false);
  useEffect(() => {
    if (hostShortcutRef.current || inRoom || room.connection !== 'open') return;
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('action') !== 'host') return;
    hostShortcutRef.current = true;
    room.send({ type: 'CREATE_ROOM', name: name || 'Host' });
    const url = new URL(window.location.href);
    url.searchParams.delete('action');
    window.history.replaceState({}, '', url.pathname + (url.search || ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.connection, inRoom, name]);

  useEffect(() => {
    if (snapshot?.code) props.onRememberRoom(snapshot.code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.code]);

  const create = (): void => {
    if (room.connection !== 'open') {
      room.toast('Connect to the server first', 'error');
      return;
    }
    room.send({ type: 'CREATE_ROOM', name: name || 'Host' });
  };

  const join = (joinCode: string): void => {
    const clean = joinCode.trim().toUpperCase();
    if (clean.length < 4) {
      room.toast('Room codes are 4–8 characters', 'error');
      return;
    }
    room.send({ type: 'JOIN_ROOM', code: clean, name: name || 'Listener' });
    setCode('');
  };

  const leave = (): void => {
    room.send({ type: 'LEAVE_ROOM' });
    joinedRef.current = null;
  };

  const searchForQueue = async (): Promise<void> => {
    const term = query.trim();
    if (!term) return;
    setSearching(true);
    setSearchError(null);
    const res = await api.search(term);
    setSearching(false);
    if (!res.ok) {
      setSearchError(humaniseError(res.failure.kind === 'http' ? res.failure.error : 'network_error'));
      return;
    }
    setResults(
      res.data.items.map((item) => ({
        id: item.id ?? `yt:${item.providerTrackId}`,
        provider: 'youtube',
        providerTrackId: item.providerTrackId,
        title: item.title,
        artist: item.artist,
        album: null,
        thumbnail: item.thumbnail,
        durationMs: item.durationMs,
        embeddable: item.embeddable,
      })),
    );
  };

  const inviteUrl = useMemo(() => {
    if (!snapshot) return '';
    if (typeof window === 'undefined') return `?room=${snapshot.code}`;
    return `${window.location.origin}/room/${snapshot.code}`;
  }, [snapshot]);

  const [copied, setCopied] = useState(false);
  const copyInvite = async (): Promise<void> => {
    try {
      if (navigator.share && /Mobi/.test(navigator.userAgent)) {
        await navigator.share({ title: 'Join my SyncBeat room', url: inviteUrl });
      } else {
        await navigator.clipboard.writeText(inviteUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      room.toast('Could not copy the link', 'error');
    }
  };

  if (!inRoom) {
    return (
      <div className="view rooms">
        <header className="view__head">
          <div>
            <p className="eyebrow">Listening rooms</p>
            <h1 className="view__title">Play the same second</h1>
            <p className="view__lede">
              Everyone hears the same track at the same moment — drift-corrected every two seconds, with automatic
              host handover if the host leaves.
            </p>
          </div>
          <span className={`connchip connchip--${room.connection}`} data-testid="conn">
            <span className="connchip__dot" /> {room.connection}
          </span>
        </header>

        <div className="roomgrid">
          <section className="panel" aria-labelledby="create-title">
            <header className="panel__head">
              <h2 id="create-title">
                <Icon name="radio" size={17} /> Host a room
              </h2>
            </header>
            <p className="panel__lede">You control playback. Anyone with the code can queue and chat.</p>
            <Field
              label="Your display name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={24}
              placeholder="DJ Aarav"
            />
            <GlassButton
              variant="accent"
              size="lg"
              icon="plus"
              disabled={room.connection !== 'open' || busy}
              onClick={create}
            >
              Create room
            </GlassButton>
          </section>

          <section className="panel" aria-labelledby="join-title">
            <header className="panel__head">
              <h2 id="join-title">
                <Icon name="link" size={17} /> Join a room
              </h2>
            </header>
            <p className="panel__lede">Enter the six-character code your host shared.</p>
            <form
              className="joinform"
              onSubmit={(event) => {
                event.preventDefault();
                setBusy(true);
                join(code);
                setBusy(false);
              }}
            >
              <input
                // A text field is a control, so it is a real glass plate.
                className="codeinput glass"
                data-material="search"
                ref={codeField}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
                placeholder="ABC123"
                aria-label="Room code"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
              />
              <GlassButton type="submit" size="lg" disabled={room.connection !== 'open' || code.length < 4}>
                Join
              </GlassButton>
            </form>

            {props.recentRooms.length > 0 && (
              <div className="recentrooms">
                <p className="recentrooms__title">Recent rooms</p>
                {props.recentRooms.map((entry) => (
                  <button key={entry.code} type="button" className="recentrooms__item" onClick={() => join(entry.code)}>
                    <Icon name="clock" size={14} /> {entry.code}
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="panel">
          <header className="panel__head">
            <h2>
              <Icon name="info" size={17} /> How sync works
            </h2>
          </header>
          <ul className="limits">
            <li>The host's player is the clock. Position is broadcast every two seconds and on every control change.</li>
            <li>Clients use a clock estimate with NTP-style sampling, not naive timestamps.</li>
            <li>Drift under 120 ms is ignored; 120–600 ms is corrected by a brief playback-rate nudge instead of a hard seek.</li>
            <li>Only provider-permitted playback is synchronised — there is no attempt to extract audio.</li>
          </ul>
        </section>

        {room.toasts.map((toast) => (
          <Notice key={toast.id} tone={toast.kind === 'error' ? 'error' : 'info'} onDismiss={() => room.dismissToast(toast.id)}>
            {toast.message}
          </Notice>
        ))}
      </div>
    );
  }

  const nowPlaying = snapshot!.nowPlaying;

  return (
    <div className="view rooms rooms--active">
      <header className="roomhead">
        <div>
          <p className="eyebrow">{isHost ? 'You are hosting' : 'You are in a room'}</p>
          <h1 className="roomhead__code">{snapshot!.code}</h1>
          <p className="roomhead__meta">
            {snapshot!.peers.length} listening
            <SyncStatus
              connection={room.connection}
              phase={room.phase}
              ready={room.readyProgress}
              drift={room.driftStatus}
              driftMs={room.driftMs}
              calibrated={room.clockCalibrated}
            />
          </p>
        </div>
        <div className="roomhead__actions">
          <GlassButton variant="glass" icon={copied ? 'check' : 'share'} onClick={() => void copyInvite()}>
            {copied ? 'Copied' : 'Invite'}
          </GlassButton>
          <GlassButton variant="ghost" icon="logout" onClick={leave}>
            Leave
          </GlassButton>
        </div>
      </header>

      <GlassSurface material="player" layer={30}>
      <section className="nowbar glass" data-material="player">
        <button type="button" className="nowbar__main" onClick={props.onOpenPlayer} disabled={!nowPlaying}>
          <Artwork src={nowPlaying?.item.thumbnail} size={56} radius={12} />
          <span className="nowbar__text">
            <span className="nowbar__title">{nowPlaying?.item.title ?? 'Nothing playing yet'}</span>
            <span className="nowbar__sub">{nowPlaying?.item.artist ?? 'Add a track below'}</span>
          </span>
        </button>
        <div className="nowbar__controls">
          <button
            type="button"
            className="iconbtn iconbtn--lg"
            aria-label="Skip back 10 seconds"
            disabled={!isHost || !nowPlaying}
            onClick={() => room.send({ type: 'SEEK', positionMs: Math.max(0, room.positionNowMs - 10000), againstSeq: room.frame?.seq })}
          >
            <Icon name="back10" size={20} />
          </button>
          <button
            type="button"
            className="playbtn"
            aria-label={room.frame?.playing ? 'Pause for everyone' : 'Play for everyone'}
            disabled={!isHost || !nowPlaying}
            onClick={() => room.send({ type: 'CONTROL', action: room.frame?.playing ? 'pause' : 'play' })}
          >
            <Icon name={room.frame?.playing ? 'pause' : 'play'} size={26} />
          </button>
          <button
            type="button"
            className="iconbtn iconbtn--lg"
            aria-label="Skip forward 10 seconds"
            disabled={!isHost || !nowPlaying}
            onClick={() => room.send({ type: 'SEEK', positionMs: room.positionNowMs + 10000, againstSeq: room.frame?.seq })}
          >
            <Icon name="fwd10" size={20} />
          </button>
        </div>
        <button type="button" className="iconbtn iconbtn--lg" onClick={props.onOpenPlayer} aria-label="Open full player">
          <Icon name="chevronRight" size={20} />
        </button>
      </section>
      </GlassSurface>

      {!isHost && (
        <Notice tone="info">The host controls playback. You can queue tracks and react.</Notice>
      )}

      <div className="roomcolumns">
        <section className="panel" aria-labelledby="queue-title-room">
          <header className="panel__head">
            <h2 id="queue-title-room">
              <Icon name="queue" size={17} /> Shared queue
            </h2>
            <span className="badge badge--muted">{snapshot!.queue.length}</span>
          </header>
          <ol className="roomqueue">
            {snapshot!.queue.map((item, index) => (
              <li key={item.id} className="roomqueue__item">
                <button
                  type="button"
                  className="roomqueue__play"
                  onClick={() => {
                    if (!isHost) {
                      room.toast('Only the host can change the playing track', 'error');
                      return;
                    }
                    room.send({ type: 'PLAY_QUEUE_ITEM', itemId: item.id });
                  }}
                >
                  <span className="roomqueue__index">{String(index + 1).padStart(2, '0')}</span>
                  <Artwork src={item.thumbnail} size={38} radius={8} />
                  <span className="roomqueue__text">
                    <span className="roomqueue__title">{item.title}</span>
                    <span className="roomqueue__artist">{item.artist}</span>
                  </span>
                </button>
                <div className="roomqueue__move">
                  {/* Reorder. Drag-and-drop is the obvious gesture but is hostile
                      inside a scrolling list on a phone — a drag that starts on a
                      row is far more likely to be a scroll. Discrete buttons are
                      unambiguous, work with a screen reader, and the server
                      already validates index and membership. */}
                  <button
                    type="button"
                    className="iconbtn iconbtn--sm"
                    aria-label={`Move ${item.title} up`}
                    disabled={index === 0}
                    onClick={() => room.send({ type: 'QUEUE_MOVE', itemId: item.id, toIndex: index - 1 })}
                  >
                    <Icon name="prev" size={14} className="icon-rot-up" />
                  </button>
                  <button
                    type="button"
                    className="iconbtn iconbtn--sm"
                    aria-label={`Move ${item.title} down`}
                    disabled={index === snapshot!.queue.length - 1}
                    onClick={() => room.send({ type: 'QUEUE_MOVE', itemId: item.id, toIndex: index + 1 })}
                  >
                    <Icon name="next" size={14} className="icon-rot-down" />
                  </button>
                  <button
                    type="button"
                    className="iconbtn iconbtn--sm"
                    aria-label={`Remove ${item.title}`}
                    onClick={() => room.send({ type: 'QUEUE_REMOVE', itemId: item.id })}
                  >
                    <Icon name="x" size={15} />
                  </button>
                </div>
              </li>
            ))}
            {snapshot!.queue.length === 0 && <li className="roomqueue__empty">Nothing queued. Search below.</li>}
          </ol>

          <form
            className="queuesearch"
            onSubmit={(event) => {
              event.preventDefault();
              void searchForQueue();
            }}
          >
            <div className="filterbar">
              <Icon name="search" size={16} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search to add a track"
                aria-label="Search to add a track"
              />
              <GlassButton type="submit" size="sm" loading={searching} disabled={!query.trim()}>
                Search
              </GlassButton>
            </div>
          </form>

          {searchError && <Notice tone="error">{searchError}</Notice>}

          {results.length > 0 && (
            <ul className="tlist tlist--compact">
              {results.slice(0, 8).map((track) => (
                <li key={track.providerTrackId}>
                  <button
                    type="button"
                    className="addrow"
                    onClick={() => {
                      props.onPlayInRoom(track);
                      setResults((prev) => prev.filter((r) => r.providerTrackId !== track.providerTrackId));
                    }}
                  >
                    <Artwork src={track.thumbnail} size={36} radius={8} />
                    <span>{track.title}</span>
                    <Icon name="plus" size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="roomaside">
          <PeerList
            peers={snapshot!.peers}
            hostId={snapshot!.hostId}
            youId={room.clientId}
            onCopyInvite={() => void copyInvite()}
          />
          <ChatPanel
            messages={snapshot!.chat}
            onSend={(text) => room.send({ type: 'CHAT_SEND', text })}
            onReact={(emoji) => room.send({ type: 'REACTION', emoji })}
            youId={room.clientId}
          />
        </div>
      </div>

      {room.reactions.length > 0 && (
        <div className="floaters" aria-hidden="true">
          {room.reactions.map((burst, i) => (
            <span
              key={burst.key}
              className="floater"
              style={{ left: `${10 + ((burst.ts + i) % 80)}%` }}
            >
              {burst.emoji}
            </span>
          ))}
        </div>
      )}

      <StatePanel
        icon="info"
        title="Queue is shared, playback is the host's"
        body="Adding tracks works for everyone. Changing the current track is a host action, protected by the server."
      />
    </div>
  );
}
