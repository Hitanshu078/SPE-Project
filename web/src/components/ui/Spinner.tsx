import { cx } from '../../lib/cx';

export interface SpinnerProps {
  size?: number;
  /** If set, screen readers announce it (role="status"); otherwise the spinner is decorative. */
  label?: string;
  className?: string;
}

export function Spinner({ size = 16, label, className }: SpinnerProps) {
  const spinner = (
    <span
      className={cx('spinner', className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
  if (!label) return spinner;
  return (
    <span role="status">
      {spinner}
      <span className="sr-only">{label}</span>
    </span>
  );
}
