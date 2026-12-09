import { assertEquals } from 'jsr:@std/assert@1';
import { timelineText } from './timeline.ts';

Deno.test('timelineText: the brief changes in words', () => {
  assertEquals(timelineText('brief_sent', {}), 'Brief sent');
  assertEquals(timelineText('brief_updated', { changes: 2, extra: false }), 'Brief changed (2 of 3)');
  assertEquals(timelineText('brief_updated', { changes: 3, extra: true }), 'Brief updated (extra)');
});

Deno.test('timelineText: covers the listed kinds with plain words', () => {
  for (const k of ['order_created', 'hold_placed', 'held', 'approved', 'order_declined', 'order_closed_by_owner', 'hold_expired',
    'hold_lapsed_notified', 'brief_only', 'sms_sent', 'sms_failed', 'sms_skipped', 'sms_opt_out_recorded', 'sms_something_new',
    'contact_revealed', 'stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned', 'stuck_something_new']) {
    const t = timelineText(k, {});
    assertEquals(typeof t, 'string', k);
    assertEquals(/[_]/.test(t!), false, `${k}: no raw kind in the words`);
  }
});

Deno.test('timelineText: the second chance (spec §13) in words', () => {
  assertEquals(timelineText('hold_lapsed_notified', {}), 'Client told the hold has lapsed');
  assertEquals(timelineText('second_chance_hold', {}), 'Client is confirming their card again (second chance)');
  assertEquals(timelineText('hold_confirmed', {}), 'Client confirmed their card: hold placed');
  assertEquals(timelineText('brief_only', {}), 'Brief only: no build');
});

Deno.test('timelineText: unknown kinds are hidden (null)', () => {
  for (const k of ['capture_started', 'owner_alert_added', 'email_order_received', 'nope', '']) assertEquals(timelineText(k, {}), null, k);
});

Deno.test('timelineText: the build robot in plain words', () => {
  assertEquals(timelineText('build_plan_saved', { length: 40 }), 'Build plan saved');
  assertEquals(timelineText('build_started', { build: 1, kind: 'build', by: 'auto' }), 'Build started automatically');
  assertEquals(timelineText('build_started', { build: 1, kind: 'build', by: 'owner' }), 'Build started by you');
  assertEquals(timelineText('build_started', {}), 'Build started');
  assertEquals(timelineText('build_ok', { preview_url: 'https://x.test' }), 'Build finished: the preview is ready');
  assertEquals(timelineText('build_failed', { summary: 'failed in job: verify' }), 'Build failed');
  assertEquals(timelineText('build_stopped', {}), 'Build stopped');
});
