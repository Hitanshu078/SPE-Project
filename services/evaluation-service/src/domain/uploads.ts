/**
 * Answer-sheet file rules: what a file must be called and what it must contain.
 * Faculty name each file after the student's roll number, e.g. "21CS1042.pdf".
 */

export const ROLL_NO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export const SUPPORTED_TYPES = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const;

export type SupportedMimeType = keyof typeof SUPPORTED_TYPES;

/**
 * Detects the real type from the file's first bytes ("magic numbers"). The browser-supplied
 * Content-Type and the extension are both client claims and are not trusted.
 */
export function sniffMimeType(head: Buffer): SupportedMimeType | null {
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (
    head.subarray(0, 4).toString('latin1') === 'RIFF' &&
    head.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * The roll number from a filename: the name without its extension and any folder path.
 * Returns null if it is not a valid roll number.
 */
export function rollNoFromFilename(filename: string): string | null {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base).trim();
  return ROLL_NO_PATTERN.test(stem) ? stem.toUpperCase() : null;
}
