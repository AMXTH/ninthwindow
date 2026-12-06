import { describe, expect, it } from 'vitest';
import { beltIndex } from './Belt.tsx';

describe('beltIndex', () => {
  it('maps every order stage to its light', () => {
    expect(['submitted', 'brief', 'approved', 'building', 'testing', 'delivered', 'complete', 'declined'].map(beltIndex))
      .toEqual([0, 1, 2, 2, 3, 4, 4, 1]);
  });
  it('falls back to the first light for a stage it does not know', () => {
    expect(beltIndex('on_hold_forever')).toBe(0);
  });
});
