/**
 * Sign in / create account / upgrade-guest sheet.
 *
 * A guest can upgrade in place, keeping their likes and playlists — which is
 * the whole reason guest sessions exist. Errors are the server's, verbatim:
 * no client-side guessing about what went wrong.
 */

import { useState } from 'react';
import { Icon } from './Icon';
import { Field, GlassButton } from './primitives';
import { api, describeFailure, type UserDto } from '@/lib/api';

export interface AuthSheetProps {
  open: boolean;
  mode: 'signin' | 'register' | 'upgrade';
  currentUser: UserDto | null;
  onClose: () => void;
  onAuthed: (user: UserDto) => void;
  onModeChange: (mode: 'signin' | 'register' | 'upgrade') => void;
}

export function AuthSheet(props: AuthSheetProps): React.JSX.Element | null {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState(props.currentUser?.displayName ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!props.open) return null;

  const isRegister = props.mode === 'register';
  const submit = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    const res = isRegister
      ? await api.register({ email: email.trim(), password, displayName: displayName.trim() || 'Listener' })
      : await api.login({ email: email.trim(), password });
    setBusy(false);
    if (!res.ok) {
      setError(
        res.failure.kind === 'http' && res.failure.error === 'email_taken'
          ? 'That email already has an account. Try signing in.'
          : res.failure.kind === 'http' && res.failure.error === 'invalid_credentials'
            ? 'Email or password is incorrect.'
            : describeFailure(res.failure),
      );
      return;
    }
    props.onAuthed(res.data.user);
  };

  const upgrade = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    const res = await fetch('/api/auth/upgrade', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ email: email.trim(), password }),
    });
    setBusy(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(
        body.error === 'email_taken'
          ? 'That email already has an account.'
          : body.error === 'weak_password'
            ? 'Use at least 8 characters.'
            : 'Could not upgrade this guest account.',
      );
      return;
    }
    const me = await api.me();
    if (me.ok && me.data.user) props.onAuthed(me.data.user);
    else props.onClose();
  };

  return (
    <div className="sheet-scrim" role="presentation" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <section className="sheet glass" data-tier="panel" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        <header className="sheet__head">
          <h2 id="auth-title">
            {props.mode === 'upgrade' ? 'Keep your library' : isRegister ? 'Create your account' : 'Welcome back'}
          </h2>
          <button type="button" className="iconbtn" onClick={props.onClose} aria-label="Close">
            <Icon name="x" size={18} />
          </button>
        </header>

        <p className="sheet__lede">
          {props.mode === 'upgrade'
            ? 'Your guest likes, playlists and history move with you — nothing is lost.'
            : 'Your library is stored in PostgreSQL on this server, so it follows you across devices.'}
        </p>

        <form
          className="authform"
          onSubmit={(event) => {
            event.preventDefault();
            void (props.mode === 'upgrade' ? upgrade() : submit());
          }}
        >
          {(isRegister || props.mode === 'upgrade') && (
            <Field
              label="Display name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={32}
              autoComplete="nickname"
            />
          )}
          <Field
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            inputMode="email"
            required
          />
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            hint={isRegister || props.mode === 'upgrade' ? 'At least 8 characters.' : undefined}
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            required
          />

          {error && (
            <p className="authform__error" role="alert">
              <Icon name="info" size={15} /> {error}
            </p>
          )}

          <GlassButton type="submit" variant="accent" size="lg" loading={busy} disabled={!email.trim() || password.length < (isRegister ? 8 : 1)}>
            {props.mode === 'upgrade' ? 'Create account' : isRegister ? 'Create account' : 'Sign in'}
          </GlassButton>
        </form>

        {props.mode !== 'upgrade' && (
          <p className="sheet__switch">
            {isRegister ? 'Already have an account?' : 'New to SyncBeat?'}{' '}
            <button
              type="button"
              className="linkbtn"
              onClick={() => {
                setError(null);
                props.onModeChange(isRegister ? 'signin' : 'register');
              }}
            >
              {isRegister ? 'Sign in' : 'Create one'}
            </button>
          </p>
        )}
      </section>
    </div>
  );
}
