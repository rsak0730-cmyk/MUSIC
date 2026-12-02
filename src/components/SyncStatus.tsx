import type { RoomPhase } from '@shared/protocol';
import type { SyncStatus as DriftStatus } from '@shared/sync';
import { Icon } from './Icon';

/**
 * The room's synchronisation indicator.
 *
 * One small pill, deliberately not a dashboard: it answers "is this working
 * right now" and nothing else. The detailed metrics exist in the sync engine and
 * in the debug panel; putting them here would make the player unreadable.
 *
 * States are distinct because the fixes are distinct. "Preparing" means a device
 * is loading, "Waiting" means the barrier is held up by other people, "Stalled"
 * is buffering, "Reconnecting" is the socket. Collapsing them into a spinner
 * would hide exactly the information the user needs to tell which is happening.
 */
export interface SyncStatusProps {
  /** Mirrors the socket's own states, including offline, which is not the same
   *  as reconnecting: the device has no network at all. */
  connection: 'connecting' | 'open' | 'reconnecting' | 'closed' | 'offline';
  phase: RoomPhase;
  ready: { ready: number; expect: number } | null;
  drift: DriftStatus;
  /** Measured drift in ms, shown only when it is worth acting on. */
  driftMs: number;
  calibrated: boolean;
}

type Tone = 'ok' | 'busy' | 'warn' | 'idle';

interface View {
  label: string;
  tone: Tone;
  icon: 'check' | 'clock' | 'people' | 'signal' | 'pause' | 'play' | 'sparkle';
}

function describe(props: SyncStatusProps): View {
  const { connection, phase, ready, drift, calibrated } = props;

  if (connection === 'offline') return { label: 'Offline', tone: 'warn', icon: 'signal' };
  if (connection === 'reconnecting') return { label: 'Reconnecting', tone: 'warn', icon: 'signal' };
  if (connection === 'connecting' || connection === 'closed') {
    return { label: 'Connecting', tone: 'busy', icon: 'signal' };
  }
  // Without a clock estimate the device cannot schedule starts accurately. It
  // says so rather than claiming to be in sync.
  if (!calibrated) return { label: 'Measuring clock', tone: 'busy', icon: 'clock' };

  if (phase === 'preparing') {
    if (ready && ready.expect > 0) {
      return {
        label: ready.ready < ready.expect ? `Waiting ${ready.ready}/${ready.expect}` : 'Starting',
        tone: 'busy',
        icon: 'people',
      };
    }
    return { label: 'Preparing', tone: 'busy', icon: 'clock' };
  }

  if (phase === 'stalled') return { label: 'Buffering', tone: 'warn', icon: 'clock' };
  if (phase === 'paused') return { label: 'Paused', tone: 'idle', icon: 'pause' };
  if (phase === 'scheduled') return { label: 'Starting', tone: 'busy', icon: 'clock' };
  if (phase === 'idle') return { label: 'Ready', tone: 'idle', icon: 'play' };

  switch (drift) {
    case 'failed':
      // The local player cannot play at all. This is not a drift problem and
      // offering a millisecond figure would describe a timeline nothing is on.
      return { label: 'Cannot play here', tone: 'warn', icon: 'signal' };
    case 'resynchronising':
      return { label: 'Resynchronising', tone: 'warn', icon: 'sparkle' };
    case 'slight-drift':
      return { label: 'Slight drift', tone: 'warn', icon: 'signal' };
    default:
      return { label: 'Synchronised', tone: 'ok', icon: 'check' };
  }
}

export function SyncStatus(props: SyncStatusProps): React.JSX.Element {
  const view = describe(props);
  const showDrift = view.tone !== 'ok' && Math.abs(props.driftMs) >= 150;

  return (
    <span
      className="sync-status"
      data-tone={view.tone}
      role="status"
      aria-live="polite"
      title={
        showDrift
          ? `${view.label} — ${Math.round(Math.abs(props.driftMs))} ms ${props.driftMs > 0 ? 'behind' : 'ahead'}`
          : view.label
      }
    >
      <Icon name={view.icon} size={13} />
      <span>{view.label}</span>
      {showDrift ? <span className="sync-status__ms">{Math.round(Math.abs(props.driftMs))} ms</span> : null}
    </span>
  );
}
