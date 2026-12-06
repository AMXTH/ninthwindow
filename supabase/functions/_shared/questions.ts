import type { Answers } from './types.ts';

// OWNER REVIEW: the owner approves the wording of every question below before launch.

export type Question = {
  id: string;
  kind: 'text' | 'longtext' | 'choice' | 'multi';
  prompt: string;
  help?: string;
  options?: string[];
  showIf?: (a: Answers) => boolean;
};

export const QUESTIONS: Question[] = [
  {
    id: 'purpose',
    kind: 'longtext',
    prompt: 'What would you like your app to do for you?',
    help: 'Tell it like you would to a friend. A sentence or two is plenty.',
  },
  {
    id: 'users',
    kind: 'choice',
    prompt: 'Who will use it?',
    options: ['Just me', 'Me and my family', 'Me and my friends', 'Other people too'],
  },
  {
    id: 'frequency',
    kind: 'choice',
    prompt: 'How often do you picture opening it?',
    options: ['Many times a day', 'Once a day', 'A few times a week', 'Now and then'],
  },
  {
    id: 'main_screen',
    kind: 'longtext',
    prompt: 'When you open it, what should you see first?',
    help: 'Describe the main screen: what is on it and what you can tap.',
  },
  {
    id: 'remembers',
    kind: 'choice',
    prompt: 'Should it remember things for you between visits?',
    help: 'For example your entries, lists, scores or settings.',
    options: ['yes', 'no'],
  },
  {
    id: 'remembers_what',
    kind: 'longtext',
    prompt: 'What should it remember?',
    showIf: a => a.remembers === 'yes',
  },
  {
    id: 'devices',
    kind: 'choice',
    prompt: 'Will you use it on more than one phone or device?',
    options: ['Just this phone', 'More than one device'],
    showIf: a => a.remembers === 'yes',
  },
  {
    id: 'data_sync_detail',
    kind: 'longtext',
    prompt: 'What should stay in step between your devices?',
    help: 'For example "my list should look the same on my phone and tablet".',
    showIf: a => a.remembers === 'yes' && a.devices === 'More than one device',
  },
  {
    id: 'reminders',
    kind: 'choice',
    prompt: 'Should it send you reminders or notifications?',
    options: ['yes', 'no'],
  },
  {
    id: 'reminders_detail',
    kind: 'longtext',
    prompt: 'What should it remind you about, and when?',
    showIf: a => a.reminders === 'yes',
  },
  {
    id: 'look',
    kind: 'longtext',
    prompt: 'How should it look and feel?',
    help: 'Colours, mood, apps you like the look of. Anything goes.',
  },
  {
    id: 'must_haves',
    kind: 'longtext',
    prompt: 'What absolutely must be in it?',
  },
  {
    id: 'nice_to_haves',
    kind: 'longtext',
    prompt: 'What would be nice to have, if there is room?',
  },
  {
    id: 'anything_else',
    kind: 'longtext',
    prompt: 'Anything else you would like us to know?',
  },
];

export function visibleQuestions(a: Answers): Question[] {
  return QUESTIONS.filter(q => !q.showIf || q.showIf(a));
}

/** The answers with those to hidden questions removed (a branch the client later turned off). Keys that are not
 * questions, such as ref_links, are kept. Only these are ever synced or summarised. */
export function visibleAnswers(a: Answers): Answers {
  const shown = new Set(visibleQuestions(a).map(q => q.id));
  const known = new Set(QUESTIONS.map(q => q.id));
  return Object.fromEntries(Object.entries(a).filter(([k]) => shown.has(k) || !known.has(k)));
}
