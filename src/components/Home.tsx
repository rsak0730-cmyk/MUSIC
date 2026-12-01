import { useState, type FormEvent } from 'react';
import { GlassButton, Field, Chip } from './primitives';
import { Icon } from './Icon';
import type { Settings } from '@/lib/settings';

export interface HomeProps {
  name: string;
  onName: (name: string) => void;
  onCreate: () => void;
  onJoin: (code: string) => void;
  recentRooms: Settings['recentRooms'];
  connection: string;
  canCreate: boolean;
}

const FEATURES = [
  { icon: 'signal' as const, label: 'Drift-corrected sync' },
  { icon: 'queue' as const, label: 'Shared queue' },
  { icon: 'people' as const, label: 'Host migration' },
];

export function Home({ name, onName, onCreate, onJoin, recentRooms, connection, canCreate }: HomeProps): React.JSX.Element {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submitJoin = (event?: FormEvent): void => {
    event?.preventDefault();
    const clean = code.toUpperCase().replace(/[\s-]/g, '');
    if (clean.length < 4) {
      setError('Room codes are 4–8 characters');
      return;
    }
    setError(null);
    onJoin(clean);
  };

  return (
    <div className="home">
      <section className="hero" aria-labelledby="hero-title">
        <h1 id="hero-title" className="hero__title">
          Listen together,<br />
          perfectly in time.
        </h1>
        <p className="hero__lede">
          One room, many devices, one shared playhead. SyncBeat keeps every listener within a whisper of
          the same beat — no matter whose phone is louder.
        </p>
        <div className="hero__meta">
          {FEATURES.map((f) => (
            <Chip key={f.label} icon={f.icon}>
              {f.label}
            </Chip>
          ))}
          <Chip tone={connection === 'open' ? 'ok' : 'warn'} icon="signal">
            {connection === 'open' ? 'Server online' : 'Connecting…'}
          </Chip>
        </div>
      </section>

      <form className="glass ticket" data-tier="panel" data-refract="true" onSubmit={(e) => e.preventDefault()}>
        <Field
          label="Your name"
          placeholder="e.g. Ada"
          value={name}
          maxLength={24}
          autoComplete="nickname"
          onChange={(e) => onName(e.target.value)}
          hint="Shown to everyone in the room."
        />

        <div className="ticket__row">
          <GlassButton type="button" variant="accent" size="lg" icon="sparkle" onClick={onCreate} disabled={!canCreate}>
            Host a room
          </GlassButton>
          <GlassButton
            type="button"
            variant="glass"
            size="lg"
            icon="link"
            onClick={() => document.getElementById('join-code')?.focus()}
          >
            Join a room
          </GlassButton>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="join-code">
            Room code
          </label>
          <div className="field__control">
            <input
              id="join-code"
              className="field__input mono"
              placeholder="ABC234"
              value={code}
              maxLength={8}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              aria-describedby="join-code-hint"
              onChange={(e) => {
                setCode(e.target.value.toUpperCase().slice(0, 8));
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitJoin();
              }}
              style={{ letterSpacing: '0.24em', textTransform: 'uppercase' }}
            />
            <span className="field__trailing">
              <Icon name="signal" size={16} />
            </span>
          </div>
          <p className="field__hint" id="join-code-hint">
            {error ?? 'Ask the host for the six-character code — or open their invite link.'}
          </p>
          {/* Deliberately not disabled: a disabled button cannot explain *why*
              the code is rejected, which previously made the error unreachable. */}
          <GlassButton type="button" size="md" onClick={() => submitJoin()}>
            Join room
          </GlassButton>
        </div>

        {recentRooms.length > 0 ? (
          <div className="recent">
            <span className="eyebrow">Recent</span>
            <div className="recent__list">
              {recentRooms.map((room) => (
                <button
                  key={room.code}
                  type="button"
                  className="recent__item"
                  onClick={() => {
                    setCode(room.code);
                    onJoin(room.code);
                  }}
                >
                  <Icon name="queue" size={13} />
                  {room.code}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </form>
    </div>
  );
}
