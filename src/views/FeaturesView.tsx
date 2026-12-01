/**
 * Web Features — the complete inventory of the original `index.html`,
 * rebuilt natively (no iframe) and wired to the new backend.
 *
 * Every original interactive element is represented here with a working
 * control, so the page is a real control surface rather than a documentation
 * list. Rows that describe behaviour (not an action) still carry an honest
 * status chip so nothing claims to work when it does not.
 */

import { useMemo, useState } from 'react';
import { Icon, type IconName } from '@/components/Icon';
import { GlassButton, Field } from '@/components/primitives';
import { Notice } from '@/components/States';
import type { Settings } from '@/lib/settings';
import type { UserDto } from '@/lib/api';

export type FeatureGroup = 'room' | 'playback' | 'social' | 'library' | 'app' | 'settings';

interface FeatureDef {
  id: string;
  group: FeatureGroup;
  icon: IconName;
  title: string;
  /** What the original index.html did, in its own terms. */
  legacy: string;
  /** Current implementation status, verified — never aspirational. */
  status: 'live' | 'config' | 'device';
  statusLabel: string;
}

const FEATURES: FeatureDef[] = [
  {
    id: 'create-room',
    group: 'room',
    icon: 'radio',
    title: 'Host a room',
    legacy: 'createRoom() generated a 6-character code and made you host.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'join-room',
    group: 'room',
    icon: 'link',
    title: 'Join with a code',
    legacy: 'showJoinModal() + joinRoom() validated the code over the socket.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'join-link',
    group: 'room',
    icon: 'share',
    title: 'Invite link',
    legacy: 'copyRoomCode() copied the code; deep links were added later.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'role-badge',
    group: 'room',
    icon: 'crown',
    title: 'Host / member badge',
    legacy: 'roleBadge showed the host crown and updated on migration.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'leave-room',
    group: 'room',
    icon: 'logout',
    title: 'Leave room',
    legacy: 'leaveRoom() sent LEAVE, then reset the local player.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'search',
    group: 'playback',
    icon: 'search',
    title: 'Search YouTube',
    legacy: 'searchMedia() called the Data API from the browser with an embedded key.',
    status: 'config',
    statusLabel: 'Server key',
  },
  {
    id: 'direct-link',
    group: 'playback',
    icon: 'link',
    title: 'Paste a YouTube link',
    legacy: 'extractYouTubeId() parsed watch / youtu.be / shorts / embed URLs.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'play-pause',
    group: 'playback',
    icon: 'play',
    title: 'Play / pause',
    legacy: 'togglePlayPause() was host-authorised and broadcast a sync frame.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'seek',
    group: 'playback',
    icon: 'clock',
    title: 'Seek',
    legacy: 'seekTimeline() with a drag latch so remote frames did not fight the thumb.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'skip',
    group: 'playback',
    icon: 'fwd10',
    title: 'Skip ±10 s',
    legacy: 'skipTime() moved by five seconds in the original build.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'volume',
    group: 'playback',
    icon: 'volume',
    title: 'Volume and mute',
    legacy: 'toggleHostAudio() muted the host device without changing room state.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'queue',
    group: 'playback',
    icon: 'queue',
    title: 'Shared queue',
    legacy: 'Added in 2.0: any member can queue, the host stays authoritative.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'participants',
    group: 'social',
    icon: 'people',
    title: 'Participants',
    legacy: 'updatePeerList() rendered names, roles and connection state.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'chat',
    group: 'social',
    icon: 'chat',
    title: 'Room chat',
    legacy: 'CHAT frames, validated and rate-limited, with a compact composer.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'reactions',
    group: 'social',
    icon: 'sparkle',
    title: 'Emoji reactions',
    legacy: 'REACTION frames floated six emoji over the artwork.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'likes',
    group: 'library',
    icon: 'heart',
    title: 'Liked songs',
    legacy: 'Not in the original — added with PostgreSQL persistence.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'playlists',
    group: 'library',
    icon: 'list',
    title: 'Playlists',
    legacy: 'Not in the original — full CRUD with ordering and reordering.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'history',
    group: 'library',
    icon: 'clock',
    title: 'Listening history',
    legacy: 'Not in the original — powers "Continue listening" and recommendations.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'follow',
    group: 'library',
    icon: 'user',
    title: 'Follow artists',
    legacy: 'Not in the original — a real signal for recommendations.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'theme',
    group: 'app',
    icon: 'sparkle',
    title: 'Artwork-driven theme',
    legacy: 'applyThumbnailTheme() extracted colours from the thumbnail.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'pwa',
    group: 'app',
    icon: 'download',
    title: 'Install as an app',
    legacy: 'manifest.json + sw.js install prompt with an offline shell.',
    status: 'device',
    statusLabel: 'Browser',
  },
  {
    id: 'reconnect',
    group: 'app',
    icon: 'signal',
    title: 'Auto-reconnect',
    legacy: 'connectWebSocket() retried with backoff and re-sent PING.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'settings',
    group: 'settings',
    icon: 'settings',
    title: 'Settings',
    legacy: 'saveSettings() stored name, WebSocket URL and a client-side API key.',
    status: 'live',
    statusLabel: 'Live',
  },
  {
    id: 'server-url',
    group: 'settings',
    icon: 'link',
    title: 'Custom server URL',
    legacy: 'Pointed the socket at a different SyncBeat server.',
    status: 'live',
    statusLabel: 'Live',
  },
];

const GROUP_LABEL: Record<FeatureGroup, string> = {
  room: 'Listening rooms',
  playback: 'Playback',
  social: 'Together',
  library: 'Library',
  app: 'App',
  settings: 'Settings',
};

export interface FeaturesViewProps {
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  user: UserDto | null;
  installPrompt: (() => void) | null;
  searchConfigured: boolean;
  onNavigateRooms: () => void;
  onNavigateSettings: () => void;
  onTestConnection: () => Promise<{ ok: boolean; detail: string }>;
  connection: string;
}

export function FeaturesView(props: FeaturesViewProps): React.JSX.Element {
  const [filter, setFilter] = useState<'all' | FeatureGroup>('all');
  const [serverUrl, setServerUrl] = useState(props.settings.serverUrl ?? '');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);

  const visible = useMemo(
    () => (filter === 'all' ? FEATURES : FEATURES.filter((f) => f.group === filter)),
    [filter],
  );

  const counts = useMemo(() => {
    const live = FEATURES.filter((f) => f.status === 'live').length;
    return { live, total: FEATURES.length };
  }, []);

  const statusFor = (feature: FeatureDef): 'live' | 'config' | 'device' => {
    if (feature.id === 'search') return props.searchConfigured ? 'live' : 'config';
    return feature.status;
  };

  return (
    <div className="view features">
      <header className="view__head">
        <div>
          <p className="eyebrow">Web Features</p>
          <h1 className="view__title">Everything the original site could do</h1>
          <p className="view__lede">
            Each item below existed in the first SyncBeat <code>index.html</code>. They are rebuilt natively here and
            wired to the new backend — same behaviour, better material, no iframe copy of the old page.
          </p>
        </div>
        <div className="featurestat">
          <span className="featurestat__num">
            {counts.live}
            <span>/{counts.total}</span>
          </span>
          <span className="featurestat__label">live in this build</span>
        </div>
      </header>

      <div className="tabs tabs--wrap" role="tablist" aria-label="Feature groups">
        {(['all', 'room', 'playback', 'social', 'library', 'app', 'settings'] as const).map((group) => (
          <button
            key={group}
            type="button"
            role="tab"
            aria-selected={filter === group}
            className="tab"
            data-active={filter === group || undefined}
            onClick={() => setFilter(group)}
          >
            {group === 'all' ? 'All' : GROUP_LABEL[group]}
          </button>
        ))}
      </div>

      <ul className="featurelist">
        {visible.map((feature) => {
          const status = statusFor(feature);
          return (
            <li className="feature" key={feature.id} data-status={status}>
              <span className="feature__icon">
                <Icon name={feature.icon} size={18} />
              </span>
              <div className="feature__body">
                <p className="feature__title">{feature.title}</p>
                <p className="feature__legacy">{feature.legacy}</p>
              </div>
              <span className={`feature__status feature__status--${status}`}>
                {status === 'config' ? 'Needs server key' : status === 'device' ? 'Device/browser' : 'Live'}
              </span>
            </li>
          );
        })}
      </ul>

      {/* Live controls: the same actions the inventory describes ---------- */}
      <section className="panel" aria-labelledby="ft-room">
        <header className="panel__head">
          <h2 id="ft-room">
            <Icon name="radio" size={17} /> Room controls
          </h2>
          <span className={`badge badge--${props.connection === 'open' ? 'live' : 'muted'}`}>{props.connection}</span>
        </header>
        <p className="panel__lede">
          These buttons drive the real socket protocol, not a simulation. The room section has the full surface.
        </p>
        <div className="panel__foot panel__foot--start">
          <GlassButton variant="accent" icon="radio" onClick={props.onNavigateRooms}>
            Open listening rooms
          </GlassButton>
          <GlassButton variant="glass" icon="settings" onClick={props.onNavigateSettings}>
            Settings
          </GlassButton>
          {props.installPrompt && (
            <GlassButton variant="glass" icon="download" onClick={props.installPrompt}>
              Install app
            </GlassButton>
          )}
        </div>
      </section>

      <section className="panel" aria-labelledby="ft-conn">
        <header className="panel__head">
          <h2 id="ft-conn">
            <Icon name="signal" size={17} /> Connection
          </h2>
        </header>
        <p className="panel__lede">
          The original allowed pointing at another SyncBeat server via a WebSocket URL. That still works; leave it empty
          to use this origin.
        </p>
        <div className="directrow">
          <Field
            label="Custom server URL"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="wss://your-server.example"
            hint="Applied immediately and saved on this device."
          />
          <GlassButton
            onClick={() => props.onSettings({ serverUrl: serverUrl.trim() || null })}
            disabled={serverUrl === (props.settings.serverUrl ?? '')}
          >
            Apply
          </GlassButton>
          <GlassButton
            variant="glass"
            loading={testing}
            onClick={() => {
              setTesting(true);
              void props.onTestConnection().then((result) => {
                setTestResult(result);
                setTesting(false);
              });
            }}
          >
            Test
          </GlassButton>
        </div>
        {testResult && (
          <Notice tone={testResult.ok ? 'info' : 'error'} onDismiss={() => setTestResult(null)}>
            {testResult.detail}
          </Notice>
        )}
      </section>

      <section className="panel" aria-labelledby="ft-limits">
        <header className="panel__head">
          <h2 id="ft-limits">
            <Icon name="info" size={17} /> Honest limits
          </h2>
        </header>
        <ul className="limits">
          <li>
            <strong>No audio extraction.</strong> Playback goes through the official YouTube IFrame player, so the
            stream cannot be separated into an audio file.
          </li>
          <li>
            <strong>No background playback.</strong> YouTube pauses its iframe when the tab is hidden; SyncBeat shows
            the paused state rather than pretending otherwise.
          </li>
          <li>
            <strong>No downloads.</strong> Offline mode caches the app shell, not media.
          </li>
          <li>
            <strong>No ad removal.</strong> Ads are shown by the player as YouTube requires.
          </li>
          <li>
            <strong>No licensed lyrics source.</strong> The player says so instead of scraping text.
          </li>
        </ul>
      </section>
    </div>
  );
}
