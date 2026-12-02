/**
 * Navigation.
 *
 * Desktop/tablet: a porcelain rail on the left.
 * Phone: a detached floating dock whose plate is the product's only optical
 * surface — the WebGL2 renderer refracts the board through it. The active tab
 * sits in an inset porcelain control pressed into the dock.
 *
 * The dock is the *only* glass in the product. If WebGL2 is unavailable the CSS
 * fallback paints it as solid porcelain: matte, obviously a solid, and labelled
 * as such through `data-glass-renderer`. It never falls back to backdrop blur.
 *
 * Both presentations are the same component; only CSS decides which is used.
 * The nav is a real <nav> with buttons and aria-current, so it works with the
 * keyboard, screen readers and Android back navigation alike.
 */

import { Icon, type IconName } from './Icon';
import { GlassSurface } from '@/glass/GlassSurface';
import type { RouteName } from '@/lib/router';

export interface NavItem {
  route: RouteName;
  label: string;
  icon: IconName;
}

export const NAV_ITEMS: NavItem[] = [
  { route: 'home', label: 'Home', icon: 'home' },
  { route: 'explore', label: 'Explore', icon: 'compass' },
  { route: 'library', label: 'Library', icon: 'library' },
  { route: 'rooms', label: 'Rooms', icon: 'radio' },
  { route: 'features', label: 'Features', icon: 'layers' },
  { route: 'settings', label: 'Settings', icon: 'settings' },
];

export interface NavProps {
  active: RouteName;
  onNavigate: (route: RouteName) => void;
  /** Live room badge: number of people in the current room. */
  roomPeers?: number;
  /** Library badge: number of likes, so the tab has real weight. */
  likeCount?: number;
}

export function Nav({ active, onNavigate, roomPeers = 0, likeCount = 0 }: NavProps): React.JSX.Element {
  const index = Math.max(0, NAV_ITEMS.findIndex((item) => item.route === active));

  return (
    <GlassSurface material="nav" layer={20}>
    <nav className="nav" aria-label="Main">
      <span className="nav__liquid" style={{ ['--nav-index' as string]: index }} aria-hidden="true" />
      {NAV_ITEMS.map((item) => {
        const isActive = item.route === active;
        const badge =
          item.route === 'rooms' && roomPeers > 0
            ? roomPeers
            : item.route === 'library' && likeCount > 0
              ? likeCount > 99
                ? '99+'
                : likeCount
              : null;
        return (
          <button
            key={item.route}
            type="button"
            className="nav__item"
            data-active={isActive || undefined}
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onNavigate(item.route)}
          >
            <span className="nav__icon">
              <Icon name={item.icon} size={22} />
              {badge !== null && <span className="nav__badge">{badge}</span>}
            </span>
            <span className="nav__label">{item.label}</span>
          </button>
        );
      })}
    </nav>
    </GlassSurface>
  );
}
