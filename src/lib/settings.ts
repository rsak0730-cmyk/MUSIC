/**
 * Persisted user preferences. Versioned so a schema change never crashes a
 * returning user, and every key is validated on read.
 */

export type SettingValue = string | number | boolean | null;

export interface Settings {
  name: string;
  palette: 'mint';
  glass: 'full' | 'lite' | 'off';
  motion: 'full' | 'reduced';
  haptics: boolean;
  serverUrl: string | null;
  /**
   * Formerly a client-side YouTube key. Keys are server-only now (validated by
   * the brief), so this field is retained purely to *detect and discard* any key
   * left in a returning user's localStorage.
   */
  youtubeKey?: string | null;
  autoplay: boolean;
  volume: number;
  recentRooms: { code: string; at: number }[];
}

const KEY = 'syncbeat.settings.v2';

export const DEFAULT_SETTINGS: Settings = {
  name: '',
  palette: 'mint',
  glass: 'full',
  motion: 'full',
  haptics: true,
  serverUrl: null,
  autoplay: true,
  volume: 0.8,
  recentRooms: [],
};

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

function sanitise(raw: unknown): Settings {
  const input = (raw ?? {}) as Partial<Record<keyof Settings, unknown>>;
  const out: Settings = { ...DEFAULT_SETTINGS };

  if (typeof input.name === 'string') out.name = input.name.slice(0, 24);
  // One identity now. Older builds persisted aurora / studio / adaptive, so a
  // returning user's stored value is discarded rather than trusted — otherwise
  // their first paint would use a palette that no longer has any CSS behind it.
  out.palette = 'mint';
  if (input.glass === 'full' || input.glass === 'lite' || input.glass === 'off') out.glass = input.glass;
  if (input.motion === 'full' || input.motion === 'reduced') out.motion = input.motion;
  if (typeof input.haptics === 'boolean') out.haptics = input.haptics;
  if (typeof input.serverUrl === 'string' && /^wss?:\/\//.test(input.serverUrl)) out.serverUrl = input.serverUrl;
  // A key stored by an older build is dropped on read, never re-saved and never
  // sent anywhere. Search now happens server-side.
  if ('youtubeKey' in input) delete out.youtubeKey;
  if (typeof input.autoplay === 'boolean') out.autoplay = input.autoplay;
  if (inRange(input.volume, 0, 1)) out.volume = input.volume;
  if (Array.isArray(input.recentRooms)) {
    out.recentRooms = input.recentRooms
      .filter(
        (r): r is { code: string; at: number } =>
          !!r &&
          typeof r === 'object' &&
          typeof (r as { code?: unknown }).code === 'string' &&
          /^[A-Z0-9]{4,8}$/.test((r as { code: string }).code) &&
          typeof (r as { at?: unknown }).at === 'number',
      )
      .slice(0, 5);
  }
  return out;
}

export function loadSettings(storage: Pick<Storage, 'getItem'> = localStorage): Settings {
  try {
    const raw = storage.getItem(KEY);
    return raw ? sanitise(JSON.parse(raw)) : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings, storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* private mode / quota — preferences simply do not persist */
  }
}

export function rememberRoom(settings: Settings, code: string): Settings {
  const recentRooms = [{ code, at: Date.now() }, ...settings.recentRooms.filter((r) => r.code !== code)].slice(0, 3);
  return { ...settings, recentRooms };
}

/** Identity for "the same browser": survives reloads, used for room re-join. */
export function deviceId(storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): string {
  try {
    const existing = storage.getItem('syncbeat.device');
    if (existing) return existing;
    const id = `d_${Math.random().toString(36).slice(2, 10)}`;
    storage.setItem('syncbeat.device', id);
    return id;
  } catch {
    return 'd_anon';
  }
}
