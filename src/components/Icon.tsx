/**
 * Inline SVG icon set — replaces the 400 KB Font Awesome CDN request.
 * 24 px grid, 1.75 stroke, round caps. Every icon inherits `currentColor`.
 */

export type IconName =
  | 'play'
  | 'pause'
  | 'prev'
  | 'next'
  | 'back10'
  | 'fwd10'
  | 'plus'
  | 'queue'
  | 'search'
  | 'chat'
  | 'people'
  | 'settings'
  | 'copy'
  | 'check'
  | 'x'
  | 'link'
  | 'volume'
  | 'mute'
  | 'signal'
  | 'crown'
  | 'heart'
  | 'fire'
  | 'party'
  | 'wow'
  | 'laugh'
  | 'headphones'
  | 'sparkle'
  | 'arrow-left'
  | 'drag'
  | 'trash'
  | 'external'
  | 'home'
  | 'compass'
  | 'library'
  | 'radio'
  | 'layers'
  | 'shuffle'
  | 'repeat'
  | 'repeatOne'
  | 'chevronDown'
  | 'chevronRight'
  | 'more'
  | 'share'
  | 'clock'
  | 'user'
  | 'logout'
  | 'wifiOff'
  | 'info'
  | 'list'
  | 'download'
  | 'arrow-up-right';

const paths: Record<IconName, React.JSX.Element> = {
  play: <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />,
  pause: <path d="M9 5v14M15 5v14" />,
  prev: (
    <>
      <path d="M18.5 5.5v13l-9-6.5z" fill="currentColor" stroke="none" />
      <path d="M6 5v14" />
    </>
  ),
  next: (
    <>
      <path d="M5.5 5.5v13l9-6.5z" fill="currentColor" stroke="none" />
      <path d="M18 5v14" />
    </>
  ),
  back10: (
    <>
      <path d="M4.5 9.5V5M4.5 9.5H9" />
      <path d="M4.9 9.4A8 8 0 1 1 4 14" />
    </>
  ),
  fwd10: (
    <>
      <path d="M19.5 9.5V5M19.5 9.5H15" />
      <path d="M19.1 9.4A8 8 0 1 0 20 14" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  queue: (
    <>
      <path d="M4 7h10M4 12h10M4 17h6" />
      <path d="M17.5 16.5v-6l3 1.5v6z" fill="currentColor" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </>
  ),
  chat: <path d="M20 12a7.5 7.5 0 0 1-10.9 6.7L4 20l1.3-5.1A7.5 7.5 0 1 1 20 12Z" />,
  people: (
    <>
      <circle cx="9" cy="9" r="3.2" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <path d="M16 6.4a3 3 0 0 1 0 5.6M17 19a5.4 5.4 0 0 0-1.6-3.8" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15H3a2 2 0 0 1 0-4h.1A1.7 1.7 0 0 0 4.6 7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.6V3a2 2 0 1 1 4 0v.1A1.7 1.7 0 0 0 17 4.6l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 10h.1a2 2 0 0 1 0 4H21a1.7 1.7 0 0 0-1.6 1Z" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2.5" />
      <path d="M15 5.5A2.5 2.5 0 0 0 12.5 3h-6A3.5 3.5 0 0 0 3 6.5v6A2.5 2.5 0 0 0 5.5 15" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  link: (
    <>
      <path d="M10 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7L11.5 6.3" />
      <path d="M14 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7l1.5-1.5" />
    </>
  ),
  volume: (
    <>
      <path d="M4 9.5h3.5L13 5v14l-5.5-4.5H4z" />
      <path d="M17 9a4.5 4.5 0 0 1 0 6" />
    </>
  ),
  mute: (
    <>
      <path d="M4 9.5h3.5L13 5v14l-5.5-4.5H4z" />
      <path d="m17 9.5 4 5M21 9.5l-4 5" />
    </>
  ),
  signal: <path d="M5 18v-3M9.5 18v-6M14 18v-9M18.5 18V6" />,
  crown: <path d="M4 8.5 7.5 12 12 5l4.5 7L20 8.5V18H4z" />,
  heart: <path d="M12 20s-7-4.3-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.7-7 9-7 9Z" fill="currentColor" stroke="none" />,
  fire: <path d="M12 21c3.6 0 6-2.4 6-5.5 0-4-3-5.5-3-9-3 1.5-4 3.5-4 5.5-1 0-1.5-.5-2-1.5-1 1.5-3 3.5-3 5.5C6 18.6 8.4 21 12 21Z" fill="currentColor" stroke="none" />,
  party: <path d="M4 20l4.5-11 6.5 6.5z" fill="currentColor" stroke="none" />,
  wow: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="9" cy="10" r="1" fill="currentColor" />
      <circle cx="15" cy="10" r="1" fill="currentColor" />
      <ellipse cx="12" cy="15" rx="2" ry="2.5" />
    </>
  ),
  laugh: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M8.5 13.5a4.5 4.5 0 0 0 7 0" fill="currentColor" />
    </>
  ),
  headphones: (
    <>
      <path d="M4 15v-3a8 8 0 0 1 16 0v3" />
      <rect x="3" y="14" width="4" height="6" rx="2" />
      <rect x="17" y="14" width="4" height="6" rx="2" />
    </>
  ),
  sparkle: <path d="M12 3.5 13.6 9 19 10.6 13.6 12 12 17.5 10.4 12 5 10.6 10.4 9z" fill="currentColor" stroke="none" />,
  'arrow-left': <path d="M19 12H5m0 0 6-6m-6 6 6 6" />,
  drag: <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" />,
  trash: (
    <>
      <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6" />
      <path d="M20 4 10 14" />
      <path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />
    </>
  ),
  home: (
    <>
      <path d="M4 10.5 12 4l8 6.5" />
      <path d="M6.5 10v9.5h11V10" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" fill="currentColor" stroke="none" />
    </>
  ),
  library: (
    <>
      <path d="M5 4.5v15M9.5 4.5v15" />
      <path d="m14 5.2 4.6 13.6" />
    </>
  ),
  radio: (
    <>
      <circle cx="12" cy="13" r="2.6" />
      <path d="M7.8 8.8a6 6 0 0 0 0 8.4M16.2 8.8a6 6 0 0 1 0 8.4" />
      <path d="M4.6 5.6a10.5 10.5 0 0 0 0 14.8M19.4 5.6a10.5 10.5 0 0 1 0 14.8" opacity=".55" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3.5 8 4.5-8 4.5-8-4.5z" />
      <path d="m4 12.5 8 4.5 8-4.5" />
      <path d="m4 16.5 8 4.5 8-4.5" opacity=".5" />
    </>
  ),
  shuffle: (
    <>
      <path d="M4 7h3.5c4.5 0 6 10 10.5 10H20" />
      <path d="M17.5 4.5 20 7l-2.5 2.5" />
      <path d="M4 17h3.5c1.8 0 3-1.6 4.2-3.6" />
      <path d="M17.5 14.5 20 17l-2.5 2.5" />
    </>
  ),
  repeat: (
    <>
      <path d="M7 4.5h10a3 3 0 0 1 3 3v6" />
      <path d="M17 19.5H7a3 3 0 0 1-3-3v-6" />
      <path d="m14.5 2 2.5 2.5-2.5 2.5M9.5 22 7 19.5 9.5 17" />
    </>
  ),
  repeatOne: (
    <>
      <path d="M7 4.5h10a3 3 0 0 1 3 3v6" />
      <path d="M17 19.5H7a3 3 0 0 1-3-3v-6" />
      <path d="m14.5 2 2.5 2.5-2.5 2.5M9.5 22 7 19.5 9.5 17" />
      <path d="M11.5 10.5 12.5 9.5v5" strokeWidth="1.5" />
    </>
  ),
  chevronDown: <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />,
  chevronRight: <path d="m9.5 6.5 5.5 5.5-5.5 5.5" />,
  more: (
    <>
      <circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  share: (
    <>
      <circle cx="17.5" cy="6" r="2.5" />
      <circle cx="6.5" cy="12" r="2.5" />
      <circle cx="17.5" cy="18" r="2.5" />
      <path d="m8.7 10.7 6.6-3.4M8.7 13.3l6.6 3.4" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.8" />
      <path d="M5 20c1.2-3.4 3.9-5 7-5s5.8 1.6 7 5" />
    </>
  ),
  logout: (
    <>
      <path d="M14.5 5.5H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h7.5" />
      <path d="M17 8.5 20.5 12 17 15.5M10.5 12h9.5" />
    </>
  ),
  wifiOff: (
    <>
      <path d="m3.5 3.5 17 17" />
      <path d="M8.5 14.5a5 5 0 0 1 5.2-1.1M5.2 10.9a10 10 0 0 1 4-2.1M14.3 8a10 10 0 0 1 4.5 2.9" />
      <circle cx="12" cy="18.5" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 7.8v.6" />
    </>
  ),
  list: (
    <>
      <path d="M9 6.5h11M9 12h11M9 17.5h11" />
      <circle cx="4.6" cy="6.5" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="4.6" cy="12" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="4.6" cy="17.5" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v10.5M8 11l4 4 4-4" />
      <path d="M5 19.5h14" />
    </>
  ),
  'arrow-up-right': <path d="M7 17 17 7M9 7h8v8" />,
};

export interface IconProps {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  label?: string;
}

export function Icon({ name, size = 20, strokeWidth = 1.75, className, label }: IconProps): React.JSX.Element {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : 'presentation'}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}

export const REACTION_ICONS: { emoji: string; icon: IconName; label: string }[] = [
  { emoji: '❤️', icon: 'heart', label: 'Love' },
  { emoji: '🔥', icon: 'fire', label: 'Fire' },
  { emoji: '🎉', icon: 'party', label: 'Celebrate' },
  { emoji: '😮', icon: 'wow', label: 'Wow' },
  { emoji: '😂', icon: 'laugh', label: 'Laugh' },
  { emoji: '🎧', icon: 'headphones', label: 'Listening' },
];
