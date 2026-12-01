import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from './Icon';
import { Field, GlassButton } from './primitives';
import { GlassSurface } from '@/glass/GlassSurface';
import type { SearchResult, SearchError } from '@/lib/youtube';
import type { Settings } from '@/lib/settings';

/* ------------------------------------------------------------------ shell */

interface SheetProps {
  title: string;
  lede?: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Glass sheet with real dialog semantics: focus is trapped, Escape closes,
 * background scrolling is locked, and focus returns to the opener on close.
 */
export function Sheet({ title, lede, onClose, children }: SheetProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const first = ref.current?.querySelector<HTMLElement>('input, button, [tabindex]:not([tabindex="-1"])');
    first?.focus();

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !ref.current) return;
      const focusables = [...ref.current.querySelectorAll<HTMLElement>('input, button, textarea, [tabindex]:not([tabindex="-1"])')].filter(
        (el) => !el.hasAttribute('disabled'),
      );
      if (focusables.length === 0) return;
      const firstEl = focusables[0]!;
      const lastEl = focusables[focusables.length - 1]!;
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = previousOverflow;
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <GlassSurface material="dialog" layer={60}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="sheet__head">
          <div>
            <h2 className="sheet__title">{title}</h2>
            {lede ? <p className="sheet__lede">{lede}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" size={18} />
          </button>
        </div>
        {children}
      </div>
      </GlassSurface>
    </div>
  );
}

/* --------------------------------------------------------------- join code */

export function JoinSheet({ onClose, onJoin }: { onClose: () => void; onJoin: (code: string) => void }): React.JSX.Element {
  const [chars, setChars] = useState<string[]>(['', '', '', '', '', '']);
  const refs = useRef<Array<HTMLInputElement | null>>([]);

  const code = chars.join('');

  const setAt = (index: number, value: string): void => {
    const clean = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    setChars((prev) => {
      const next = [...prev];
      next[index] = clean.slice(-1);
      return next;
    });
    if (clean) refs.current[Math.min(5, index + 1)]?.focus();
  };

  const submit = (event?: FormEvent): void => {
    event?.preventDefault();
    if (code.length >= 4) onJoin(code);
  };

  return (
    <Sheet title="Join a room" lede="Enter the six-character code the host shared." onClose={onClose}>
      <form onSubmit={submit} style={{ display: 'grid', gap: 'var(--s-5)' }}>
        <div className="code-entry">
          {chars.map((char, i) => (
            <input
              key={i}
              ref={(el) => {
                refs.current[i] = el;
              }}
              className="code-box"
              value={char}
              maxLength={1}
              inputMode="text"
              autoComplete="one-time-code"
              aria-label={`Character ${i + 1}`}
              onChange={(e) => setAt(i, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Backspace' && !chars[i] && i > 0) refs.current[i - 1]?.focus();
                if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus();
                if (e.key === 'ArrowRight' && i < 5) refs.current[i + 1]?.focus();
                if (e.key === 'Enter') submit();
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
                if (!pasted) return;
                e.preventDefault();
                const next = ['', '', '', '', '', ''].map((_, idx) => pasted[idx] ?? '');
                setChars(next);
                refs.current[Math.min(5, pasted.length)]?.focus();
              }}
            />
          ))}
        </div>
        <GlassButton type="submit" variant="accent" size="lg" disabled={code.length < 4}>
          Join
        </GlassButton>
      </form>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ search */

interface SearchSheetProps {
  onClose: () => void;
  onPick: (result: SearchResult) => void;
  onDirectLink: (url: string) => boolean;
  search: (query: string) => Promise<{ results: SearchResult[] } | { error: SearchError }>;
  hasKey: boolean;
  onOpenSettings: () => void;
}

export function SearchSheet({ onClose, onPick, onDirectLink, search, hasKey, onOpenSettings }: SearchSheetProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'done'>('idle');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [error, setError] = useState<SearchError | null>(null);
  const [active, setActive] = useState(0);
  const abort = useRef<AbortController | null>(null);

  const run = async (q: string): Promise<void> => {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setState('loading');
    setError(null);
    try {
      const outcome = await search(q);
      if ('error' in outcome) {
        setError(outcome.error);
        setResults([]);
      } else {
        setResults(outcome.results);
      }
    } catch {
      /* aborted */
    } finally {
      setState('done');
    }
  };

  const looksLikeUrl = /youtu\.?be|youtube\.com/.test(query) || /^[A-Za-z0-9_-]{11}$/.test(query);

  return (
    <Sheet title="Add a track" lede="Search YouTube, or paste any YouTube link." onClose={onClose}>
      <form
        className="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (looksLikeUrl && onDirectLink(query)) return;
          if (query.trim()) void run(query.trim());
        }}
      >
        <div className="field__control">
          <Icon name="search" size={18} />
          <input
            className="field__input"
            placeholder="Song, artist, or https://youtu.be/…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search or paste a link"
          />
          <GlassButton type="submit" size="sm" variant="accent" disabled={!query.trim()}>
            {looksLikeUrl ? 'Add link' : 'Search'}
          </GlassButton>
        </div>

        {!hasKey && !looksLikeUrl ? (
          <p className="field__hint">
            Search needs a YouTube Data API key.{' '}
            <button type="button" className="linklike" onClick={onOpenSettings}>
              Add one in Settings
            </button>{' '}
            — pasting a link always works.
          </p>
        ) : null}

        {state === 'loading' ? (
          <div className="search__results" aria-busy="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="result">
                <div className="skeleton" style={{ width: 56, height: 40 }} />
                <div style={{ display: 'grid', gap: 6 }}>
                  <div className="skeleton" style={{ height: 12, width: '80%' }} />
                  <div className="skeleton" style={{ height: 10, width: '40%' }} />
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {error ? (
          <div className="empty">
            <span className="empty__icon">
              <Icon name="signal" size={20} />
            </span>
            <p>{error.message}</p>
            {error.kind === 'no-key' ? (
              <GlassButton size="sm" onClick={onOpenSettings}>
                Open settings
              </GlassButton>
            ) : null}
          </div>
        ) : null}

        {state === 'done' && results.length === 0 && !error ? (
          <div className="empty">
            <span className="empty__icon">
              <Icon name="search" size={20} />
            </span>
            <p>No embeddable results. Try a different search or paste a link.</p>
          </div>
        ) : null}

        {results.length > 0 ? (
          <div
            className="search__results"
            role="listbox"
            aria-label="Search results"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(results.length - 1, a + 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              }
              if (e.key === 'Enter') {
                const pick = results[active];
                if (pick) onPick(pick);
              }
            }}
          >
            {results.map((r, i) => (
              <button
                key={r.videoId}
                type="button"
                role="option"
                aria-selected={i === active}
                className="result"
                data-active={i === active || undefined}
                onMouseEnter={() => setActive(i)}
                onClick={() => onPick(r)}
              >
                <img className="result__thumb" src={r.thumbnail} alt="" loading="lazy" />
                <span style={{ minWidth: 0 }}>
                  <span className="result__title">{r.title}</span>
                  <span className="result__sub">
                    {r.artist}
                    {r.durationMs > 0 ? ` · ${Math.round(r.durationMs / 1000 / 60)} min` : ''}
                  </span>
                </span>
                <Icon name="plus" size={18} />
              </button>
            ))}
          </div>
        ) : null}
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------------- settings */

interface SettingsSheetProps {
  settings: Settings;
  onClose: () => void;
  onSave: (next: Settings) => void;
  connection: string;
  rtt: number;
}

export function SettingsSheet({ settings, onClose, onSave, connection, rtt }: SettingsSheetProps): React.JSX.Element {
  const [draft, setDraft] = useState<Settings>(settings);

  return (
    <Sheet title="Settings" lede="Preferences are stored on this device only." onClose={onClose}>
      <div style={{ display: 'grid', gap: 'var(--s-4)' }}>
        <fieldset className="segmented" aria-label="Palette">
          <legend className="field__label">Palette</legend>
          {(['aurora', 'studio', 'adaptive'] as const).map((p) => (
            <label key={p} className="segmented__opt">
              <input
                type="radio"
                name="palette"
                checked={draft.palette === p}
                onChange={() => setDraft({ ...draft, palette: p })}
              />
              <span>{p}</span>
            </label>
          ))}
        </fieldset>

        <fieldset className="segmented" aria-label="Glass quality">
          <legend className="field__label">Glass quality</legend>
          {(['full', 'lite', 'off'] as const).map((g) => (
            <label key={g} className="segmented__opt">
              <input type="radio" name="glass" checked={draft.glass === g} onChange={() => setDraft({ ...draft, glass: g })} />
              <span>{g}</span>
            </label>
          ))}
        </fieldset>

        <label className="switch">
          <input
            type="checkbox"
            checked={draft.motion === 'full'}
            onChange={(e) => setDraft({ ...draft, motion: e.target.checked ? 'full' : 'reduced' })}
          />
          <span>Full motion &amp; reflections</span>
        </label>

        <label className="switch">
          <input type="checkbox" checked={draft.haptics} onChange={(e) => setDraft({ ...draft, haptics: e.target.checked })} />
          <span>Haptics on supported devices</span>
        </label>

        <Field
          label="YouTube Data API key"
          placeholder="AIza…"
          type="password"
          value={draft.youtubeKey ?? ''}
          hint="Enables search. Stored locally; links always work without it."
          onChange={(e) => setDraft({ ...draft, youtubeKey: e.target.value.trim() || null })}
        />

        <Field
          label="Sync server"
          placeholder="wss://your-server/ws"
          value={draft.serverUrl ?? ''}
          hint={`Connection: ${connection}${rtt ? ` · ${rtt} ms` : ''}`}
          onChange={(e) => setDraft({ ...draft, serverUrl: e.target.value.trim() || null })}
        />

        <div className="sheet__foot">
          <GlassButton variant="ghost" type="button" onClick={() => onSave({ ...draft, youtubeKey: null, serverUrl: null })}>
            Reset keys
          </GlassButton>
          <GlassButton
            variant="accent"
            type="button"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            Save changes
          </GlassButton>
        </div>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ invite */

export function InviteSheet({ code, onClose }: { code: string; onClose: () => void }): React.JSX.Element {
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const link = `${window.location.origin}${window.location.pathname}?room=${code}`;

  const copy = async (value: string, kind: 'code' | 'link'): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied(null);
    }
  };

  return (
    <Sheet title="Invite listeners" lede="Anyone with the code can join from any device." onClose={onClose}>
      <div style={{ display: 'grid', gap: 'var(--s-4)' }}>
        <div className="invite-code" aria-label="Room code">
          {code.split('').map((c, i) => (
            <span key={i}>{c}</span>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 'var(--s-2)', flexWrap: 'wrap' }}>
          <GlassButton variant="accent" icon={copied === 'code' ? 'check' : 'copy'} onClick={() => copy(code, 'code')}>
            {copied === 'code' ? 'Copied' : 'Copy code'}
          </GlassButton>
          <GlassButton icon={copied === 'link' ? 'check' : 'link'} onClick={() => copy(link, 'link')}>
            {copied === 'link' ? 'Copied' : 'Copy invite link'}
          </GlassButton>
        </div>
        <p className="field__hint mono" style={{ wordBreak: 'break-all' }}>
          {link}
        </p>
      </div>
    </Sheet>
  );
}
