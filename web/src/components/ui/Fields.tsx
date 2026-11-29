import { useId, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cx } from '../../lib/cx';

interface FieldChrome {
  label: string;
  /** Validation message. Marks the control invalid and is read out with it. */
  error?: string | undefined;
  hint?: string;
}

function useDescribedBy(error: string | undefined, hint: string | undefined) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [error && errorId, hint && !error && hintId].filter(Boolean).join(' ');
  return { id, errorId, hintId, describedBy: describedBy || undefined };
}

function Messages({
  error,
  hint,
  errorId,
  hintId,
}: {
  error?: string | undefined;
  hint?: string | undefined;
  errorId: string;
  hintId: string;
}) {
  return (
    <>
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
    </>
  );
}

export interface TextAreaFieldProps
  extends FieldChrome, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> {}

/** Labelled multi-line text input, accessible like TextField. */
export function TextAreaField({
  label,
  error,
  hint,
  className,
  rows = 4,
  ...rest
}: TextAreaFieldProps) {
  const { id, errorId, hintId, describedBy } = useDescribedBy(error, hint);
  return (
    <div className={cx('field', className)}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        className="input textarea"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...rest}
      />
      <Messages error={error} hint={hint} errorId={errorId} hintId={hintId} />
    </div>
  );
}

export interface SelectFieldProps
  extends FieldChrome, Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'> {
  options: readonly { value: string; label: string }[];
}

/** Labelled select. */
export function SelectField({ label, error, hint, className, options, ...rest }: SelectFieldProps) {
  const { id, errorId, hintId, describedBy } = useDescribedBy(error, hint);
  return (
    <div className={cx('field', className)}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="input select select--full"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...rest}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Messages error={error} hint={hint} errorId={errorId} hintId={hintId} />
    </div>
  );
}
