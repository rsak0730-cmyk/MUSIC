/**
 * SyncBeat 3.0 application shell.
 *
 * Owns: identity (guest/account), settings, routing, the persistent player,
 * the room connection and the modal layer. Sections are pure views that receive
 * what they need — no view reaches into the socket or storage directly.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { GlassDefs } from '@/components/GlassDefs';
import { GlassProvider } from '@/glass/GlassProvider';
import { Stage } from '@/components/Stage';
import { Nav } from '@/components/Nav';
import { AuthSheet } from '@/components/AuthSheet';
import { Icon } from '@/components/Icon';
import { GlassButton } from '@/components/primitives';
import { Notice } from '@/components/States';

import { HomeView } from '@/views/HomeView';
import { ExploreView } from '@/views/ExploreView';
import { LibraryView, PlaylistDetail, type LibraryTab } from '@/views/LibraryView';
import { RoomsView } from '@/views/RoomsView';
import { ArtistView } from '@/views/ArtistView';
import { SettingsView } from '@/views/SettingsView';
import { FeaturesView } from '@/views/FeaturesView';
import { PlayerView, MiniPlayer } from '@/views/PlayerView';

import { PlayerProvider, usePlayer, currentTrack } from '@/store/player';
import { usePlayerBridge } from '@/hooks/usePlayerBridge';
import { useRoomPlayback } from '@/hooks/useRoomPlayback';
import { YouTubeProvider } from '@/sync/providers';
import { useRoom } from '@/hooks/useRoom';
import { useArtworkTexture, useMaterialSettings, useSpecularTracking } from '@/hooks/useGlass';
import {
  hideSplash,
  initNative,
  isNative,
  onBackButton,
  onDeepLink,
  onNetworkChange,
  roomCodeFromDeepLink,
} from '@/native/platform';
import { closeApp } from '@/native/closeApp';
import { apiBase, loadServerBase } from '@/lib/server';
import { ServerSetup } from '@/views/ServerSetup';
import { useRouter, type RouteName } from '@/lib/router';
import { api, describeFailure, type PlaylistDto, type ProviderReport, type SearchHit, type TrackDto, type UserDto } from '@/lib/api';
import { loadSettings, rememberRoom, saveSettings, type Settings } from '@/lib/settings';
import { parseRoomFromLocation } from '@/lib/deeplink';

const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '3.0.0';

function Shell(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [user, setUser] = useState<UserDto | null>(null);
  const [identityResolved, setIdentityResolved] = useState(false);
  // Native first run: the APK ships bundled assets, so until a backend address
  // is known every screen would show an offline state. Ask once, up front.
  const [needsServer, setNeedsServer] = useState(
    () => isNative() && !apiBase(),
  );
  const [capabilities, setCapabilities] = useState<ProviderReport | null>(null);
  const [searchConfigured, setSearchConfigured] = useState(false);
  const [playlists, setPlaylists] = useState<PlaylistDto[]>([]);
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  const [likeCount, setLikeCount] = useState(0);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('liked');
  const [playerOpen, setPlayerOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'register' | 'upgrade'>('signin');
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [installPrompt, setInstallPrompt] = useState<(() => void) | null>(null);
  const [storageEstimate, setStorageEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const [pendingRoom, setPendingRoom] = useState<string | null>(() => parseRoomFromLocation());
  const playerOpenedHistory = useRef(false);

  const router = useRouter();
  const room = useRoom(settings.serverUrl);
  const player = usePlayer();
  const bridge = usePlayerBridge(true);
  const track = currentTrack(player.state);

  /* ------------------------------------------------------- room playback */

  // The engine drives the same controller the UI does. Created once the player
  // exists; until then `provider` is null and the hook does nothing, which is
  // the honest state rather than scheduling against a player that is not there.
  const [provider, setProvider] = useState<YouTubeProvider | null>(null);
  useEffect(() => {
    if (!bridge.playerReady) return;
    const controller = bridge.controllerRef.current;
    if (!controller) return;
    setProvider(new YouTubeProvider(controller));
  }, [bridge.playerReady, bridge.controllerRef]);

  const roomActive = Boolean(room.snapshot);

  // Mirror the room's item into the player store.
  //
  // The player UI renders from the store, not from the room, so without this a
  // device in a room shows whatever it last played locally while the room plays
  // something else — the title, artwork and duration would all be wrong, and the
  // seek slider would be scaled to the wrong length.
  //
  // Written as a `source`-tagged playQueue so the store knows these items came
  // from the room and does not treat them as a local queue change.

  useRoomPlayback({
    room,
    provider,
    // Not playerReady: that only means the IFrame API exists. The barrier must
    // hear about this specific video being loaded, or the room schedules a start
    // this device cannot meet and it spends the track catching up.
    loaded: bridge.cued,
    buffering: bridge.buffering,
    loadedVideoId: bridge.loadedVideoId,
    preload: (videoId, positionMs) => {
      // Load without autoplay: the COMMIT decides when playback begins.
      const controller = bridge.controllerRef.current;
      controller?.load(videoId, positionMs, false);
    },
    follow: roomActive,
    onStatusChange: room.reportDrift,
  });

  /* ------------------------------------------------------------- identity */

  const refreshLibrary = useCallback(async () => {
    const [likes, playlistRes] = await Promise.all([api.likes(), api.playlists()]);
    if (likes.ok) {
      setLikedIds(new Set(likes.data.items.map((i) => i.id)));
      setLikeCount(likes.data.items.length);
    }
    if (playlistRes.ok) setPlaylists(playlistRes.data.playlists);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const me = await api.me();
      if (cancelled) return;
      if (me.ok && me.data.user) setUser(me.data.user);
      setIdentityResolved(true);
      const providers = await api.providers();
      if (!cancelled && providers.ok) setCapabilities(providers.data);
      const config = await fetch('/api/config').then((r) => r.json()).catch(() => null);
      if (!cancelled && config) setSearchConfigured(Boolean(config.searchConfigured));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (user) void refreshLibrary();
    else {
      setLikedIds(new Set());
      setLikeCount(0);
      setPlaylists([]);
    }
  }, [user, refreshLibrary]);

  /* ---------------------------------------------------------- preferences */

  useEffect(() => {
    saveSettings(settings);
    document.documentElement.dataset.palette = settings.palette;
    document.documentElement.dataset.glass = settings.glass;
    document.documentElement.dataset.motion = settings.motion;
  }, [settings]);

  useMaterialSettings({
    glass: settings.glass,
    palette: settings.palette,
    motion: settings.motion,
    accent: bridge.accent?.a ?? null,
    accentRgb: bridge.accent?.rgb ?? null,
  });
  useSpecularTracking(settings.glass !== 'off' && settings.motion === 'full');
  useArtworkTexture(track?.thumbnail ?? null);

  const patchSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  /* -------------------------------------------------------------- network */

  useEffect(() => {
    const up = (): void => setOnline(true);
    const down = (): void => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  useEffect(() => {
    // beforeinstallprompt is Chrome/Android only; keep the event to re-fire later.
    const handler = (event: Event): void => {
      event.preventDefault();
      const promptEvent = event as Event & { prompt: () => Promise<void> };
      setInstallPrompt(() => () => void promptEvent.prompt());
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  useEffect(() => {
    if (!('storage' in navigator) || !navigator.storage?.estimate) return;
    void navigator.storage.estimate().then((estimate) => {
      if (estimate.usage !== undefined && estimate.quota !== undefined) {
        setStorageEstimate({ usage: estimate.usage, quota: estimate.quota });
      }
    });
  }, []);

  /* ------------------------------------------------------------- library */

  const toggleLike = useCallback(
    async (t: TrackDto) => {
      if (!user) {
        setAuthMode('signin');
        setAuthOpen(true);
        return;
      }
      const key = t.id ?? `yt:${t.providerTrackId}`;
      const isLiked = likedIds.has(key);
      // Optimistic, reconciled below: the heart must respond within a frame.
      setLikedIds((prev) => {
        const next = new Set(prev);
        if (isLiked) next.delete(key);
        else next.add(key);
        return next;
      });
      setLikeCount((n) => Math.max(0, n + (isLiked ? -1 : 1)));

      const res = isLiked
        ? await api.unlike(t.id)
        : await api.like({
            providerTrackId: t.providerTrackId,
            title: t.title,
            artist: t.artist,
            thumbnail: t.thumbnail,
            durationMs: t.durationMs,
          });
      if (!res.ok) {
        // Revert to the server's truth instead of leaving the UI lying.
        await refreshLibrary();
      } else if (!isLiked && res.ok && res.data && 'track' in res.data && res.data.track) {
        const created = (res.data as { track: TrackDto }).track;
        setLikedIds((prev) => new Set(prev).add(created.id));
      }
    },
    [user, likedIds, refreshLibrary],
  );

  const playTracks = useCallback(
    (first: TrackDto, queue?: TrackDto[]) => {
      const items = queue && queue.length > 0 ? queue : [first];
      const startIndex = Math.max(0, items.findIndex((t) => t.providerTrackId === first.providerTrackId));
      player.dispatch({ type: 'playQueue', items, startIndex });
    },
    [player],
  );

  /* ------------------------------------------------------------ room sync */

  // When this device is a room member, the room's track becomes the local queue
  // so the mini player and full player show the room's music.
  const nowPlaying = room.snapshot?.nowPlaying;
  useEffect(() => {
    if (!nowPlaying) return;
    const item = nowPlaying.item;
    const local = track;
    if (local && local.providerTrackId === item.videoId) return;
    player.dispatch({
      type: 'playQueue',
      items: [
        {
          id: item.id,
          provider: 'youtube',
          providerTrackId: item.videoId,
          title: item.title,
          artist: item.artist,
          album: null,
          thumbnail: item.thumbnail,
          durationMs: item.durationMs,
          embeddable: true,
        },
      ],
      startIndex: 0,
      // The reducer keeps room mode for a room-sourced queue, so this no longer
      // depends on the mode dispatch below to undo a forced 'solo'.
      source: 'room',
    });
    player.dispatch({ type: 'mode', mode: 'room' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlaying?.item.videoId]);

  const playInRoom = useCallback(
    (t: TrackDto) => {
      room.send({
        type: 'QUEUE_ADD',
        item: {
          id: `mi_${Math.random().toString(36).slice(2, 10)}`,
          videoId: t.providerTrackId,
          title: t.title,
          artist: t.artist,
          thumbnail: t.thumbnail ?? '',
          durationMs: t.durationMs,
          addedById: room.clientId ?? 'local',
          addedByName: user?.displayName ?? 'Someone',
        },
      });
      room.toast(`Queued ${t.title}`);
    },
    [room],
  );

  /* -------------------------------------------------------------- routing */

  const navigate = useCallback(
    (route: RouteName) => {
      router.navigate({ name: route });
      window.scrollTo({ top: 0, behavior: settings.motion === 'reduced' ? 'auto' : 'smooth' });
    },
    [router, settings.motion],
  );

  /**
   * Opens an artist page.
   *
   * YouTube exposes no channel id in the search payload, only the display name,
   * so the name is both the identity and the search term. Encoding it in the
   * path keeps the URL shareable and lets the back button work.
   */
  const openArtist = useCallback(
    (name: string) => {
      const label = name.trim();
      if (!label) return;
      router.navigate({ name: 'artist', param: label, label });
      window.scrollTo({ top: 0, behavior: settings.motion === 'reduced' ? 'auto' : 'smooth' });
    },
    [router, settings.motion],
  );

  const openPlayer = useCallback(() => {
    if (!track) return;
    setPlayerOpen(true);
    // Push a history entry so Android Back closes the player rather than leaving.
    if (typeof window !== 'undefined') {
      window.history.pushState({ overlay: 'player' }, '', window.location.pathname + window.location.search);
      playerOpenedHistory.current = true;
    }
  }, [track]);

  const closePlayer = useCallback(() => {
    setPlayerOpen(false);
    if (playerOpenedHistory.current) {
      playerOpenedHistory.current = false;
      window.history.back();
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPop = (): void => {
      if (playerOpen) {
        playerOpenedHistory.current = false;
        setPlayerOpen(false);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [playerOpen]);

  /* ------------------------------------------------------ native boot */

  useEffect(() => {
    if (!isNative()) return;
    let dispose: (() => void) | undefined;

    // The APK ships bundled assets and calls a real server, so the base URL has
    // to be resolved before the first API call. Doing it here (rather than at
    // module load) keeps the web path untouched.
    loadServerBase();
    if (!apiBase()) setNeedsServer(true);

    void initNative({ onExit: () => void closeApp(), dark: true }).then((off) => {
      dispose = off;
      // The shell has painted: drop the launch splash rather than on a timer,
      // so a cold start on a slow device never shows a white frame.
      void hideSplash();
    });

    return () => dispose?.();
  }, []);

  /* ------------------------------------------------------ native shell */

  // Android hardware back. The platform handler cannot know what is open, so it
  // asks the web layer: close the player, then close a sheet, then let the
  // router pop history, then exit. Deferring everything else to the existing
  // popstate path keeps one source of truth for navigation.
  useEffect(() => {
    if (!isNative()) return;
    const off = onBackButton.on(({ canGoBack }) => {
      if (playerOpen) {
        closePlayer();
        return;
      }
      if (authOpen) {
        setAuthOpen(false);
        return;
      }
      if (canGoBack) {
        window.history.back();
        return;
      }
      // At the root with nothing open: leaving is the correct behaviour.
      void closeApp();
    });
    return off;
  }, [playerOpen, closePlayer, authOpen]);

  // Deep links: syncbeat://room/ABC123 focuses that room instead of reloading.
  useEffect(() => {
    if (!isNative()) return;
    return onDeepLink.on(({ url }) => {
      const code = roomCodeFromDeepLink(url);
      if (code) {
        setPendingRoom(code);
        navigate('rooms');
      }
    });
  }, [navigate]);

  // Connectivity from the OS rather than navigator.onLine, which lies behind a
  // captive portal. Drives the existing offline banner.
  useEffect(() => {
    if (!isNative()) return;
    return onNetworkChange.on(({ connected }) => setOnline(connected));
  }, []);

  /* ---------------------------------------------------------- keyboard */

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing = target && /input|textarea|select/i.test(target.tagName);
      if (typing) return;

      if (event.key === '/') {
        event.preventDefault();
        navigate('explore');
      } else if (event.key === ' ' && track && !playerOpen) {
        event.preventDefault();
        bridge.toggle();
      } else if (event.key === 'ArrowRight' && event.shiftKey) {
        bridge.next();
      } else if (event.key === 'ArrowLeft' && event.shiftKey) {
        bridge.prev();
      } else if (event.key.toLowerCase() === 'm') {
        const next = player.state.muted ? false : true;
        player.dispatch({ type: 'mute', muted: next });
        bridge.setVolume(next ? 0 : player.state.volume || 0.8);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, track, playerOpen, bridge, player]);

  /* ---------------------------------------------------------- like state */

  const likedKeyFor = useCallback(
    (t: Pick<TrackDto, 'id' | 'providerTrackId'>): boolean =>
      likedIds.has(t.id) || likedIds.has(`yt:${t.providerTrackId}`),
    [likedIds],
  );

  const likedTracks = useMemo(() => Array.from(likedIds), [likedIds]);

  /* --------------------------------------------------------------- render */

  const testConnection = useCallback(async (): Promise<{ ok: boolean; detail: string }> => {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) return { ok: false, detail: `Server answered ${res.status}.` };
      const body = (await res.json()) as { ok?: boolean; db?: string; rooms?: number };
      return {
        ok: Boolean(body.ok),
        detail: `Server OK · database ${body.db ?? 'unknown'} · ${body.rooms ?? 0} active room(s)`,
      };
    } catch {
      return { ok: false, detail: 'Could not reach the server on this origin.' };
    }
  }, []);

  const authOpenMode = user?.isGuest ? 'upgrade' : authMode;

  if (needsServer) {
    return (
      <ServerSetup
        onReady={() => {
          setNeedsServer(false);
          // A new backend means new identity and library: reload cleanly rather
          // than keeping state fetched from nowhere.
          window.location.reload();
        }}
        onSkip={() => setNeedsServer(false)}
      />
    );
  }

  return (
    <>
      <GlassDefs />
      <Stage accent={bridge.accent} intensity={settings.glass === 'off' ? 'off' : settings.glass === 'lite' ? 'lite' : 'full'} />

      <div className="app" data-player-open={playerOpen || undefined}>
        <a className="skip" href="#main">
          Skip to content
        </a>

        <aside className="sidebar">
          <div className="brand">
            <span className="brand__mark" aria-hidden="true">
              <span className="brand__pulse" />
            </span>
            <span className="brand__name">SyncBeat</span>
          </div>
          <Nav
            active={router.route.name}
            onNavigate={navigate}
            roomPeers={room.snapshot?.peers.length ?? 0}
            likeCount={likeCount}
          />
          <div className="sidebar__foot">
            {user ? (
              <button
                type="button"
                className="accountchip"
                onClick={() => navigate('settings')}
                aria-label={`Account: ${user.displayName}`}
              >
                <span className="avatar avatar--sm" style={{ ['--hue' as string]: user.avatarHue }} aria-hidden="true">
                  {user.displayName.slice(0, 1).toUpperCase()}
                </span>
                <span className="accountchip__text">
                  <span className="accountchip__name">{user.displayName}</span>
                  <span className="accountchip__kind">{user.isGuest ? 'Guest' : 'Signed in'}</span>
                </span>
              </button>
            ) : identityResolved ? (
              <GlassButton variant="glass" size="sm" icon="user" onClick={() => { setAuthMode('signin'); setAuthOpen(true); }}>
                Sign in
              </GlassButton>
            ) : null}
          </div>
        </aside>

        <main className="main" id="main">
          {!online && <Notice tone="error">You are offline. Cached pages work; API calls will fail until you reconnect.</Notice>}

          {router.route.name === 'home' && (
            <HomeView
              user={user}
              likeCount={likeCount}
              currentTrackId={track?.providerTrackId ?? null}
              isPlaying={player.state.status === 'playing'}
              onPlay={playTracks}
              onLike={(t) => void toggleLike(t)}
              likedIds={likedIds}
              onNavigate={navigate}
              onCategory={(query) => router.navigate({ name: 'explore', query })}
              searchConfigured={searchConfigured}
              onConnect={() => navigate('settings')}
            />
          )}

          {router.route.name === 'explore' && (
            <ExploreView
              initialQuery={router.route.query}
              searchConfigured={searchConfigured}
              currentTrackId={track?.providerTrackId ?? null}
              isPlaying={player.state.status === 'playing'}
              likedIds={likedIds}
              onPlay={playTracks}
              onLike={(t) => void toggleLike(t)}
              onArtist={openArtist}
              onAddToPlaylist={(t) => {
                if (!user) {
                  setAuthMode('signin');
                  setAuthOpen(true);
                  return;
                }
                if (playlists.length === 0) {
                  navigate('library');
                  return;
                }
                void api.addToPlaylist(playlists[0]!.id, { providerTrackId: t.providerTrackId, title: t.title, artist: t.artist, thumbnail: t.thumbnail, durationMs: t.durationMs }).then((res) => {
                  if (res.ok) room.toast(`Added to ${playlists[0]!.title}`);
                  else room.toast(describeFailure(res.failure), 'error');
                });
              }}
              onFollow={(hit: SearchHit) => {
                if (!user) {
                  setAuthMode('signin');
                  setAuthOpen(true);
                  return;
                }
                void api.follow({ providerId: `channel:${hit.artist}`, name: hit.artist }).then((res) => {
                  room.toast(res.ok ? `Following ${hit.artist}` : describeFailure(res.failure), res.ok ? 'info' : 'error');
                });
              }}
              onQueryChange={(query) => router.navigate({ name: 'explore', query }, { replace: true })}
            />
          )}

          {router.route.name === 'library' && (
            <LibraryView
              tab={libraryTab}
              onTab={setLibraryTab}
              signedIn={Boolean(user)}
              onSignIn={() => { setAuthMode(user?.isGuest ? 'upgrade' : 'signin'); setAuthOpen(true); }}
              currentTrackId={track?.providerTrackId ?? null}
              isPlaying={player.state.status === 'playing'}
              onPlay={playTracks}
              onLike={(t) => void toggleLike(t)}
              likedIds={likedIds}
              onOpenPlaylist={(id) => router.navigate({ name: 'playlist', param: id })}
              onPlayPlaylist={(_playlist, tracks) => tracks[0] && playTracks(tracks[0], tracks)}
              onLibraryChanged={() => void refreshLibrary()}
            />
          )}

          {router.route.name === 'playlist' && router.route.param && (
            <PlaylistDetail
              playlistId={router.route.param}
              currentTrackId={track?.providerTrackId ?? null}
              isPlaying={player.state.status === 'playing'}
              onBack={() => navigate('library')}
              onPlay={playTracks}
              likedIds={likedIds}
              onLike={(t) => void toggleLike(t)}
            />
          )}

          {router.route.name === 'artist' && router.route.param && (
            <ArtistView
              providerId={router.route.param}
              name={router.route.label ?? router.route.param}
              currentTrackId={track?.providerTrackId ?? null}
              isPlaying={player.state.status === 'playing'}
              onBack={() => navigate('explore')}
              onPlay={playTracks}
              likedIds={likedIds}
              onLike={(t) => void toggleLike(t)}
              onArtist={(name) => openArtist(name)}
            />
          )}

          {router.route.name === 'rooms' && (
            <RoomsView
              room={room}
              settings={settings}
              user={user}
              recentRooms={settings.recentRooms}
              pendingRoom={pendingRoom}
              onPendingHandled={() => setPendingRoom(null)}
              onPlayInRoom={playInRoom}
              onRememberRoom={(code) => setSettings((prev) => rememberRoom(prev, code))}
              onOpenPlayer={openPlayer}
            />
          )}

          {router.route.name === 'features' && (
            <FeaturesView
              settings={settings}
              onSettings={patchSettings}
              user={user}
              installPrompt={installPrompt}
              searchConfigured={searchConfigured}
              onNavigateRooms={() => navigate('rooms')}
              onNavigateSettings={() => navigate('settings')}
              onTestConnection={testConnection}
              connection={room.connection}
            />
          )}

          {router.route.name === 'settings' && (
            <SettingsView
              settings={settings}
              onSettings={patchSettings}
              user={user}
              onSignIn={() => { setAuthMode(user?.isGuest ? 'upgrade' : 'signin'); setAuthOpen(true); }}
              onLogout={() => {
                void api.logout().then(() => {
                  setUser(null);
                  player.dispatch({ type: 'clear' });
                });
              }}
              onProfileUpdated={(updated) => setUser((prev) => (prev ? { ...prev, ...updated } : updated))}
              capabilities={capabilities}
              installPrompt={installPrompt}
              storageEstimate={storageEstimate}
              appVersion={APP_VERSION}
            />
          )}

          <footer className="footer">
            <span>
              SyncBeat {APP_VERSION} · music via the official YouTube IFrame player ·{' '}
              <button type="button" className="linkbtn" onClick={() => navigate('features')}>
                feature inventory
              </button>
            </span>
            <span className="footer__limits">No downloads · no background audio · no ad removal</span>
          </footer>
        </main>

        {track && (
          <MiniPlayer onOpen={openPlayer} bridge={bridge} roomPeers={room.snapshot?.peers.length ?? 0} />
        )}

        <PlayerView
          open={playerOpen}
          onClose={closePlayer}
          bridge={bridge}
          onSeekRequested={
            roomActive
              ? (positionMs) => {
                  // One request per gesture, carrying the sequence the UI was
                  // showing when the user released. A seek computed against a
                  // state that has since moved is rejected rather than applied.
                  room.send({ type: 'SEEK', positionMs, againstSeq: room.frame?.seq });
                }
              : undefined
          }
          canControlRoom={!roomActive || room.role === 'host'}
          onRoomTransport={
            roomActive
              ? {
                  // Every press is a request. The answer comes back as an
                  // authoritative frame, which the engine applies — including
                  // on this device, so the host cannot race ahead of the room.
                  // The buttons are disabled for members, and this is the
                  // second guard: a disabled attribute is a hint, not a
                  // permission system, and a keyboard or automation path can
                  // still reach the handler.
                  toggle: () => {
                    if (room.role !== 'host') return;
                    room.send({ type: 'CONTROL', action: room.frame?.playing ? 'pause' : 'play' });
                  },
                  seek: (positionMs: number) => {
                    if (room.role !== 'host') return;
                    room.send({ type: 'SEEK', positionMs, againstSeq: room.frame?.seq });
                  },
                  skip: (direction) => {
                    if (room.role !== 'host') return;
                    room.send({ type: 'CONTROL', action: direction });
                  },
                }
              : undefined
          }
          sync={
            roomActive
              ? {
                  phase: room.phase,
                  connection: room.connection,
                  ready: room.readyProgress,
                  drift: room.driftStatus,
                  driftMs: room.driftMs,
                  calibrated: room.clockCalibrated,
                }
              : undefined
          }
          lyricsAvailable={capabilities?.lyrics?.available ?? false}
          lyricsReason={capabilities?.lyrics?.reason ?? 'No licensed lyrics source is configured.'}
          playlists={playlists}
          onAddToPlaylist={(playlistId) => {
            if (!track) return;
            void api
              .addToPlaylist(playlistId, {
                providerTrackId: track.providerTrackId,
                title: track.title,
                artist: track.artist,
                thumbnail: track.thumbnail,
                durationMs: track.durationMs,
              })
              .then((res) => room.toast(res.ok ? 'Added to playlist' : describeFailure(res.failure), res.ok ? 'info' : 'error'));
          }}
          liked={track ? likedKeyFor(track) || likedIds.has(track.id) : false}
          onLike={() => track && void toggleLike(track)}
          onOpenRooms={() => navigate('rooms')}
          roomPeers={room.snapshot?.peers.length ?? 0}
        />

        <AuthSheet
          open={authOpen}
          mode={authOpenMode}
          currentUser={user}
          onClose={() => setAuthOpen(false)}
          onAuthed={(authed) => {
            setUser(authed);
            setAuthOpen(false);
            void refreshLibrary();
          }}
          onModeChange={setAuthMode}
        />

        {room.toasts.map((toast) => (
          <div key={toast.id} className={`toast toast--${toast.kind}`} role="status">
            <span>{toast.message}</span>
            <button type="button" className="iconbtn" onClick={() => room.dismissToast(toast.id)} aria-label="Dismiss">
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}

      </div>

      <span className="sr-only" aria-live="polite">
        {track ? `Now playing ${track.title} by ${track.artist}` : ''}
      </span>
      {likedTracks.length === 0 && null}
    </>
  );
}

export function App(): React.JSX.Element {
  // The renderer wraps everything: one WebGL context for the whole app, sitting
  // under the DOM. Adding it here (rather than inside Shell) keeps player state
  // out of the renderer's dependency graph.
  // The OS preference is read here rather than inside Shell so the renderer can
  // be created with the right motion policy from its very first frame.
  const prefersReduced = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Read once for the provider's first frame. The setting is re-read inside
  // Shell and applied there; this only decides whether a GL context is created
  // at all, which cannot be deferred without a frame of the wrong material.
  const [initialGlass] = useState(() => loadSettings().glass);

  return (
    <GlassProvider reducedMotion={prefersReduced} mode={initialGlass === 'off' ? 'css' : 'webgl'}>
      <PlayerProvider>
        <Shell />
      </PlayerProvider>
    </GlassProvider>
  );
}
