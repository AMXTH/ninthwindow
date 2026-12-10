/**
 * The owner's alert kinds and Pushover's built-in sounds, mirrored from supabase/functions/_shared/alerts.ts (the Floor
 * can't import Deno code). alerts.test.ts checks this copy against that file.
 */
export const PUSHOVER_SOUNDS = [
  'pushover', 'bike', 'bugle', 'cashregister', 'classical', 'cosmic', 'falling', 'gamelan', 'incoming', 'intermission', 'magic',
  'mechanical', 'pianobar', 'siren', 'spacealarm', 'tugboat', 'alien', 'climb', 'persistent', 'echo', 'updown', 'vibrate', 'none',
] as const;

/** The kinds the owner can set a sound for (test alerts play the sound of the kind tested). */
export const ALERT_KINDS = ['new_order', 'approved', 'declined', 'brief_due', 'hold_ending', 'hold_lapsed', 'stuck', 'refund_needed',
  'build_ready', 'build_failed', 'build_auto', 'handover_ready'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** Each kind's sound when the owner hasn't picked one (ALERT_STYLE). */
export const DEFAULT_SOUND: Record<AlertKind, string> = {
  new_order: 'cashregister', approved: 'magic', declined: 'gamelan', brief_due: 'climb', hold_ending: 'climb', hold_lapsed: 'climb',
  stuck: 'siren', refund_needed: 'siren', build_ready: 'bugle', build_failed: 'falling', build_auto: 'tugboat',
  handover_ready: 'intermission',
};

/** The kinds in plain words, for Settings. */
export const ALERT_LABEL: Record<AlertKind, string> = {
  new_order: 'New order', approved: 'Approved', declined: 'Declined', brief_due: 'Brief due', hold_ending: 'Hold ending',
  hold_lapsed: 'Hold lapsed', stuck: 'Order stuck', refund_needed: 'Refund needed',
  build_ready: 'Build ready', build_failed: 'Build failed', build_auto: 'Build started', handover_ready: 'Handover ready',
};
