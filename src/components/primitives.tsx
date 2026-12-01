import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import './primitives.css';

/* ------------------------------------------------------------------ button */

type Variant = 'glass' | 'accent' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg' | 'icon';

export interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: IconName;
  iconRight?: IconName;
  loading?: boolean;
  children?: ReactNode;
}

/**
 * The one button primitive. `variant="accent"` is the liquid-metal primary
 * action; everything else is glass. Press feedback comes from `--press-scale`
 * in the glass layer so it composes with the button's own transitions.
 */
export const GlassButton = forwardRef<HTMLButtonElement, GlassButtonProps>(function GlassButton(
  { variant = 'glass', size = 'md', icon, iconRight, loading, children, className = '', disabled, ...rest },
  ref,
) {
  const classes = ['btn', `btn--${variant}`, `btn--${size}`, className].filter(Boolean).join(' ');
  return (
    <button
      ref={ref}
      className={classes}
      disabled={disabled || loading}
      data-interactive="true"
      data-glass-surface={variant === 'glass' ? 'true' : undefined}
      {...rest}
    >
      {loading ? <span className="btn__spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === 'lg' ? 22 : 18} /> : null}
      {children ? <span className="btn__label">{children}</span> : null}
      {iconRight ? <Icon name={iconRight} size={18} /> : null}
    </button>
  );
});

/* ------------------------------------------------------------------- field */

export interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  trailing?: ReactNode;
}

export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, hint, error, trailing, id, className = '', ...rest },
  ref,
) {
  const fieldId = id ?? `f_${label.replace(/\W+/g, '_').toLowerCase()}`;
  const describedBy = [hint ? `${fieldId}_hint` : null, error ? `${fieldId}_error` : null].filter(Boolean).join(' ');
  return (
    <div className={`field ${className}`}>
      <label className="field__label" htmlFor={fieldId}>
        {label}
      </label>
      <div className={`field__control ${error ? 'field__control--error' : ''}`}>
        <input
          ref={ref}
          id={fieldId}
          className="field__input"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          {...rest}
        />
        {trailing ? <span className="field__trailing">{trailing}</span> : null}
      </div>
      {hint && !error ? (
        <p className="field__hint" id={`${fieldId}_hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="field__error" id={`${fieldId}_error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});

/* -------------------------------------------------------------------- chip */

export function Chip({
  children,
  tone = 'neutral',
  icon,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';
  icon?: IconName;
}): React.JSX.Element {
  return (
    <span className={`chip chip--${tone}`}>
      {icon ? <Icon name={icon} size={13} /> : null}
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ slider */

/**
 * Accessible range control used for seek and volume. The visual track is a
 * custom layer; the native range stays for keyboard + screen-reader semantics.
 */
export interface SliderProps {
  value: number;
  max: number;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  label: string;
  format?: (value: number) => string;
  step?: number;
  disabled?: boolean;
  variant?: 'seek' | 'volume';
  /** Buffered/ahead portion 0..1 drawn as a lighter track. */
  buffered?: number;
}

export function Slider({
  value,
  max,
  onChange,
  onCommit,
  label,
  format,
  step = 1,
  disabled,
  variant = 'seek',
  buffered,
}: SliderProps): React.JSX.Element {
  const safeMax = Math.max(1, max);
  const pct = Math.min(100, Math.max(0, (value / safeMax) * 100));
  return (
    <div className={`slider slider--${variant}`} data-interactive={!disabled || undefined}>
      <div className="slider__track" aria-hidden="true">
        {buffered !== undefined ? (
          <div className="slider__buffered" style={{ width: `${Math.min(100, buffered * 100)}%` }} />
        ) : null}
        <div className="slider__fill" style={{ width: `${pct}%` }} />
        <div className="slider__thumb" style={{ left: `${pct}%` }} />
      </div>
      <input
        type="range"
        className="slider__input"
        min={0}
        max={safeMax}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={format ? format(value) : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => onCommit?.(Number((e.currentTarget as HTMLInputElement).value))}
      />
    </div>
  );
}
