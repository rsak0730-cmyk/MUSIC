/**
 * The status pill, asserted on every state it can show.
 *
 * These matter because the whole point of the indicator is that the states are
 * distinguishable. A test that only checked "it renders" would pass while the
 * pill said "Synchronised" during a reconnect.
 */

import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SyncStatus } from '@/components/SyncStatus';

const base = {
  connection: 'open' as const,
  phase: 'playing' as const,
  ready: null,
  drift: 'synchronised' as const,
  driftMs: 0,
  calibrated: true,
};

describe('sync status indicator', () => {
  it('says Reconnecting when the socket is down, regardless of room phase', () => {
    render(<SyncStatus {...base} connection="reconnecting" phase="playing" />);
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting');
  });

  it('says Offline when there is no network, not Connecting', () => {
    // These need different user responses: waiting will not fix no network.
    render(<SyncStatus {...base} connection="offline" />);
    expect(screen.getByRole('status')).toHaveTextContent('Offline');
    expect(screen.getByRole('status')).not.toHaveTextContent('Connecting');
  });

  it('refuses to claim synchronisation before the clock is calibrated', () => {
    // Without an offset estimate the device cannot schedule a start accurately.
    // Saying "Synchronised" here would be a false claim.
    render(<SyncStatus {...base} calibrated={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('Measuring clock');
    expect(screen.getByRole('status')).not.toHaveTextContent('Synchronised');
  });

  it('shows the barrier as waiting with a count', () => {
    render(<SyncStatus {...base} phase="preparing" ready={{ ready: 1, expect: 3 }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting 1/3');
  });

  it('distinguishes buffering from drift', () => {
    render(<SyncStatus {...base} phase="stalled" />);
    expect(screen.getByRole('status')).toHaveTextContent('Buffering');
  });

  it('reports drift it considers audible, with a magnitude', () => {
    render(<SyncStatus {...base} drift="slight-drift" driftMs={320} />);
    const pill = screen.getByRole('status');
    expect(pill).toHaveTextContent('Slight drift');
    expect(pill).toHaveTextContent('320 ms');
  });

  it('hides the millisecond figure when in sync', () => {
    render(<SyncStatus {...base} drift="synchronised" driftMs={40} />);
    expect(screen.getByRole('status')).toHaveTextContent('Synchronised');
    expect(screen.getByRole('status')).not.toHaveTextContent('ms');
  });

  it('says it cannot play here when the local player failed', () => {
    // Not "slight drift": there is no timeline to be drifting from.
    render(<SyncStatus {...base} drift="failed" driftMs={900} />);
    expect(screen.getByRole('status')).toHaveTextContent('Cannot play here');
  });

  it('says Paused rather than claiming it is synchronised to nothing', () => {
    render(<SyncStatus {...base} phase="paused" />);
    expect(screen.getByRole('status')).toHaveTextContent('Paused');
  });
});
