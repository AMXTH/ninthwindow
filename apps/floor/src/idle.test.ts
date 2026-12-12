import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIdleTimer } from './idle.ts';

const MIN = 60_000;

describe('createIdleTimer', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
  afterEach(() => vi.useRealTimers());

  const make = (minutes = 5) => {
    const onWarn = vi.fn();
    const onSignOut = vi.fn();
    const timer = createIdleTimer({ minutes, warnSeconds: 30, now: () => Date.now(), onWarn, onSignOut });
    return { timer, onWarn, onSignOut };
  };

  it('warns once after the idle minutes, then signs out 30 seconds later', () => {
    const { onWarn, onSignOut } = make(5);
    vi.advanceTimersByTime(5 * MIN - 1);
    expect(onWarn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onWarn).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(29_999);
    expect(onSignOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSignOut).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(10 * MIN);
    expect(onWarn).toHaveBeenCalledOnce();
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('activity before the warning restarts the clock', () => {
    const { timer, onWarn } = make(1);
    vi.advanceTimersByTime(50_000);
    timer.activity();
    vi.advanceTimersByTime(50_000);
    expect(onWarn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(onWarn).toHaveBeenCalledOnce();
  });

  it('activity during the warning cancels the sign-out and restarts the clock', () => {
    const { timer, onWarn, onSignOut } = make(1);
    vi.advanceTimersByTime(MIN + 10_000);
    expect(onWarn).toHaveBeenCalledOnce();
    timer.activity();
    vi.advanceTimersByTime(MIN - 1);
    expect(onSignOut).not.toHaveBeenCalled();
    expect(onWarn).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(onWarn).toHaveBeenCalledTimes(2);
  });

  it('resume signs out at once when the phone was hidden longer than the idle minutes', () => {
    const { timer, onSignOut } = make(5);
    vi.setSystemTime(6 * MIN);
    timer.resume(0);
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('resume within the idle minutes does nothing', () => {
    const { timer, onSignOut } = make(5);
    vi.setSystemTime(4 * MIN);
    timer.resume(0);
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it('resume within the idle minutes re-arms the clock from now', () => {
    const { timer, onWarn, onSignOut } = make(5);
    vi.setSystemTime(4 * MIN);
    timer.resume(0);
    vi.advanceTimersByTime(5 * MIN - 1);
    expect(onWarn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onWarn).toHaveBeenCalledOnce();
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it('stop cancels everything', () => {
    const { timer, onWarn, onSignOut } = make(1);
    timer.stop();
    vi.advanceTimersByTime(10 * MIN);
    expect(onWarn).not.toHaveBeenCalled();
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it('resume while "Still there?" shows keeps its sign-out deadline (the sheet is not left up with no sign-out coming)', () => {
    const { timer, onWarn, onSignOut } = make(1);
    vi.advanceTimersByTime(MIN);
    expect(onWarn).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(10_000);
    timer.resume(Date.now() - 5_000); // hidden for 5 s, back with 20 s of the warning left
    vi.advanceTimersByTime(19_999);
    expect(onSignOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSignOut).toHaveBeenCalledOnce();
    expect(onWarn).toHaveBeenCalledOnce();
  });

  it('resume after the warning ran out while timers were frozen signs out at once', () => {
    const { timer, onSignOut } = make(1);
    vi.advanceTimersByTime(MIN);
    vi.setSystemTime(MIN + 40_000); // the clock moved on; the frozen timer has not fired
    timer.resume(MIN + 1);
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('signs out once only, however many resumes, activities and stops come after', () => {
    const { timer, onWarn, onSignOut } = make(1);
    vi.advanceTimersByTime(MIN + 30_000);
    timer.activity();
    timer.resume(0);
    timer.stop();
    vi.advanceTimersByTime(10 * MIN);
    expect([onWarn.mock.calls.length, onSignOut.mock.calls.length]).toEqual([1, 1]);
  });
});
