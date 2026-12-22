import { assertEquals } from 'jsr:@std/assert@1';
import { timelineText } from './timeline.ts';

Deno.test('timelineText: the brief changes in words', () => {
  assertEquals(timelineText('brief_sent', {}), 'Brief sent');
  assertEquals(timelineText('brief_sent', { auto: true }), 'Brief sent by itself');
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

Deno.test('timelineText (3a-3): drafts, examples, the preview refund and sketches in plain words', () => {
  assertEquals(timelineText('draft_queued', { n: 1, redraft: false }), 'Claude is drafting the brief');
  assertEquals(timelineText('draft_queued', { n: 2, redraft: true }), 'Redraft asked');
  assertEquals(timelineText('draft_started', {}), 'Claude started the draft');
  assertEquals(timelineText('draft_ready', {}), 'Draft brief ready');
  assertEquals(timelineText('draft_failed', { error: 'claude_timeout' }), 'Draft failed');
  assertEquals(timelineText('draft_retry', {}), 'Draft tried again');
  assertEquals(timelineText('brief_example', { on: true }), 'Brief marked as an example');
  assertEquals(timelineText('brief_example', { on: false }), 'Brief no longer an example');
  assertEquals(timelineText('preview_refund', { state: 'owed' }), 'Sent without the preview: $20 refund owed');
  assertEquals(timelineText('preview_refund', { state: 'refunded' }), 'Preview $20 refunded');
  assertEquals(timelineText('sketch_ok', { preview_url: 'https://x.test' }), 'Preview ready');
  assertEquals(timelineText('sketch_failed', { summary: 'boom' }), 'Preview failed');
  assertEquals(timelineText('build_started', { kind: 'sketch', by: 'owner' }), 'Preview started by you');
  assertEquals(timelineText('build_stopped', { kind: 'sketch' }), 'Preview stopped');
  assertEquals(timelineText('build_dropped', {}), 'Build dropped: the order moved on');
});

Deno.test('timelineText (brief mockups): a mockup run in plain words', () => {
  assertEquals(timelineText('mockup_ok', { build: 3, draft: 2, shots: 3 }), 'Mockup ready');
  assertEquals(timelineText('mockup_failed', { build: 3, draft: 2, summary: 'bad_mockup' }), 'Mockup failed');
  assertEquals(timelineText('build_started', { kind: 'mockup', by: 'auto' }), 'Mockup started automatically');
  assertEquals(timelineText('build_started', { kind: 'mockup', by: 'owner' }), 'Mockup started by you');
  assertEquals(timelineText('build_stopped', { kind: 'mockup' }), 'Mockup stopped');
  assertEquals(timelineText('build_started', { kind: 'build', by: 'owner' }), 'Build started by you');
});

Deno.test('timelineText: the halfway check, the client\'s stop (with where they stopped) and the finished app (0038)', () => {
  assertEquals(timelineText('path2_halfway', { job: 1 }), 'Halfway check sent: second half asked for');
  assertEquals(timelineText('path2_stopped', { job: 1, by: 'client', from: 'in_progress' }),
    "Client stopped the build mid-build: send them what's built so far");
  assertEquals(timelineText('path2_stopped', { job: 1, by: 'client', from: 'awaiting_second' }),
    "Client stopped the build at the halfway check: send them what's built so far");
  assertEquals(timelineText('path2_stopped', { job: 1, by: 'client', from: 'finishing' }),
    "Client stopped the build while finishing: send them what's built so far");
  assertEquals(timelineText('path2_stopped', { job: 1, by: 'client' }), "Client stopped the build: send them what's built so far");
  assertEquals(timelineText('path2_second_paid', { job: 1 }), 'Second half paid: finish the build');
  assertEquals(timelineText('path2_delivered', { job: 1 }), 'Finished app delivered');
  // an older event from before the halfway check still reads
  assertEquals(timelineText('path2_ready', { job: 1 }), 'Full build ready: second half asked for');
});

Deno.test('timeline: the robot\'s head start on the full version (0043) says so', () => {
  assertEquals(timelineText('build_started', { kind: 'build', by: 'auto', head_start: true }), 'Robot head start on the full version started automatically');
  assertEquals(timelineText('build_started', { kind: 'build', by: 'owner', head_start: true }), 'Robot head start on the full version started by you');
  assertEquals(timelineText('build_ok', { head_start: true }), 'Robot head start ready: review it, then send the halfway check');
  assertEquals(timelineText('build_failed', { head_start: true }), 'Robot head start failed');
  assertEquals(timelineText('build_failed', {}), 'Build failed');
});

Deno.test('timelineText: the 90-day clean-up in words', () => {
  assertEquals(timelineText('client_data_deleted', { briefs: 1, drafts: 2, notes: 3 }), 'Answers, brief, photos and notes deleted (90 days after the end)');
});

Deno.test('timelineText: the Client data screen in words', () => {
  assertEquals(timelineText('client_data_deleted', { by: 'request' }), 'Answers, brief, photos and notes deleted (the client asked)');
  assertEquals(timelineText('client_erased', {}), "Client's name and contact details deleted (they asked)");
  assertEquals(timelineText('client_corrected', { fields: ['email'] }), 'Client details corrected');
  assertEquals(timelineText('client_exported', {}), "Copy of the client's data downloaded");
});
