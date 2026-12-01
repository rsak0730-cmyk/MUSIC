import { useCallback, useEffect, useRef, useState } from 'react';
import type { SyncFrame } from '@shared/protocol';
import { GlassSurface } from '@/glass/GlassSurface';
import { Icon } from './Icon';
import { Slider } from './primitives';
import type { SyncTelemetry } from '@/hooks/useAudioSync';

export interface TransportProps {
  frame: SyncFrame | null;
  durationMs: number;
  /** Live local position, supplied by the player when available. */
  localPositionMs: number;
  isHost: boolean;
  playing: boolean;
  volume: number;
  onVolume: (value: number) => void;
  onSeek: (positionMs: number) => void;
  onToggle: () => void;
  onSkip: (deltaMs: number) => void;
  telemetry: SyncTelemetry;
  /** Server-derived reference position, used when there is no local player. */
  referencePositionMs: number;
}

const fmt = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

export function Transport({
  frame,
  durationMs,
  localPositionMs,
  isHost,
  playing,
  volume,
  onVolume,
  onSeek,
  onToggle,
  onSkip,
  telemetry,
  referencePositionMs,
}: TransportProps): React.JSX.Element {
  const [scrubbing, setScrubbing] = useState<number | null>(null);
  const lastCommit = useRef(0);

  const position = scrubbing ?? (localPositionMs > 0 ? localPositionMs : referencePositionMs);
  const max = Math.max(durationMs, frame ? 1 : 1);

  const commitSeek = useCallback(
    (value: number) => {
      // Debounce duplicate commits from pointerup + keyup on the same gesture.
      if (Date.now() - lastCommit.current < 120) return;
      lastCommit.current = Date.now();
      setScrubbing(null);
      if (isHost) onSeek(value);
    },
    [isHost, onSeek],
  );

  // Keyboard shortcuts, scoped to the transport's own semantics.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && /input|textarea|select/i.test(target.tagName)) return;
      if (!isHost) return;
      if (event.code === 'Space') {
        event.preventDefault();
        onToggle();
      } else if (event.code === 'ArrowRight') {
        event.preventDefault();
        onSkip(10_000);
      } else if (event.code === 'ArrowLeft') {
        event.preventDefault();
        onSkip(-10_000);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isHost, onToggle, onSkip]);

  const driftLabel =
    telemetry.status === 'in-sync'
      ? 'In sync'
      : telemetry.status === 'nudging'
      ? `Correcting ${Math.round(Math.abs(telemetry.driftMs))} ms`
      : telemetry.status === 'resyncing'
      ? 'Resyncing'
      : 'Idle';

  return (
    <GlassSurface material="controls" layer={40}>
    <section className="glass transport" data-material="controls" aria-label="Playback controls">
      <div>
        <Slider
          value={position}
          max={max}
          label="Seek"
          variant="seek"
          format={(v) => `${fmt(v)} of ${fmt(max)}`}
          disabled={!frame || !isHost}
          onChange={(value) => setScrubbing(value)}
          onCommit={commitSeek}
        />
        <div className="transport__time">
          <span>{fmt(position)}</span>
          <span>{durationMs > 0 ? fmt(durationMs) : '—:—'}</span>
        </div>
      </div>

      <div className="transport__buttons">
        <button type="button" className="icon-btn" onClick={() => onSkip(-10_000)} disabled={!isHost || !frame} aria-label="Back 10 seconds">
          <Icon name="back10" size={22} />
        </button>
        <button
          type="button"
          className="play accent-glow"
          onClick={onToggle}
          disabled={!isHost || !frame}
          aria-label={playing ? 'Pause for everyone' : 'Play for everyone'}
        >
          <Icon name={playing ? 'pause' : 'play'} size={28} />
        </button>
        <button type="button" className="icon-btn" onClick={() => onSkip(10_000)} disabled={!isHost || !frame} aria-label="Forward 10 seconds">
          <Icon name="fwd10" size={22} />
        </button>
      </div>

      <div className="transport__sub">
        <div className="vol">
          <button
            type="button"
            className="icon-btn"
            style={{ width: 32, height: 32 }}
            aria-label={volume > 0 ? 'Mute' : 'Unmute'}
            onClick={() => onVolume(volume > 0 ? 0 : 0.8)}
          >
            <Icon name={volume > 0 ? 'volume' : 'mute'} size={18} />
          </button>
          <Slider value={Math.round(volume * 100)} max={100} label="Volume" variant="volume" onChange={(v) => onVolume(v / 100)} format={(v) => `${v}%`} />
        </div>

        <span className="sync-pill" data-status={telemetry.status} title="Playback drift correction status">
          <Icon name="signal" size={13} />
          {isHost ? (frame ? driftLabel : 'Nothing playing') : 'Following host'}
          {telemetry.status === 'nudging' ? ` · ${telemetry.rate.toFixed(3)}×` : ''}
        </span>
      </div>
    </section>
    </GlassSurface>
  );
}
