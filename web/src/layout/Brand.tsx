import { cx } from '../lib/cx';

/**
 * The YourSarthi mark: a text monogram, deliberately not an icon (the Remix Icon licence does
 * not allow icons to be used as a logo or brand mark).
 */
export function Monogram({ size = 38, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cx('monogram', className)}
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      aria-hidden="true"
    >
      YS
    </span>
  );
}

export function initialsOf(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0] ?? '')
    .join('');
  return (
    (initials.length > 2
      ? `${initials[0] ?? ''}${initials.at(-1) ?? ''}`
      : initials
    ).toUpperCase() || '?'
  );
}

export function Avatar({ name, size = 34 }: { name: string; size?: number }) {
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      aria-hidden="true"
    >
      {initialsOf(name)}
    </span>
  );
}
