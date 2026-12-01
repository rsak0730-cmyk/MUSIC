import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MediaItem, SyncFrame } from '@shared/protocol';
import { positionAt } from '@shared/sync';
import { useRoom } from '@/hooks/useRoom';
import { useAudioSync, type SyncTelemetry } from '@/hooks/useAudioSync';
import { useMaterialSettings, useSpecularTracking } from '@/hooks/useGlass';
import { YouTubeController } from '@/lib/youtubePlayer';
import { itemFromUrl, loadConfig, searchMusic, toMediaItem, type RuntimeConfig, type SearchResult } from '@/lib/youtube';
import { deviceId, loadSettings, rememberRoom, saveSettings, type Settings } from '@/lib/settings';
import { GlassDefs } from '@/components/GlassDefs';
import { Icon } from '@/components/Icon';
import { Home } from '@/components/Home';
import { Artwork } from '@/components/Artwork';
import { Transport } from '@/components/Transport';
import { QueuePanel } from '@/components/QueuePanel';
import { PeerList } from '@/components/PeerList';
import { ChatPanel } from '@/components/ChatPanel';
import { InviteSheet, JoinSheet, SearchSheet, SettingsSheet } from '@/components/Sheets';
import { GlassButton, Chip } from '@/components/primitives';

type SheetName = 'join' | 'search' | 'settings' | 'invite' | null;

export function App(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [sheet, setSheet] = useState<SheetName>(null);
  const [config, setConfig] = useState<RuntimeConfig | null>(null);
  const [telemetry, setTelemetry] = useState<SyncTelemetry>({ driftMs: 0, rate: 1, status: 'idle' });
  const [localPosition, setLocalPosition] = useState(0);
  const [volume, setVolume] = useState(() => loadSettings().volume);
  const [paletteAccent, setPaletteAccent] = useState<string | null>(null);
  const [pendingJoin, setPendingJoin] = useState<string | null>(null);

  const device = useMemo(() => deviceId(), []);
  const room = useRoom(settings.serverUrl);
  const { snapshot, role, frame, connection, clientId } = room;

  const pickTrackRef = useRef<((item: MediaItem) => void) | null>(null);
  const ytHostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<YouTubeController | null>(null);
  const [controller, setController] = useState<YouTubeController | null>(null);

  useMaterialSettings({ glass: settings.glass, palette: settings.palette, accent: paletteAccent });
  useSpecularTracking(settings.glass !== 'off' && settings.motion === 'full');

  /* ---------------------------------------------------------------- config */

  useEffect(() => {
    void loadConfig().then(setConfig);
  }, []);

  const addFromUrl = useCallback(
    (input: string): boolean => {
      const item = itemFromUrl(input, device, settings.name || 'Guest');
      if (!item) return false;
      pickTrackRef.current?.(item);
      return true;
    },
    [device, settings.name],
  );

  /* ------------------------------------------------------- deep link ?room= */

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('room');
    if (code) {
      setPendingJoin(code.toUpperCase());
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  /* -------------------------------------------------------------- settings */

  const updateSettings = useCallback((next: Settings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  /* ---------------------------------------------------------------- player */

  const ensureController = useCallback((): YouTubeController | null => {
    if (controllerRef.current) return controllerRef.current;
    const host = ytHostRef.current;
    if (!host) return null;
    const ctrl = new YouTubeController(host, {
      onStatus: () => {},
      onProgress: (position) => setLocalPosition(position),
      onError: (code) => {
        room.toast(
          code === 101 || code === 150
            ? 'This track cannot be embedded — try another'
            : `Playback error (${code})`,
          'error',
        );
      },
    });
    controllerRef.current = ctrl;
    setController(ctrl);
    return ctrl;
  }, [room]);

  // Initialise the iframe API at most once per session, and only when the room
  // actually needs audio. Track loading itself is driven by useAudioSync.
  const initStarted = useRef(false);
  useEffect(() => {
    if (!snapshot?.nowPlaying || initStarted.current) return;
    const ctrl = ensureController();
    if (!ctrl) return;
    initStarted.current = true;
    void ctrl.init().catch(() => {
      initStarted.current = false;
      room.toast('YouTube could not load — check your connection', 'error');
    });
  }, [snapshot?.nowPlaying, ensureController, room]);

  useEffect(() => {
    controllerRef.current?.setVolume(volume);
  }, [volume, controller]);

  const currentItem: MediaItem | null = snapshot?.nowPlaying?.item ?? null;

  const onEnded = useCallback(() => {
    if (role !== 'host' || !currentItem) return;
    room.send({ type: 'ENDED', itemId: currentItem.id });
  }, [role, currentItem, room]);

  useAudioSync({
    controller,
    item: currentItem,
    frame,
    follow: Boolean(frame) && connection === 'open',
    clock: room.clock,
    onTelemetry: setTelemetry,
    onEnded,
  });

  /* --------------------------------------------------------------- actions */

  const ensureName = (): string => {
    const name = settings.name.trim() || `Listener ${Math.floor(Math.random() * 900 + 100)}`;
    if (!settings.name.trim()) updateSettings({ ...settings, name });
    return name;
  };

  const createRoom = (): void => {
    room.send({ type: 'CREATE_ROOM', name: ensureName() });
  };

  const joinRoom = (code: string): void => {
    room.send({ type: 'JOIN_ROOM', code, name: ensureName() });
  };

  useEffect(() => {
    if (!pendingJoin || connection !== 'open' || snapshot) return;
    room.send({ type: 'JOIN_ROOM', code: pendingJoin, name: ensureName() });
    setPendingJoin(null);
    // ensureName is stable enough for this one-shot effect.
  }, [pendingJoin, connection, snapshot, room]);

  const roomCode = snapshot?.code;
  useEffect(() => {
    if (!roomCode) return;
    setSettings((prev) => {
      const next = rememberRoom(prev, roomCode);
      const changed =
        prev.recentRooms.length !== next.recentRooms.length ||
        prev.recentRooms[0]?.code !== next.recentRooms[0]?.code;
      if (!changed) return prev;
      saveSettings(next);
      return next;
    });
    // An invite link only needs to work once; strip it from the address bar.
    const url = new URL(window.location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url);
    }
  }, [roomCode]);

  const pickTrack = useCallback(
    (item: MediaItem): void => {
      if (role === 'host') room.send({ type: 'PLAY_MEDIA', item });
      else room.send({ type: 'QUEUE_ADD', item });
      setSheet(null);
    },
    [role, room],
  );
  pickTrackRef.current = pickTrack;

  const onSearchResult = (result: SearchResult): void => {
    pickTrack(toMediaItem(result, device, settings.name || 'Guest'));
  };

  const togglePlay = (): void => {
    if (!frame) return;
    room.send({ type: 'CONTROL', action: frame.playing ? 'pause' : 'play' });
  };

  const skip = (deltaMs: number): void => {
    if (!frame) return;
    room.send({ type: 'SEEK', positionMs: Math.max(0, referencePosition() + deltaMs) });
  };

  const referencePosition = useCallback((): number => {
    if (!snapshot?.nowPlaying) return 0;
    return positionAt(snapshot.nowPlaying, room.serverNow());
  }, [snapshot, room]);

  const copyInvite = useCallback(() => setSheet('invite'), []);

  const leaveRoom = useCallback((): void => {
    room.send({ type: 'LEAVE_ROOM' });
    controllerRef.current?.pause();
    setLocalPosition(0);
    setTelemetry({ driftMs: 0, rate: 1, status: 'idle' });
    window.location.assign(window.location.pathname);
  }, [room]);

  const apiKey = settings.youtubeKey ?? config?.youtubeApiKey ?? null;

  return (
    <>
      <div className="stage" aria-hidden="true">
        <div className="stage__field stage__field--violet" />
        <div className="stage__field stage__field--cyan" />
        <div className="stage__field stage__field--magenta" />
        <div className="stage__vignette" />
        <div className="stage__grain" />
      </div>

      <GlassDefs />

      <div className="shell">
        <header className="appbar">
          <button type="button" className="brand" onClick={() => window.location.assign(window.location.pathname)} aria-label="SyncBeat home">
            <span className="brand__mark">
              <span className="brand__bars">
                <span className="brand__bar" />
                <span className="brand__bar" />
                <span className="brand__bar" />
                <span className="brand__bar" />
              </span>
            </span>
            <span className="brand__text">
              <span className="brand__name">SyncBeat</span>
              <span className="brand__tag">shared listening</span>
            </span>
          </button>

          <div className="appbar__actions">
            <span className="conn" data-state={connection} role="status" aria-live="polite">
              <span className="conn__dot" />
              {connection === 'open' ? 'Live' : connection === 'reconnecting' ? 'Reconnecting' : connection === 'offline' ? 'Offline' : 'Connecting'}
              {room.clock.rttMs > 0 ? <span className="mono" style={{ opacity: 0.6 }}>{Math.round(room.clock.rttMs)}ms</span> : null}
            </span>
            <button type="button" className="icon-btn" aria-label="Settings" onClick={() => setSheet('settings')}>
              <Icon name="settings" size={20} />
            </button>
          </div>
        </header>

        <main style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
          {!snapshot ? (
            <Home
              name={settings.name}
              onName={(name) => setSettings({ ...settings, name })}
              onCreate={createRoom}
              onJoin={joinRoom}
              recentRooms={settings.recentRooms}
              connection={connection}
              canCreate={connection === 'open'}
            />
          ) : (
            <div className="room">
              <div style={{ display: 'grid', gap: 'var(--s-4)', minWidth: 0 }}>
                <div className="stage-card glass" data-tier="panel" data-refract="true">
                  <div className="stage-card__top">
                    <span className="room-code">
                      <Icon name="signal" size={14} />
                      {snapshot.code}
                    </span>
                    {role === 'host' ? (
                      <Chip tone="accent" icon="crown">
                        Host
                      </Chip>
                    ) : (
                      <Chip icon="headphones">Listening</Chip>
                    )}
                    <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
                      <GlassButton size="sm" icon="plus" onClick={() => setSheet('search')}>
                        Add track
                      </GlassButton>
                      <GlassButton size="sm" variant="ghost" icon="arrow-left" onClick={leaveRoom} aria-label="Leave room">
                        Leave
                      </GlassButton>
                    </div>
                  </div>

                  <Artwork item={currentItem} playing={Boolean(frame?.playing)} onPalette={setPaletteAccent} />

                  <div className="nowish">
                    <h2 className="now__title">{currentItem?.title ?? 'Nothing playing yet'}</h2>
                    <p className="now__artist">{currentItem ? currentItem.artist : role === 'host' ? 'Add a track to start the room' : 'Waiting for the host…'}</p>
                  </div>
                </div>

                <Transport
                  frame={frame}
                  durationMs={currentItem?.durationMs || controller?.durationMs() || 0}
                  localPositionMs={localPosition}
                  isHost={role === 'host'}
                  playing={Boolean(frame?.playing)}
                  volume={volume}
                  onVolume={setVolume}
                  onSeek={(positionMs) => room.send({ type: 'SEEK', positionMs })}
                  onToggle={togglePlay}
                  onSkip={skip}
                  telemetry={telemetry}
                  referencePositionMs={referencePosition()}
                />

                <QueuePanel
                  queue={snapshot.queue}
                  currentId={currentItem?.id ?? null}
                  isHost={role === 'host'}
                  onPlayNow={(itemId) => room.send({ type: 'PLAY_QUEUE_ITEM', itemId })}
                  onRemove={(itemId) => room.send({ type: 'QUEUE_REMOVE', itemId })}
                  onSearch={() => setSheet('search')}
                />
              </div>

              <div style={{ display: 'grid', gap: 'var(--s-4)', minWidth: 0 }}>
                <PeerList peers={snapshot.peers} hostId={snapshot.hostId} youId={clientId} onCopyInvite={copyInvite} />
                <ChatPanel
                  messages={snapshot.chat}
                  youId={clientId}
                  onSend={(text) => room.send({ type: 'CHAT_SEND', text })}
                  onReact={(emoji) => room.send({ type: 'REACTION', emoji })}
                />
              </div>
            </div>
          )}
        </main>

        {/* The YouTube iframe host is mounted once for the app lifetime: remounting
            it would destroy a live player and desync the room. */}
        <div className="yt-host" aria-hidden="true">
          <div ref={ytHostRef} id="yt-player" />
        </div>
      </div>

      {/* Floating reactions */}
      <div className="reaction-layer" aria-hidden="true">
        {room.reactions.map((r, i) => (
          <span
            key={r.key}
            className="reaction-float"
            style={{
              left: `${12 + ((i * 37) % 76)}%`,
              ['--drift' as string]: `${((i % 2 ? 1 : -1) * (12 + (i % 5) * 8)).toFixed(0)}px`,
              ['--spin' as string]: `${(i % 3 ? 1 : -1) * 10}deg`,
            }}
          >
            {r.emoji}
          </span>
        ))}
      </div>

      <div className="toasts" role="status" aria-live="polite">
        {room.toasts.map((t) => (
          <div key={t.id} className="toast" data-kind={t.kind}>
            <Icon name={t.kind === 'error' ? 'wow' : t.kind === 'success' ? 'check' : 'sparkle'} size={16} />
            <span>{t.message}</span>
            <button type="button" aria-label="Dismiss" onClick={() => room.dismissToast(t.id)} style={{ marginLeft: 4, opacity: 0.6 }}>
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}
      </div>

      {sheet === 'join' ? <JoinSheet onClose={() => setSheet(null)} onJoin={(code) => { joinRoom(code); setSheet(null); }} /> : null}
      {sheet === 'search' ? (
        <SearchSheet
          onClose={() => setSheet(null)}
          onPick={onSearchResult}
          onDirectLink={addFromUrl}
          hasKey={Boolean(apiKey)}
          onOpenSettings={() => setSheet('settings')}
          search={(q) => searchMusic(q, apiKey)}
        />
      ) : null}
      {sheet === 'invite' && snapshot ? <InviteSheet code={snapshot.code} onClose={() => setSheet(null)} /> : null}
      {sheet === 'settings' ? (
        <SettingsSheet
          settings={settings}
          onClose={() => setSheet(null)}
          onSave={updateSettings}
          connection={connection}
          rtt={room.clock.rttMs}
        />
      ) : null}

    </>
  );
}

export type { SyncFrame };
