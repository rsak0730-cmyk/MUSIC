/**
 * Settings.
 *
 * Every control here writes somewhere real: appearance to localStorage + the
 * server (when signed in), account to the auth API, provider capabilities to
 * `/api/providers`. There are no dead toggles.
 */

import { useEffect, useState } from 'react';
import { Icon } from '@/components/Icon';
import { GlassButton, Field } from '@/components/primitives';
import { Notice, StatePanel } from '@/components/States';
import { api, describeFailure, type ProviderReport, type UserDto } from '@/lib/api';
import type { Settings } from '@/lib/settings';

export interface SettingsViewProps {
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  user: UserDto | null;
  onSignIn: () => void;
  onLogout: () => void;
  onProfileUpdated: (user: UserDto) => void;
  capabilities: ProviderReport | null;
  installPrompt: (() => void) | null;
  storageEstimate: { usage: number; quota: number } | null;
  appVersion: string;
}

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function SettingsView(props: SettingsViewProps): React.JSX.Element {
  const [name, setName] = useState(props.user?.displayName ?? '');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(props.user?.displayName ?? '');
  }, [props.user?.displayName]);

  const saveName = async (): Promise<void> => {
    if (!props.user) {
      props.onSettings({ name: name.trim() });
      setMessage('Display name saved for this device.');
      return;
    }
    setSaving(true);
    const res = await api.updateProfile(name.trim());
    setSaving(false);
    if (res.ok && res.data.user) {
      props.onProfileUpdated({ ...props.user, ...res.data.user });
      setMessage('Display name updated.');
    } else if (!res.ok) {
      setError(describeFailure(res.failure));
    }
  };

  const caps = props.capabilities?.providers.youtube;

  return (
    <div className="view settings">
      <header className="view__head">
        <div>
          <p className="eyebrow">Settings</p>
          <h1 className="view__title">Make it yours</h1>
        </div>
      </header>

      {message && <Notice tone="info" onDismiss={() => setMessage(null)}>{message}</Notice>}
      {error && <Notice tone="error" onDismiss={() => setError(null)}>{error}</Notice>}

      {/* Account ---------------------------------------------------------- */}
      <section className="panel" aria-labelledby="s-account">
        <header className="panel__head">
          <h2 id="s-account">
            <Icon name="user" size={17} /> Account
          </h2>
          <span className={`badge badge--${props.user?.isGuest ? 'muted' : 'live'}`}>
            {props.user ? (props.user.isGuest ? 'Guest' : 'Signed in') : 'Signed out'}
          </span>
        </header>

        {props.user ? (
          <>
            <div className="accountrow">
              <span
                className="avatar"
                style={{ ['--hue' as string]: props.user.avatarHue }}
                aria-hidden="true"
              >
                {props.user.displayName.slice(0, 1).toUpperCase()}
              </span>
              <div>
                <p className="accountrow__email">{props.user.isGuest ? 'Guest session' : props.user.email}</p>
                <p className="accountrow__hint">
                  {props.user.isGuest
                    ? 'Create an account to keep your library across devices.'
                    : 'Library synced to PostgreSQL on this server.'}
                </p>
              </div>
            </div>
            <div className="fieldrow">
              <Field label="Display name" value={name} onChange={(e) => setName(e.target.value)} maxLength={32} />
              <GlassButton onClick={() => void saveName()} loading={saving} disabled={!name.trim()}>
                Save
              </GlassButton>
            </div>
            <div className="panel__foot panel__foot--start">
              {props.user.isGuest ? (
                <GlassButton variant="accent" icon="user" onClick={props.onSignIn}>
                  Create account
                </GlassButton>
              ) : null}
              <GlassButton variant="ghost" icon="logout" onClick={props.onLogout}>
                Sign out
              </GlassButton>
            </div>
          </>
        ) : (
          <StatePanel
            icon="user"
            title="You are browsing as a guest"
            body="Likes, playlists and history need an account. Guests can still play music and host rooms."
            action={{ label: 'Sign in or create account', onClick: props.onSignIn }}
          />
        )}
      </section>

      {/* Appearance ------------------------------------------------------- */}
      <section className="panel" aria-labelledby="s-appearance">
        <header className="panel__head">
          <h2 id="s-appearance">
            <Icon name="sparkle" size={17} /> Appearance
          </h2>
        </header>

        <div className="setting">
          <div className="setting__text">
            <p className="setting__label">Glass material</p>
            <p className="setting__hint">Full refraction needs Chromium. Lite reduces GPU cost on older phones.</p>
          </div>
          <div className="segmented segmented--sm" role="radiogroup" aria-label="Glass quality">
            {(['full', 'lite', 'off'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={props.settings.glass === value}
                data-active={props.settings.glass === value || undefined}
                onClick={() => props.onSettings({ glass: value })}
              >
                {value === 'full' ? 'Full' : value === 'lite' ? 'Lite' : 'Off'}
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <div className="setting__text">
            <p className="setting__label">Palette</p>
            <p className="setting__hint">Adaptive takes its colours from the current artwork.</p>
          </div>
          <div className="segmented segmented--sm" role="radiogroup" aria-label="Palette">
            {(['aurora', 'studio', 'adaptive'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={props.settings.palette === value}
                data-active={props.settings.palette === value || undefined}
                onClick={() => props.onSettings({ palette: value })}
              >
                {value[0]!.toUpperCase() + value.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <div className="setting__text">
            <p className="setting__label">Reduce motion</p>
            <p className="setting__hint">Turns off stage drift, springs and layout morphs.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={props.settings.motion === 'reduced'}
            className="switch"
            onClick={() => props.onSettings({ motion: props.settings.motion === 'reduced' ? 'full' : 'reduced' })}
          >
            <span className="switch__knob" />
          </button>
        </div>
      </section>

      {/* Playback --------------------------------------------------------- */}
      <section className="panel" aria-labelledby="s-playback">
        <header className="panel__head">
          <h2 id="s-playback">
            <Icon name="headphones" size={17} /> Playback
          </h2>
        </header>
        <div className="setting">
          <div className="setting__text">
            <p className="setting__label">Autoplay in rooms</p>
            <p className="setting__hint">Start following the room the moment you join.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={props.settings.autoplay}
            className="switch"
            onClick={() => props.onSettings({ autoplay: !props.settings.autoplay })}
          >
            <span className="switch__knob" />
          </button>
        </div>
        {caps && (
          <div className="capability">
            <p className="capability__title">What this player can do</p>
            <ul className="capability__list">
              <li data-off={!caps.seek}>
                <Icon name={caps.seek ? 'check' : 'x'} size={14} /> Seeking inside a track
              </li>
              <li data-off={!caps.backgroundAudio}>
                <Icon name={caps.backgroundAudio ? 'check' : 'x'} size={14} /> Audio with the screen off
              </li>
              <li data-off={!caps.offline}>
                <Icon name={caps.offline ? 'check' : 'x'} size={14} /> Offline downloads
              </li>
              <li data-off={!caps.adFree}>
                <Icon name={caps.adFree ? 'check' : 'x'} size={14} /> Ad-free playback
              </li>
              <li data-off>
                <Icon name="x" size={14} /> Audio-only extraction
              </li>
            </ul>
            <p className="capability__note">
              These limits come from the YouTube player itself, not from SyncBeat. They are shown here rather than
              hidden, and the app never fakes them.
            </p>
          </div>
        )}
      </section>

      {/* Install / storage ------------------------------------------------ */}
      <section className="panel" aria-labelledby="s-app">
        <header className="panel__head">
          <h2 id="s-app">
            <Icon name="download" size={17} /> App
          </h2>
          <span className="badge badge--muted">v{props.appVersion}</span>
        </header>

        <div className="setting">
          <div className="setting__text">
            <p className="setting__label">Install SyncBeat</p>
            <p className="setting__hint">
              Adds a standalone app icon with offline shell. On Android it opens without a browser chrome.
            </p>
          </div>
          {props.installPrompt ? (
            <GlassButton variant="accent" onClick={props.installPrompt}>
              Install
            </GlassButton>
          ) : (
            <span className="setting__badge">Already installed or unsupported</span>
          )}
        </div>

        {props.storageEstimate && (
          <div className="setting">
            <div className="setting__text">
              <p className="setting__label">Local storage</p>
              <p className="setting__hint">
                {mb(props.storageEstimate.usage)} used of {mb(props.storageEstimate.quota)} available
              </p>
            </div>
            <span className="setting__badge">
              {((props.storageEstimate.usage / Math.max(1, props.storageEstimate.quota)) * 100).toFixed(1)}%
            </span>
          </div>
        )}

        <div className="setting">
          <div className="setting__text">
            <p className="setting__label">Server</p>
            <p className="setting__hint">
              API and WebSocket share this origin. The YouTube key stays on the server and is never sent here.
            </p>
          </div>
          <code className="setting__code">{props.settings.serverUrl || window.location.origin}</code>
        </div>
      </section>

      {/* About ------------------------------------------------------------ */}
      <section className="panel" aria-labelledby="s-about">
        <header className="panel__head">
          <h2 id="s-about">
            <Icon name="info" size={17} /> About
          </h2>
        </header>
        <p className="panel__lede">
          SyncBeat plays music through the official YouTube IFrame Player. YouTube's terms require using their player
          and keeping its branding and ads — so there is no background audio, no downloading, and no ad removal. Rooms
          only synchronise playback the provider permits.
        </p>
        <ul className="aboutlinks">
          <li>
            <a href="https://developers.google.com/youtube/terms/api-services-terms-of-service" target="_blank" rel="noreferrer noopener">
              YouTube API Services Terms <Icon name="external" size={13} />
            </a>
          </li>
          <li>
            <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer noopener">
              YouTube Terms of Service <Icon name="external" size={13} />
            </a>
          </li>
        </ul>
      </section>
    </div>
  );
}
