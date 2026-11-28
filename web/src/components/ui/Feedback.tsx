import {
  RiAlertLine,
  RiCheckboxCircleLine,
  RiErrorWarningLine,
  RiInformationLine,
  type RemixiconComponentType,
} from '@remixicon/react';
import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../../lib/cx';

// ── Card ─────────────────────────────────────────────────────────────────────

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  padded?: boolean;
}

export function Card({ padded = true, className, ...rest }: CardProps) {
  return <div className={cx('card', padded && 'card--padded', className)} {...rest} />;
}

// ── Badge ────────────────────────────────────────────────────────────────────

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface BadgeProps {
  tone?: Tone;
  icon?: RemixiconComponentType;
  children: ReactNode;
}

export function Badge({ tone = 'neutral', icon: Icon, children }: BadgeProps) {
  return (
    <span className={cx('badge', `badge--${tone}`)}>
      {Icon && <Icon size={12} aria-hidden="true" />}
      {children}
    </span>
  );
}

// ── Banner ───────────────────────────────────────────────────────────────────

export type BannerTone = 'info' | 'success' | 'warning' | 'error';

const BANNER_ICONS: Record<BannerTone, RemixiconComponentType> = {
  info: RiInformationLine,
  success: RiCheckboxCircleLine,
  warning: RiAlertLine,
  error: RiErrorWarningLine,
};

export interface BannerProps {
  tone?: BannerTone;
  children: ReactNode;
}

/** Inline message. Errors use role="alert" so screen readers announce them immediately. */
export function Banner({ tone = 'info', children }: BannerProps) {
  const Icon = BANNER_ICONS[tone];
  return (
    <div className={cx('banner', `banner--${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon className="banner__icon" size={16} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}
