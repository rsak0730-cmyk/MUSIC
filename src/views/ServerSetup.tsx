/**
 * First-run backend configuration — Android only.
 *
 * The web build is served from the same origin as its API, so it never needs
 * this. The APK has to be told where the backend lives, because shipping a
 * hardcoded host would make every install depend on that host existing.
 *
 * The screen is deliberately explicit about what it is doing: a music app that
 * silently points at the wrong server, or hangs on a spinner, is worse than one
 * that asks a clear question and then proves the answer works. The "Test
 * connection" button performs the same readiness probe a real client would use,
 * and reports the server's own answer rather than a guess.
 */

import { useState } from 'react';
import { GlassButton, Field } from '@/components/primitives';
import { GlassSurface } from '@/glass/GlassSurface';
import { Icon } from '@/components/Icon';
import { apiBase, setServerBase } from '@/lib/server';

export interface ServerSetupProps {
  /** Called once a reachable server is configured. */
  onReady: () => void;
  /** Lets the user continue offline; the app will show its own offline state. */
  onSkip: () => void;
}

type Probe =
  | { state: 'idle' }
  | { state: 'testing' }
  | { state: 'ok'; detail: string }
  | { state: 'error'; detail: string };

export function ServerSetup({ onReady, onSkip }: ServerSetupProps): React.JSX.Element {
  const [url, setUrl] = useState(apiBase());
  const [probe, setProbe] = useState<Probe>({ state: 'idle' });

  const test = async (): Promise<boolean> => {
    const candidate = url.trim().replace(/\/+$/, '');
    if (!candidate) {
      setProbe({ state: 'error', detail: 'Enter the address of your SyncBeat server.' });
      return false;
    }
    setProbe({ state: 'testing' });

    // Verify against /api/health rather than trusting the string. This is the
    // same endpoint the app's connectivity banner uses.
    const previous = apiBase();
    setServerBase(candidate);
    try {
      const res = await fetch(`${candidate}/api/health`, {
        headers: { accept: 'application/json' },
        credentials: 'include',
      });
      if (!res.ok) {
        setServerBase(previous);
        setProbe({ state: 'error', detail: `Server answered ${res.status}. Check the address and that the server is running.` });
        return false;
      }
      const body = (await res.json()) as { ok?: boolean; db?: string; searchConfigured?: boolean };
      if (!body.ok) {
        setServerBase(previous);
        setProbe({ state: 'error', detail: 'The server is up but not ready (no database).' });
        return false;
      }
      setProbe({
        state: 'ok',
        detail: `Connected · database ${body.db ?? 'unknown'} · search ${body.searchConfigured ? 'configured' : 'needs a YouTube key'}`,
      });
      return true;
    } catch {
      setServerBase(previous);
      setProbe({
        state: 'error',
        detail: 'Could not reach that address. If it is plain http:// on a local network, Android blocks cleartext traffic — use https:// or a tunnel.',
      });
      return false;
    }
  };

  return (
    <div className="serversetup">
      <div className="serversetup__inner">
        <span className="serversetup__mark" aria-hidden="true">
          <span className="brand__pulse" />
        </span>

        <h1 className="serversetup__title">Connect SyncBeat</h1>
        <p className="serversetup__lede">
          This app talks to your SyncBeat server. Enter its address once — your
          library, playlists and listening rooms come from there, so the phone
          and the website always show the same account.
        </p>

        <GlassSurface material="search" layer={20}>
          <div className="serversetup__card">
            <Field
              label="Server address"
              placeholder="https://syncbeat.example.com"
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                setProbe({ state: 'idle' });
              }}
              autoComplete="url"
              inputMode="url"
              spellCheck={false}
              hint="Include https:// when the server uses TLS."
            />

            <div className="serversetup__actions">
              <GlassButton
                variant="accent"
                loading={probe.state === 'testing'}
                onClick={() => {
                  void (async () => {
                    const ok = await test();
                    if (!ok) return;
                    if (!url.trim()) return;
                    setServerBase(url);
                    onReady();
                  })();
                }}
              >
                Connect
              </GlassButton>
              <GlassButton
                variant="glass"
                onClick={() => {
                  setServerBase(url);
                  onReady();
                }}
                disabled={!url.trim()}
              >
                Save without testing
              </GlassButton>
            </div>
          </div>
        </GlassSurface>

        {probe.state === 'ok' && (
          <p className="serversetup__status" data-tone="ok">
            <Icon name="check" size={16} /> {probe.detail}
          </p>
        )}
        {probe.state === 'error' && (
          <p className="serversetup__status" data-tone="error" role="alert">
            <Icon name="info" size={16} /> {probe.detail}
          </p>
        )}

        <button type="button" className="serversetup__skip" onClick={onSkip}>
          Continue offline
        </button>
      </div>
    </div>
  );
}
