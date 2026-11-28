/** Joins class names, skipping falsy values: cx('btn', loading && 'btn--loading'). */
export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}
