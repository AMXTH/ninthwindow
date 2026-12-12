import { describe, expect, test as it, test } from 'vitest';
import { OwnerError } from '../api.ts';
import { buildEndWords, failWords } from './parts.tsx';

const GENERIC = "Couldn't reach the server. Try again in a moment.";

test('failWords keeps plain words even when they start with a number', () => {
  expect(failWords(new OwnerError(0, 'photos', "1 of 3 photos didn't download. Try again."))).toBe("1 of 3 photos didn't download. Try again.");
  expect(failWords(new OwnerError(0, 'timeout', 'The server took too long to answer. Try again.'))).toBe('The server took too long to answer. Try again.');
});

test('failWords says nothing after a sign-out, and the general words when there are no plain words', () => {
  expect(failWords(new OwnerError(401, 'signed_out', 'You were signed out.'))).toBeNull();
  expect(failWords(new OwnerError(403, 'not_owner'))).toBeNull();
  expect(failWords(new OwnerError(500, 'server_error'))).toBe(GENERIC);
  expect(failWords(new Error('boom'))).toBe(GENERIC);
});

test('the Floor reads every date and time in Eastern, labelled ET, whatever the phone is set to', async () => {
  const { longDay, shortDate, stamp } = await import('./parts.tsx');
  // 00:00-05:00 UTC is still the day before in New York (EST is UTC-5)
  expect(stamp('2026-12-11T04:30:00Z')).toBe('Thu 10 Dec, 11:30 pm ET');
  expect(stamp('2026-12-11T05:00:00Z')).toBe('Fri 11 Dec, 12:00 am ET');
  expect(shortDate('2026-12-11T04:59:00Z')).toBe('Thu 10 Dec');
  expect(longDay('2026-12-06T03:00:00Z')).toBe('Saturday, 5 Dec');
  // summer time (EDT, UTC-4) is still ET
  expect(stamp('2027-07-01T03:15:00Z')).toBe('Wed 30 Jun, 11:15 pm ET');
  expect(stamp('2026-12-10T14:05:00Z')).toBe('Thu 10 Dec, 9:05 am ET');
});

test('buildEndWords turns the robot\'s job failures into plain words', () => {
  expect(buildEndWords('failed', 'failed in job: fetch')).toBe("the robot couldn't get the order");
  expect(buildEndWords('failed', 'failed in job: build')).toBe("Claude's build didn't finish");
  expect(buildEndWords('failed', 'failed in job: verify')).toBe('the tests failed');
  expect(buildEndWords('failed', 'failed in job: ship')).toBe('publishing failed');
  expect(buildEndWords('failed', 'failed in job: tools')).toBe("the robot couldn't get its tools ready");
  expect(buildEndWords('failed', 'failed in job: deps')).toBe("the app's packages didn't install");
  expect(buildEndWords('failed', 'failed in job: panel')).toBe("the notes panel didn't build");
  expect(buildEndWords('failed', 'no_report')).toBe('the robot stopped answering');
  expect(buildEndWords('stopped', null)).toBe('you stopped it');
  expect(buildEndWords('failed', 'failed in job: mystery')).toBe('failed in job: mystery');
  expect(buildEndWords('failed', null)).toBe('no reason was given');
});

describe('countdown words', () => {
  const now = Date.parse('2030-12-10T15:00:00Z');
  it('due, auto-start and round badges', async () => {
    const { dueWords, autoWords, roundBadge, soonStamp } = await import('./parts.tsx');
    expect(dueWords('2030-12-10T18:00:00Z', now)).toBe('due in 3 h');
    expect(dueWords('2030-12-10T15:30:00Z', now)).toBe('due within the hour');
    expect(dueWords('2030-12-10T14:00:00Z', now)).toBe('overdue');
    expect(autoWords('2030-12-10T18:00:00Z', now)).toBe('auto-starts in 3 h');
    expect(autoWords('2030-12-10T14:00:00Z', now)).toBe('auto-start is due');
    expect(roundBadge(2, 'building')).toBe('Round 2 · building');
    expect(roundBadge(2, 'testing')).toBe('Round 2 · check it');
    expect(roundBadge(2, 'queued')).toBe('Round 2 · in the queue');
    expect(soonStamp('2030-12-10T21:05:00Z', now)).toBe('4:05 pm ET');
    expect(soonStamp('2030-12-11T21:05:00Z', now)).toBe('Wed 11 Dec, 4:05 pm ET');
  });
});
