import type { RemixiconComponentType } from '@remixicon/react';
import type { ButtonHTMLAttributes } from 'react';
import { cx } from '../../lib/cx';
import { Spinner } from './Spinner';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'md' | 'lg';
  /** Icon component from @remixicon/react, e.g. RiLoginCircleLine. */
  icon?: RemixiconComponentType;
  /** Shows a spinner and disables the button while an action is running. */
  loading?: boolean;
  full?: boolean;
}

export function Button({
  variant = 'ghost',
  size = 'md',
  icon: Icon,
  loading = false,
  full = false,
  disabled,
  type = 'button',
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      // Default to type="button" so buttons inside forms never submit by accident.
      type={type}
      className={cx(
        'btn',
        `btn--${variant}`,
        size === 'lg' && 'btn--lg',
        full && 'btn--full',
        className,
      )}
      disabled={disabled === true || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner size={15} /> : Icon && <Icon size={16} aria-hidden="true" />}
      {children}
    </button>
  );
}
