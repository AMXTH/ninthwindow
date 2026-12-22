/** The plan as plan/plan.json holds it (docs/plan-format.md), the owner's own data beside it, and the sums over both. */
export type State = 'd' | 'p' | 'o' | 'l';
export type Step = {
  id: string; title: string; state: State; detail?: string;
  /** A guess at the time it takes, in minutes. */ minutes?: number;
  /** Steps that must be done first. */ needs?: string[];
  /** Claude can start it. */ claude?: boolean;
  /** A goal, not a job: never offered as the next step. */ gate?: boolean;
  link?: string;
};
export type Gadget =
  | { kind: 'chain'; title: string; text?: string; rows: { item: string; label: string }[][] }
  | { kind: 'lamps'; title: string; text?: string; items: { item: string; label: string }[] }
  | { kind: 'bars'; title: string; text?: string; bars: { label: string; good: number; bad?: number; other?: number }[]; legend?: { good: string; bad?: string; other?: string } }
  | { kind: 'stops'; title: string; text?: string; stops: { name: string; text: string }[] };
export type Win = {
  id: string; name: string; sub?: string; now?: string; stand?: string; read?: string[]; drift?: { plan: string; found: string }[];
  gadgets?: Gadget[]; items: Step[];
};
export type PlanDoc = {
  asOf: string; faces?: string[]; windows: Win[]; dates?: { id: string; title: string; on: string; note?: string }[];
  /** Claude's answers to sent notes, by note id. */ replies?: Record<string, string>;
};
export type Note = {
  id: string; win: string | null; pri: number; raw: string; title: string | null; points: string[]; asks: string[]; sentAt: string | null; createdAt: string;
};
export type MyDate = { id: string; title: string; on: string };
export type PlanData = { plan: PlanDoc | null; updatedAt: string | null; ticks: Record<string, State>; notes: Note[]; dates: MyDate[] };

export const STATE_WORD: Record<State, string> = { d: 'done', p: 'in motion', o: 'to do', l: 'later' };
export const PRI = ['Now', 'Soon', 'Someday'] as const;
/** A tap moves a step on: to do, in motion, done, and round again. */
export const NEXT_STATE: Record<State, State> = { o: 'p', p: 'd', d: 'o', l: 'o' };

export type Sum = { all: number; done: number; moving: number; level: number };
export type Ready = Step & { win: Win; opens: number };

/** Every sum the screens need, for one plan and the owner's ticks. */
export function planMath(doc: PlanDoc, ticks: Record<string, State>) {
  const steps = doc.windows.flatMap((w) => w.items);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const state = (id: string): State => ticks[id] ?? byId.get(id)?.state ?? 'o';
  /** Steps that must be done first and aren't. A name the plan doesn't have never blocks. */
  const waits = (s: Step) => (s.needs ?? []).flatMap((id) => { const n = byId.get(id); return n && state(id) !== 'd' ? [n] : []; });
  /** How many unfinished steps wait behind this one, directly or further on. */
  const opens = (id: string) => {
    const seen = new Set<string>();
    const queue = [id];
    while (queue.length) {
      const at = queue.pop()!;
      for (const s of steps) if (s.needs?.includes(at) && !seen.has(s.id) && state(s.id) !== 'd') { seen.add(s.id); queue.push(s.id); }
    }
    seen.delete(id);
    return seen.size;
  };
  const sum = (list: Step[]): Sum => {
    const counted = list.filter((s) => state(s.id) !== 'l');
    const done = counted.filter((s) => state(s.id) === 'd').length;
    const moving = counted.filter((s) => state(s.id) === 'p').length;
    return { all: counted.length, done, moving, level: counted.length ? (done + moving / 2) / counted.length : 0 };
  };
  const inOrder = (a: Ready, b: Ready) =>
    b.opens - a.opens || Number(state(b.id) === 'p') - Number(state(a.id) === 'p') || (a.minutes ?? 60) - (b.minutes ?? 60);
  /** Steps nothing is in the way of, the biggest unlock first. */
  const ready = (): Ready[] => doc.windows
    .flatMap((win) => win.items.filter((s) => 'op'.includes(state(s.id)) && !s.gate && waits(s).length === 0).map((s) => ({ ...s, win, opens: opens(s.id) })))
    .sort(inOrder);
  return { state, waits, opens, sum, ready, all: () => sum(steps), step: (id: string) => byId.get(id), levels: () => doc.windows.map((w) => sum(w.items).level) };
}
export type Maths = ReturnType<typeof planMath>;

/** What a window says on its card: the plan's own line until the owner has moved a step in it, then what is next. */
export function nowLine(w: Win, m: Maths, ticks: Record<string, State>): string {
  if (w.now && !w.items.some((s) => ticks[s.id])) return w.now;
  const s = m.sum(w.items);
  if (s.all === s.done) return 'Every step here is done.';
  const next = m.ready().find((r) => r.win.id === w.id);
  return next ? `Next: ${next.title}` : 'What’s left here waits on another window.';
}

/** Whole days from today (the phone's own day) to a YYYY-MM-DD; negative when past. */
export function daysTo(on: string, now = new Date()): number {
  const [y, m, d] = on.split('-').map(Number) as [number, number, number];
  return Math.round((new Date(y, m - 1, d).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
}
export const inDays = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : n === -1 ? 'yesterday' : `${-n} days ago`);
export const longDay = (on: string) => {
  const [y, m, d] = on.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
};
export const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** The plan's dates and the owner's own, soonest first. */
export const allDates = (d: PlanData) =>
  [...(d.plan?.dates ?? []).map((x) => ({ ...x, mine: false })), ...d.dates.map((x) => ({ ...x, note: undefined as string | undefined, mine: true }))]
    .filter((x) => /^\d{4}-\d\d-\d\d$/.test(x.on)).sort((a, b) => a.on.localeCompare(b.on));

/** The briefing, one sentence or two a line: read on the screen or out loud. */
export function briefing(d: PlanData, now = new Date()): string[] {
  if (!d.plan) return [];
  const m = planMath(d.plan, d.ticks), a = m.all(), ready = m.ready(), first = ready[0];
  const byLevel = d.plan.windows.map((w) => ({ name: w.name, level: m.sum(w.items).level })).sort((x, y) => y.level - x.level);
  const next = allDates(d).find((x) => daysTo(x.on, now) >= 0);
  const answered = d.notes.filter((n) => d.plan!.replies?.[n.id]).length;
  const unsent = d.notes.filter((n) => !n.sentAt).length;
  return [
    `The plan is ${Math.round(a.level * 100)} percent done: ${a.done} of ${a.all} steps, with ${a.moving} in motion.`,
    byLevel.length > 1 ? `${byLevel[0]!.name} is furthest along. ${byLevel.at(-1)!.name} has the most left.` : '',
    first ? `Start with this: ${first.title}.${first.opens ? ` ${first.opens} other ${first.opens === 1 ? 'step waits' : 'steps wait'} behind it.` : ''}` : 'Nothing is free to start right now.',
    ready.length > 1 ? `After that: ${ready.slice(1, 4).map((r) => r.title).join('; ')}.` : '',
    next ? `Next date: ${next.title}, ${inDays(daysTo(next.on, now))}.` : '',
    answered ? `Claude has answered ${answered} ${answered === 1 ? 'note' : 'notes'}.` : '',
    unsent ? `${unsent} ${unsent === 1 ? 'note hasn’t' : 'notes haven’t'} been sent to Claude.` : '',
  ].filter(Boolean);
}
