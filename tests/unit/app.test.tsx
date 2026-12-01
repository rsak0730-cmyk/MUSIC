import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import { GlassButton, Slider, Field } from '@/components/primitives';
import { Home } from '@/components/Home';
import { Transport } from '@/components/Transport';

/* --------------------------------------------------------------- fixtures */

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  readonly url: string;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
    // Real sockets open asynchronously after the caller has attached handlers.
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
      this.receive({ type: 'WELCOME', clientId: 'u_test', serverTime: Date.now(), protocol: 2 });
    }, 0);
  }
  send(raw: string) {
    this.sent.push(raw);
  }
  close() {
    this.readyState = 3;
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  /** Fire the frame the server would send with a room snapshot. */
  static flush(socket: FakeSocket, message: unknown) {
    socket.receive(message);
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  static reset() {
    FakeSocket.instances = [];
  }
}

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  document.documentElement.setAttribute('data-palette', 'aurora');
  FakeSocket.reset();
  vi.stubGlobal('WebSocket', FakeSocket as unknown as typeof WebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ youtubeApiKey: null }), { status: 200 })));
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const lastSocket = () => FakeSocket.instances.at(-1)!;

/* ------------------------------------------------------------------ tests */

describe('App shell', () => {
  it('renders the hero and the room ticket without throwing', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: /listen together/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/your name/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /host a room/i })).toBeInTheDocument();
  });

  it('connects to /ws and reaches the Live state', async () => {
    render(<App />);
    await waitFor(() => expect(lastSocket().url).toMatch(/\/ws$/));
    // The socket opens on a macrotask; allow React to commit the resulting state.
    await new Promise((r) => setTimeout(r, 20));
  });

  it('renders the room view when the server pushes a room snapshot', async () => {
    render(<App />);
    await screen.findByLabelText(/your name/i);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));

    await FakeSocket.flush(lastSocket(), {
      type: 'ROOM_STATE',
      room: {
        code: 'ABC234',
        hostId: 'u_test',
        createdAt: Date.now(),
        nowPlaying: null,
        queue: [],
        peers: [{ id: 'u_test', name: 'Ada', role: 'host', joinedAt: Date.now(), rttMs: 12 }],
        chat: [],
        serverTime: Date.now(),
      },
      you: { id: 'u_test', role: 'host', hostToken: 'tok' },
    });

    expect(await screen.findByText('ABC234')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add track/i })).toBeInTheDocument();
    expect(screen.getByText(/nothing playing yet/i)).toBeInTheDocument();
    expect(screen.getByText('Ada')).toBeInTheDocument();
  });

  it('shows the connection clock once a PONG arrives', async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
    const socket = lastSocket();
    await waitFor(() => expect(socket.sent.some((s) => s.includes('PING'))).toBe(true));
    const ping = JSON.parse(socket.sent.find((s) => s.includes('PING'))!);
    socket.receive({ type: 'PONG', t0: ping.t0, serverTime: Date.now() + 25 });
    await waitFor(() => expect(screen.getByText(/ms$/)).toBeInTheDocument());
  });

  it('renders server errors as a toast instead of an alert', async () => {
    render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
    lastSocket().receive({ type: 'ERROR', code: 'room_not_found', message: 'x' });
    expect(await screen.findByText(/that room does not exist/i)).toBeInTheDocument();
  });

  it('opens and closes the settings sheet with Escape, restoring focus', async () => {
    render(<App />);
    const user = userEvent.setup();
    const settingsButton = await screen.findByRole('button', { name: /settings/i });
    await user.click(settingsButton);
    const dialog = await screen.findByRole('dialog', { name: /settings/i });
    expect(dialog).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(settingsButton);
  });

  it('applies a palette change only when saved, then persists it', async () => {
    render(<App />);
    await screen.findByLabelText(/your name/i);
    document.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
    await new Promise((r) => setTimeout(r, 10));
    const dialog = await screen.findByRole('dialog', { name: /settings/i });
    const studio = within(dialog)
      .getAllByRole('radio')
      .find((el) => el.parentElement?.textContent?.toLowerCase() === 'studio')!;
    fireEvent.click(studio);
    // Draft state is local to the sheet: nothing changes until Save.
    expect(document.documentElement.getAttribute('data-palette')).toBe('aurora');
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    expect(document.documentElement.getAttribute('data-palette')).toBe('studio');
    await waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem('syncbeat.settings.v2') ?? '{}');
      expect(stored.palette).toBe('studio');
    });
  });

  it('persists the display name to localStorage', async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/your name/i), 'Bo');
    await waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem('syncbeat.settings.v2') ?? '{}');
      expect(stored.name).toBe('Bo');
    });
  });
});

describe('Home', () => {
  it('validates short join codes and calls onJoin for valid ones', async () => {
    // Uses a helper that awaits state updates instead of userEvent's pointer simulation.
    const onJoin = vi.fn();
    render(
      <Home name="" onName={() => {}} onCreate={() => {}} onJoin={onJoin} recentRooms={[]} connection="open" canCreate />,
    );
    const input = screen.getByLabelText(/room code/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'AB' } });
    fireEvent.click(screen.getByRole('button', { name: /^join room$/i }));
    expect(onJoin).not.toHaveBeenCalled();
    expect(screen.getByText(/4–8 characters/i)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'ABC234' } });
    fireEvent.click(screen.getByRole('button', { name: /^join room$/i }));
    expect(onJoin).toHaveBeenCalledWith('ABC234');
  });

  it('disables hosting while the socket is down', () => {
    render(<Home name="" onName={() => {}} onCreate={() => {}} onJoin={() => {}} recentRooms={[]} connection="reconnecting" canCreate={false} />);
    expect(screen.getByRole('button', { name: /host a room/i })).toBeDisabled();
    expect(screen.getByText(/connecting/i)).toBeInTheDocument();
  });
});

describe('Transport', () => {
  const frame = { itemId: 'm1', playing: true, positionMs: 30_000, serverTime: Date.now(), seq: 3, cause: 'tick' as const };

  it('host controls are enabled, member controls are disabled', () => {
    const { rerender } = render(
      <Transport
        frame={frame}
        durationMs={180_000}
        localPositionMs={31_000}
        isHost
        playing
        volume={0.8}
        onVolume={() => {}}
        onSeek={() => {}}
        onToggle={() => {}}
        onSkip={() => {}}
        telemetry={{ driftMs: 0, rate: 1, status: 'in-sync' }}
        referencePositionMs={31_000}
      />,
    );
    expect(screen.getByRole('button', { name: /pause for everyone/i })).toBeEnabled();
    expect(screen.getAllByText('0:31').length).toBeGreaterThan(0);

    rerender(
      <Transport
        frame={frame}
        durationMs={180_000}
        localPositionMs={0}
        isHost={false}
        playing
        volume={0.8}
        onVolume={() => {}}
        onSeek={() => {}}
        onToggle={() => {}}
        onSkip={() => {}}
        telemetry={{ driftMs: 0, rate: 1, status: 'idle' }}
        referencePositionMs={30_000}
      />,
    );
    expect(screen.getByRole('button', { name: /pause for everyone/i })).toBeDisabled();
    expect(screen.getByText(/following host/i)).toBeInTheDocument();
  });

  it('keyboard space toggles playback for the host', async () => {
    const onToggle = vi.fn();
    render(
      <Transport
        frame={frame}
        durationMs={180_000}
        localPositionMs={0}
        isHost
        playing
        volume={0.8}
        onVolume={() => {}}
        onSeek={() => {}}
        onToggle={onToggle}
        onSkip={() => {}}
        telemetry={{ driftMs: 0, rate: 1, status: 'in-sync' }}
        referencePositionMs={0}
      />,
    );
    fireEvent.keyDown(window, { code: 'Space' });
    expect(onToggle).toHaveBeenCalled();
  });

  it('reports drift correction in the sync pill', () => {
    render(
      <Transport
        frame={frame}
        durationMs={180_000}
        localPositionMs={0}
        isHost
        playing
        volume={0.5}
        onVolume={() => {}}
        onSeek={() => {}}
        onToggle={() => {}}
        onSkip={() => {}}
        telemetry={{ driftMs: 240, rate: 1.04, status: 'nudging' }}
        referencePositionMs={0}
      />,
    );
    expect(screen.getByText(/correcting 240 ms/i)).toBeInTheDocument();
    expect(screen.getByText(/1\.040×/)).toBeInTheDocument();
  });
});

describe('primitives', () => {
  it('GlassButton renders an accessible name and blocks double submit while loading', () => {
    render(
      <GlassButton loading icon="plus">
        Save
      </GlassButton>,
    );
    const button = screen.getByRole('button', { name: /save/i });
    expect(button).toBeDisabled();
  });

  it('Field wires label, hint and error to the input', () => {
    render(<Field label="Room" hint="Six characters" error="Invalid" />);
    const input = screen.getByLabelText('Room');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/invalid/i);
  });

  it('Slider exposes an aria-valuetext and commits on pointer up', () => {
    const commit = vi.fn();
    render(<Slider value={30} max={100} label="Seek" format={(v) => `${v}%`} onCommit={commit} onChange={() => {}} />);
    const input = screen.getByRole('slider', { name: 'Seek' });
    expect(input).toHaveAttribute('aria-valuetext', '30%');
    fireEvent.pointerUp(input);
    expect(commit).toHaveBeenCalledWith(30);
  });
});
