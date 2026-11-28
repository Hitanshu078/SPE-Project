import { describe, expect, it } from 'vitest';
import { parseDurationToSeconds } from '../../src/utils/duration.js';

describe('parseDurationToSeconds', () => {
  it.each([
    ['900s', 900],
    ['15m', 900],
    ['12h', 43_200],
    ['7d', 604_800],
    [' 15M ', 900],
  ])('parses %j as %i seconds', (input, expected) => {
    expect(parseDurationToSeconds(input)).toBe(expected);
  });

  it.each(['', '15', 'm', '0m', '-5m', '1.5h', '15 minutes', '1w', '99999999999999999d'])(
    'rejects %j',
    (input) => {
      expect(parseDurationToSeconds(input)).toBeNull();
    },
  );
});
