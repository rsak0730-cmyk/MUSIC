/**
 * The Android platform layer.
 *
 * One module owns every native concern, and every function is a no-op on the
 * web. Nothing in `src/views` or `src/components` imports a Capacitor plugin
 * directly, so the same bundle runs in a browser and inside the APK without a
 * branch in any component.
 *
 * What is wired here and why:
 *
 *  - Status bar / navigation bar: transparent over the app's own background,
 *    with icon contrast following the theme. Without this the APK looks like a
 *    framed web page.
 *  - Splash: hidden only after the shell has painted, so a cold start never
 *    flashes white.
 *  - Back button: the hardware back press must close the player or a sheet
 *    first, then navigate within the app, and only exit at the root. The router
 *    already pushes history entries, so the platform handler delegates to it.
 *  - Keyboard: resize behaviour + a class on <html> so the mini player and the
 *    bottom nav lift above the IME instead of being covered by it.
 *  - Network: a real connectivity signal, not `navigator.onLine` (which reports
 *    "online" on a captive portal).
 *  - Haptics: light feedback on transport controls, throttled.
 *  - Deep links: `syncbeat://room/ABC123` opens that room.
 */

import { Capacitor } from '@capacitor/core';

export const isNative = (): boolean => Capacitor.isNativePlatform();
export const platform = (): string => Capacitor.getPlatform();

/**
 * A deliberate, tiny event bus. Native callbacks arrive outside React's render
 * cycle, and threading them through context providers would mean re-rendering
 * the tree for events only one screen cares about.
 */
type Handler<T> = (payload: T) => void;

class Bus<T> {
  private handlers = new Set<Handler<T>>();
  on(handler: Handler<T>): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }
  emit(payload: T): void {
    for (const handler of this.handlers) handler(payload);
  }
}

export const onBackButton = new Bus<{ canGoBack: boolean }>();
export const onDeepLink = new Bus<{ url: string }>();
export const onResume = new Bus<void>();
export const onNetworkChange = new Bus<{ connected: boolean; type: string }>();

let initialised = false;

export interface NativeInitOptions {
  /** Called when the user presses back at the root — the app should exit. */
  onExit: () => void;
  /** Applies the resolved theme to the system bars. */
  dark: boolean;
}

export async function initNative(options: NativeInitOptions): Promise<() => void> {
  if (!isNative() || initialised) return () => {};
  initialised = true;

  const disposers: Array<() => Promise<void> | void> = [];

  /* ---------------------------------------------------------- system bars */

  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setStyle({ style: options.dark ? Style.Dark : Style.Light });
    if (platform() === 'android') {
      // Match the app background so the bar reads as part of the app, not as a
      // strip bolted on top of it.
      await StatusBar.setBackgroundColor({ color: options.dark ? '#07080f' : '#f4f5fa' });
    }
  } catch {
    // A missing status-bar plugin is cosmetic; never fatal.
  }

  /* -------------------------------------------------------------- splash */

  try {
    const { SplashScreen } = await import('@capacitor/splash-screen');
    // The app hides it once the shell has painted (see App).
    (globalThis as { __syncbeatSplash?: typeof SplashScreen }).__syncbeatSplash = SplashScreen;
  } catch {
    /* ignore */
  }

  /* --------------------------------------------------------- back button */

  try {
    const { App } = await import('@capacitor/app');
    const back = await App.addListener('backButton', ({ canGoBack }) => {
      // The web layer decides: close the player, close a sheet, or pop history.
      onBackButton.emit({ canGoBack });
    });
    disposers.push(() => back.remove());

    const state = await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) onResume.emit();
    });
    disposers.push(() => state.remove());

    const opened = await App.addListener('appUrlOpen', ({ url }) => {
      onDeepLink.emit({ url });
    });
    disposers.push(() => opened.remove());
  } catch {
    /* ignore */
  }

  /* ------------------------------------------------------------ keyboard */

  try {
    const { Keyboard, KeyboardResize } = await import('@capacitor/keyboard');
    // `native` lets the WebView resize with the IME, which is what the CSS
    // safe-area and env(keyboard-inset) rules expect.
    await Keyboard.setResizeMode({ mode: KeyboardResize.Native });

    const show = await Keyboard.addListener('keyboardWillShow', () => {
      document.documentElement.dataset.keyboard = 'open';
    });
    disposers.push(() => show.remove());

    const hide = await Keyboard.addListener('keyboardWillHide', () => {
      delete document.documentElement.dataset.keyboard;
    });
    disposers.push(() => hide.remove());
  } catch {
    /* ignore */
  }

  /* ------------------------------------------------------------- network */

  try {
    const { Network } = await import('@capacitor/network');
    const status = await Network.getStatus();
    onNetworkChange.emit({ connected: status.connected, type: status.connectionType });

    const listener = await Network.addListener('networkStatusChange', (next) => {
      onNetworkChange.emit({ connected: next.connected, type: next.connectionType });
    });
    disposers.push(() => listener.remove());
  } catch {
    /* ignore */
  }

  /* -------------------------------------------------------- edge to edge */

  document.documentElement.dataset.native = platform();

  return () => {
    for (const dispose of disposers) void dispose();
    initialised = false;
  };
}

/* ------------------------------------------------------------------ haptics */

let lastHaptic = 0;

/**
 * Light tap on a transport control.
 *
 * Throttled: a user scrubbing the seek bar would otherwise fire a vibration
 * per frame, which drains battery and feels broken.
 */
export async function tapFeedback(): Promise<void> {
  if (!isNative()) return;
  const now = Date.now();
  if (now - lastHaptic < 40) return;
  lastHaptic = now;
  try {
    const { Haptics, ImpactStyle } = await import('@capacitor/haptics');
    await Haptics.impact({ style: ImpactStyle.Light });
  } catch {
    /* ignore */
  }
}

/** Longer, softer buzz when a room sync snaps into place. */
export async function syncFeedback(): Promise<void> {
  if (!isNative()) return;
  try {
    const { Haptics, NotificationType } = await import('@capacitor/haptics');
    await Haptics.notification({ type: NotificationType.Success });
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------ persistence */

/**
 * Native preference store.
 *
 * The WebView's localStorage can be cleared by the system under memory
 * pressure, which would drop the server URL and log the user out. Preferences
 * (SharedPreferences on Android) is the durable place for that.
 */
export const prefs = {
  async get(key: string): Promise<string | null> {
    if (!isNative()) {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    }
    try {
      const { Preferences } = await import('@capacitor/preferences');
      const { value } = await Preferences.get({ key });
      return value;
    } catch {
      return null;
    }
  },
  async set(key: string, value: string): Promise<void> {
    if (!isNative()) {
      try {
        localStorage.setItem(key, value);
      } catch {
        /* ignore */
      }
      return;
    }
    try {
      const { Preferences } = await import('@capacitor/preferences');
      await Preferences.set({ key, value });
    } catch {
      /* ignore */
    }
  },
};

/** Hides the launch splash. Safe to call on the web. */
export async function hideSplash(): Promise<void> {
  const splash = (globalThis as { __syncbeatSplash?: { hide: () => Promise<void> } }).__syncbeatSplash;
  if (!splash) return;
  try {
    await splash.hide();
  } catch {
    /* ignore */
  }
}

/** Parses `syncbeat://room/ABC123` (or an https link carrying `?room=`) . */
export function roomCodeFromDeepLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    const fromQuery = parsed.searchParams.get('room');
    if (fromQuery && /^[A-Z0-9]{4,8}$/i.test(fromQuery)) return fromQuery.toUpperCase();
    const parts = parsed.pathname.split('/').filter(Boolean);
    const candidate = parts[0] === 'room' ? parts[1] : parts[0];
    if (candidate && /^[A-Z0-9]{4,8}$/i.test(candidate)) return candidate.toUpperCase();
  } catch {
    return null;
  }
  return null;
}
