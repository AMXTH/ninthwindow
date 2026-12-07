import { describe, expect, it } from 'vitest';
import { migrateFlow } from './state.ts';

describe('migrateFlow', () => {
  it('gives a phone saved under the old cap of 3 the 7 extra card updates (review M-1)', () => {
    expect(migrateFlow({ roundsLeft: 0 }, 1)).toMatchObject({ roundsLeft: 7 });
    expect(migrateFlow({ roundsLeft: 3 }, 1)).toMatchObject({ roundsLeft: 10 });
    expect(migrateFlow({ roundsLeft: 1, plan: 'starter' }, 1)).toMatchObject({ roundsLeft: 8, plan: 'starter' });
  });
  it('leaves current state alone and copes with a missing count', () => {
    expect(migrateFlow({ roundsLeft: 4 }, 2)).toMatchObject({ roundsLeft: 4 });
    expect(migrateFlow({}, 1)).toMatchObject({ roundsLeft: 10 });
  });
});
