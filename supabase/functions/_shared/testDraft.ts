import { hashToken } from './tokens.ts';
import { draftToken, hasTokenSecret } from './orderToken.ts';
import { resumeLink } from './orders.ts';
import type { Deps } from './db.ts';

const DAY = 86_400_000;

/**
 * Ready-made test ideas for the owner (Floor Settings, "Test ideas"): each opens the questionnaire with every answer
 * filled in, so a test order skips the typing. The ids are mirrored in apps/floor/src/screens/TestIdeas.tsx (SAMPLES);
 * testDraft.test.ts pins them. One fits the scope cap, one has to be trimmed, one has reminders.
 */
export const SAMPLE_IDEAS: Record<string, Record<string, string>> = {
  plants: {
    purpose: 'Help me keep my houseplants alive. I want to know which plant needs water today and tick it off when I water it.',
    users: 'Just me',
    frequency: 'Once a day',
    main_screen: 'A list of my plants with a photo-style icon each, the ones that need water today at the top, and a big tap to mark one watered.',
    remembers: 'yes',
    remembers_what: 'My plants, how often each one needs water, and when I last watered it.',
    devices: 'Just this phone',
    reminders: 'no',
    look: 'Calm and green, soft rounded cards, a bit like a garden journal.',
    must_haves: 'Add a plant with a name and how many days between waterings. See what needs water today. Mark it watered.',
    nice_to_haves: 'A little history of when each plant was watered.',
    anything_else: 'I have about 15 plants and always forget the ones in the bedroom.',
  },
  chores: {
    purpose: 'A chore chart for our family of five, so the kids can see their jobs, tick them off and earn points for a weekly reward.',
    users: 'Me and my family',
    frequency: 'Many times a day',
    main_screen: "Each person's name with today's chores under it, a tick box next to each chore, and everyone's points for the week at the top.",
    remembers: 'yes',
    remembers_what: 'The chores, who does which on which day, ticks, and points.',
    devices: 'More than one device',
    data_sync_detail: "When my son ticks a chore on his tablet it should show as done on my phone straight away.",
    reminders: 'yes',
    reminders_detail: 'Remind each kid at 4 pm about chores not done yet.',
    look: 'Bright and playful, big buttons the kids can tap, a fun sound when a chore is done.',
    must_haves: 'Separate logins for each kid, a parent view to add chores, points, and a weekly reset on Sunday.',
    nice_to_haves: 'Swap chores between kids, photos as proof, a leaderboard.',
    anything_else: 'Kids are 6, 9 and 12.',
  },
  workout: {
    purpose: 'A simple interval timer for my home workouts: work, rest, repeat, with a clear count of which round I am on.',
    users: 'Just me',
    frequency: 'A few times a week',
    main_screen: 'One huge countdown in the middle, the round number, and start and pause buttons I can hit with a sweaty thumb.',
    remembers: 'yes',
    remembers_what: 'My saved workouts (work time, rest time, rounds) and a log of the ones I finished.',
    devices: 'Just this phone',
    reminders: 'yes',
    reminders_detail: 'A nudge at 7 am on Monday, Wednesday and Friday if I have not worked out yet.',
    look: 'Dark, bold numbers, one strong colour for work and a softer one for rest, like a gym clock.',
    must_haves: 'Set work, rest and rounds. Big countdown. A beep at each change. Save a workout.',
    nice_to_haves: 'A streak count. Spoken "three, two, one".',
    anything_else: '',
  },
};

/**
 * A fresh questionnaire draft holding these answers (and the summary, when there is one), with a 7-day resume link:
 * the link opens the client site with every answer filled in, ready to check and pay. No email on the draft, so no
 * save-for-later or day-5 email goes out. Photos are not copied (they belong to the old draft's folder).
 */
export async function testDraft(deps: Deps, answers: unknown, summary: unknown): Promise<{ link: string; expiresAt: string } | null> {
  const secret = deps.env('ORDER_TOKEN_SECRET');
  if (!hasTokenSecret(secret)) return null;
  const id = crypto.randomUUID();
  const token = await draftToken(secret, id);
  const expiresAt = new Date(deps.now().getTime() + 7 * DAY).toISOString();
  await deps.db.insertDraft({
    id, resume_hash: await hashToken(token), email: null,
    answers: answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {},
    uploads: [], summary: summary && typeof summary === 'object' ? summary : null, plan: null, source: 'floor', expires_at: expiresAt,
  });
  return { link: resumeLink(token), expiresAt };
}
