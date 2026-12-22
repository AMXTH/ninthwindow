/** Where the client stopped a full build (path2_jobs.stopped_from, 0038), in a few words; '' when unknown. */
export function path2StoppedAt(from: unknown): string {
  return from === 'in_progress' ? 'mid-build' : from === 'awaiting_second' ? 'at the halfway check'
    : from === 'finishing' ? 'while finishing' : '';
}

/**
 * The owner's order timeline, in plain words. `detail` is the event's detail; only counts and flags are read from it
 * (never a name, email, phone or answer). Unknown kinds return null: the owner app hides them.
 */
export function timelineText(kind: string, detail: Record<string, unknown>): string | null {
  switch (kind) {
    case 'order_created': return 'Order placed';
    case 'hold_placed':
    case 'held': return 'Hold placed on the client\'s card';
    case 'brief_sent': return detail.auto === true ? 'Brief sent by itself' : 'Brief sent';
    case 'brief_updated': {
      if (detail.extra === true) return 'Brief updated (extra)';
      const n = typeof detail.changes === 'number' ? detail.changes : null;
      return n === null ? 'Brief updated' : `Brief changed (${n} of 3)`;
    }
    case 'approved': return 'Client approved the brief; the hold was charged';
    case 'order_declined': return 'Client declined the brief';
    case 'order_closed_by_owner': return 'You closed the order';
    case 'hold_expired': return 'The hold ran out';
    case 'hold_lapsed_notified': return 'Client told the hold has lapsed';
    case 'second_chance_hold': return 'Client is confirming their card again (second chance)';
    case 'hold_confirmed': return 'Client confirmed their card: hold placed';
    case 'hold_released': return 'Hold released';
    case 'brief_only': return 'Brief only: no build';
    case 'release_failed': return 'The hold could not be released yet';
    case 'release_failed_captured': return 'The hold was already charged: refund needed';
    case 'sms_sent': return 'Text sent';
    case 'sms_failed': return 'Text failed to send';
    case 'sms_skipped': return 'Text not sent (no consent or opted out)';
    case 'sms_opt_out_recorded':
    case 'sms_opted_out': return 'Client replied STOP: no more texts';
    case 'contact_revealed': return 'You viewed the contact details';
    case 'stuck_fee_paid': return 'Stuck: the fee is paid but the order never finished';
    case 'stuck_order_email': return 'Stuck: the order email was not sent';
    case 'stuck_hold_orphaned': return 'Stuck: a hold could not be cancelled';
    case 'build_plan_saved': return 'Build plan saved';
    case 'build_started': {
      // 0043: the robot's head start on the full version (a build started at stage full_build)
      const what = detail.head_start === true ? 'Robot head start on the full version'
        : detail.kind === 'sketch' ? 'Preview' : detail.kind === 'mockup' ? 'Mockup' : 'Build';
      const by = detail.by === 'auto' ? 'automatically' : detail.by === 'owner' ? 'by you' : null;
      return by ? `${what} started ${by}` : `${what} started`;
    }
    case 'build_ok': return detail.head_start === true ? 'Robot head start ready: review it, then send the halfway check'
      : 'Build finished: the preview is ready';
    case 'build_failed': return detail.head_start === true ? 'Robot head start failed' : 'Build failed';
    case 'build_stopped': return detail.kind === 'sketch' ? 'Preview stopped' : detail.kind === 'mockup' ? 'Mockup stopped' : 'Build stopped';
    case 'build_dropped': return 'Build dropped: the order moved on';
    // plan 3a-3: Claude's drafts, example briefs, the Clickable preview (a sketch) and its $20
    case 'draft_queued': return detail.redraft === true ? 'Redraft asked' : 'Claude is drafting the brief';
    case 'draft_started': return 'Claude started the draft';
    case 'draft_ready': return 'Draft brief ready';
    case 'draft_failed': return 'Draft failed';
    case 'draft_retry': return 'Draft tried again';
    case 'brief_example': return detail.on === true ? 'Brief marked as an example' : 'Brief no longer an example';
    case 'sketch_ok': return 'Preview ready';
    case 'sketch_failed': return 'Preview failed';
    // brief mockups (plan 2026-12-16-brief-mockups): the robot's still screens for the designed brief
    case 'mockup_ok': return 'Mockup ready';
    case 'mockup_failed': return 'Mockup failed';
    case 'preview_refund': return detail.state === 'refunded' ? 'Preview $20 refunded' : 'Sent without the preview: $20 refund owed';
    // Plan 4a: the full (Path 2) build
    case 'path2_offered': return 'Full-version quote sent with the brief';
    case 'path2_cancelled': return detail.by === 'owner' ? 'You cancelled the full build' : 'Full-version quote withdrawn';
    case 'full_chosen': return detail.state === 'queued' ? 'Client chose the full version: queued' : 'Client chose the full version';
    case 'path2_started': return 'Full build started: first half asked for';
    case 'path2_first_paid': return 'First half paid';
    case 'path2_ready': return 'Full build ready: second half asked for'; // before the halfway check (0038)
    case 'path2_halfway': return 'Halfway check sent: second half asked for';
    case 'path2_stopped': {
      const at = path2StoppedAt(detail.from);
      return `Client stopped the build${at ? ` ${at}` : ''}: send them what's built so far`;
    }
    case 'path2_second_paid': return 'Second half paid: finish the build';
    case 'path2_delivered': return 'Finished app delivered';
    case 'path2_amount_mismatch': return 'A full-build payment had the wrong amount: needs a look';
    case 'path2_paid_unexpected': return 'A full-build payment was not expected: refund needed';
    // the 90-day clean-up (0045)
    case 'client_data_deleted': return detail.by === 'request' ? 'Answers, brief, photos and notes deleted (the client asked)'
      : 'Answers, brief, photos and notes deleted (90 days after the end)';
    // the Client data screen (0046)
    case 'client_erased': return "Client's name and contact details deleted (they asked)";
    case 'client_corrected': return 'Client details corrected';
    case 'client_exported': return "Copy of the client's data downloaded";
    default:
      if (kind.startsWith('sms_')) return 'Text update';
      if (kind.startsWith('stuck_')) return 'Stuck: needs a look';
      return null;
  }
}
