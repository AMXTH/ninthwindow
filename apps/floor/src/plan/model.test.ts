import { describe, expect, it } from 'vitest';
import { allDates, briefing, daysTo, inDays, nowLine, planMath, type PlanData, type PlanDoc } from './model.ts';

const doc: PlanDoc = {
  asOf: '2026-12-21T12:00:00Z', dates: [{ id: 'd', title: 'Renew', on: '2027-03-02' }],
  windows: [
    { id: 'a', name: 'Alpha', now: 'The plan’s own line', items: [{ id: 'llc', title: 'Form', state: 'p', minutes: 10 }, { id: 'ein', title: 'Number', state: 'o', needs: ['llc'] }, { id: 'x', title: 'Later', state: 'l' }] },
    { id: 'b', name: 'Beta', items: [{ id: 'bank', title: 'Bank', state: 'o', needs: ['ein', 'not-a-step'] }, { id: 'tidy', title: 'Tidy', state: 'o', minutes: 10 }, { id: 'goal', title: 'Goal', state: 'o', gate: true }, { id: 'ok', title: 'Ok', state: 'd' }] },
  ],
};
const data = (over: Partial<PlanData> = {}): PlanData => ({ plan: doc, updatedAt: null, ticks: {}, notes: [], dates: [], ...over });

describe('planMath', () => {
  it('a tick beats the plan; later steps are not counted; in motion is half', () => {
    const m = planMath(doc, { tidy: 'd' });
    expect(m.state('tidy')).toBe('d');
    expect(m.all()).toEqual({ all: 6, done: 2, moving: 1, level: 2.5 / 6 });
    expect(m.levels()).toEqual([0.25, 0.5]);
  });

  it('ready: nothing in the way, never a goal, the biggest unlock first', () => {
    const m = planMath(doc, {});
    expect(m.ready().map((s) => [s.id, s.opens])).toEqual([['llc', 2], ['tidy', 0]]);
    expect(m.waits(m.step('bank')!).map((s) => s.id)).toEqual(['ein']); // an unknown name never blocks
    expect(planMath(doc, { llc: 'd' }).ready().map((s) => s.id)).toEqual(['ein', 'tidy']);
  });

  it('steps that need each other do not hang it', () => {
    const loop: PlanDoc = { ...doc, windows: [{ id: 'a', name: 'A', items: [{ id: 'one', title: '1', state: 'o', needs: ['two'] }, { id: 'two', title: '2', state: 'o', needs: ['one'] }] }] };
    const m = planMath(loop, {});
    expect([m.opens('one'), m.ready()]).toEqual([1, []]);
  });
});

it('nowLine: the plan’s line until a step is ticked, then what is next', () => {
  const line = (i: number, ticks = {}) => nowLine(doc.windows[i]!, planMath(doc, ticks), ticks);
  expect(line(0)).toBe('The plan’s own line');
  expect(line(0, { llc: 'd' })).toBe('Next: Number');
  expect(line(0, { llc: 'd', ein: 'd' })).toBe('Every step here is done.');
  expect(line(1, { tidy: 'd' })).toBe('What’s left here waits on another window.');
});

it('dates count in the phone’s own days, soonest first', () => {
  const night = new Date(2026, 11, 21, 23, 59);
  expect([daysTo('2026-12-22', night), daysTo('2026-12-21', night), daysTo('2026-12-20', night)]).toEqual([1, 0, -1]);
  expect([1, 0, -1, 5, -5].map(inDays)).toEqual(['tomorrow', 'today', 'yesterday', 'in 5 days', '5 days ago']);
  expect(allDates(data({ dates: [{ id: 'm', title: 'Mine', on: '2027-01-01' }] })).map((d) => [d.title, d.mine])).toEqual([['Mine', true], ['Renew', false]]);
});

it('briefing: plain sentences, and nothing without a plan', () => {
  const b = briefing(data({ notes: [{ id: 'n', win: null, pri: 1, raw: 'x', title: null, points: [], asks: [], sentAt: null, createdAt: '' }] }), new Date(2027, 1, 28)).join(' ');
  for (const t of ['25 percent done: 1 of 6 steps', 'Start with this: Form. 2 other steps wait behind it.', 'Next date: Renew, in 2 days.', '1 note hasn’t been sent']) expect(b).toContain(t);
  expect(briefing(data({ plan: null }))).toEqual([]);
});
