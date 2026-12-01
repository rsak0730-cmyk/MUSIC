/**
 * Loading, empty, error and offline states.
 *
 * These exist so the product never shows a blank shelf that implies "we found
 * nothing" when the truth is "the API key is missing" or "you are offline".
 */

import { Icon, type IconName } from './Icon';
import { GlassButton } from './primitives';

export function Skeleton({ count = 6, variant = 'card' }: { count?: number; variant?: 'card' | 'row' | 'text' }): React.JSX.Element {
  return (
    <div className="skeleton" data-variant={variant} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="skeleton__item" key={i} style={{ ['--i' as string]: i }} />
      ))}
    </div>
  );
}

export interface StatePanelProps {
  icon: IconName;
  title: string;
  body?: string;
  action?: { label: string; onClick: () => void };
  tone?: 'neutral' | 'warn' | 'error';
}

export function StatePanel({ icon, title, body, action, tone = 'neutral' }: StatePanelProps): React.JSX.Element {
  return (
    <div className="statepanel" data-tone={tone} role={tone === 'error' ? 'alert' : undefined}>
      <span className="statepanel__icon">
        <Icon name={icon} size={26} />
      </span>
      <h3 className="statepanel__title">{title}</h3>
      {body && <p className="statepanel__body">{body}</p>}
      {action && (
        <GlassButton variant="accent" onClick={action.onClick}>
          {action.label}
        </GlassButton>
      )}
    </div>
  );
}

/** Small inline banner for quota/offline notices that should not block the page. */
export function Notice({
  tone = 'warn',
  children,
  onDismiss,
}: {
  tone?: 'warn' | 'error' | 'info';
  children: React.ReactNode;
  onDismiss?: () => void;
}): React.JSX.Element {
  return (
    <div className="notice" data-tone={tone} role="status">
      <Icon name={tone === 'error' ? 'wifiOff' : 'info'} size={16} />
      <span>{children}</span>
      {onDismiss && (
        <button type="button" className="notice__close" onClick={onDismiss} aria-label="Dismiss">
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}
