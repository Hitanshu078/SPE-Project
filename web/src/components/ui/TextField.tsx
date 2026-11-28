import { RiEyeLine, RiEyeOffLine, type RemixiconComponentType } from '@remixicon/react';
import { useId, useState, type InputHTMLAttributes } from 'react';
import { cx } from '../../lib/cx';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  /** Icon component shown inside the field, e.g. RiMailLine. */
  icon?: RemixiconComponentType;
  /** Validation message. Marks the input invalid and is read out with it. */
  error?: string | undefined;
  hint?: string;
}

/**
 * Labelled text input. For type="password" it adds a show/hide toggle. Errors and hints are
 * linked with aria-describedby, so screen readers announce them with the field.
 */
export function TextField({
  label,
  icon: Icon,
  error,
  hint,
  type = 'text',
  className,
  ...inputProps
}: TextFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const isPassword = type === 'password';
  const [revealed, setRevealed] = useState(false);

  const describedBy = [error && errorId, hint && !error && hintId].filter(Boolean).join(' ');
  const ToggleIcon = revealed ? RiEyeOffLine : RiEyeLine;

  return (
    <div className={cx('field', className)}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <div className="field__control">
        {Icon && <Icon className="field__icon" size={15} aria-hidden="true" />}
        <input
          id={id}
          type={isPassword && revealed ? 'text' : type}
          className={cx('input', Icon && 'input--with-icon', isPassword && 'input--with-toggle')}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          {...inputProps}
        />
        {isPassword && (
          <button
            type="button"
            className="field__toggle"
            onClick={() => {
              setRevealed((r) => !r);
            }}
            aria-label={revealed ? 'Hide password' : 'Show password'}
            aria-pressed={revealed}
          >
            <ToggleIcon size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {error && (
        <span id={errorId} className="field__error">
          {error}
        </span>
      )}
      {hint && !error && (
        <span id={hintId} className="field__hint">
          {hint}
        </span>
      )}
    </div>
  );
}
