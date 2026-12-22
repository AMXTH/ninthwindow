import { useMemo } from 'react';
import { PLAN_NAME, type PlanId } from '@ninthwindow/shared';
import type { OrderRow, Stage } from '../api.ts';
import { go, useRoute } from '../router.ts';
import { StageFilter } from './StageFilter.tsx';
import { briefOverdue, Chevron, hoursUntil, Loading, PAYMENT_WORDS, roundBadge, shortDate, StagePill, useOwner } from './parts.tsx';

function deadline(d: OrderRow['nextDeadline']): string | null {
  if (!d?.at) return null;
  if (d.kind === 'brief_due') {
    const h = hoursUntil(d.at);
    return h > 0 ? `Brief due in ${h} h` : 'Brief overdue';
  }
  return `Hold ends ${shortDate(d.at)}`;
}

/** Every order, newest first (at most 200), filtered by stage. A working list: each row opens its order. */
export function Orders() {
  const route = useRoute();
  const stage = route.name === 'orders' ? (route.stage ?? null) : null;
  // the whole list once; the stage filter and its counts are worked out here
  const list = useOwner<{ orders?: OrderRow[] }>('owner-order', { list: true }, 'all');
  const rows = list.data?.orders;
  const all = rows ?? [];
  // counts cover the newest 200 orders (owner-order's cap); no list yet means no counts, so the filter shows a dash
  const counts = useMemo(() => {
    if (!rows) return undefined;
    const c: Partial<Record<Stage, number>> = {};
    for (const o of rows) c[o.stage] = (c[o.stage] ?? 0) + 1;
    return c;
  }, [rows]);
  const orders = stage ? all.filter((o) => o.stage === stage) : all;

  return (
    <section className="nw-screen">
      <h1 className="fl-title">Orders</h1>
      <StageFilter value={stage} counts={counts} onPick={(s) => go(s ? { name: 'orders', stage: s } : { name: 'orders' }, { replace: true })} />
      <Loading error={list.error} loading={list.loading} />
      {!list.loading && !list.error && orders.length === 0 && <p className="nw-sm">No orders here.</p>}
      <ul className="fl-orders" aria-label="Orders" aria-busy={list.loading}>
        {orders.map((o) => {
          const due = deadline(o.nextDeadline);
          const late = briefOverdue(o.nextDeadline);
          return (
            <li key={o.id}>
              <a className={`nw-card fl-orderrow${late ? ' fl-overdue' : ''}`} href={`#order-${o.id}`}>
                <span className="nw-grow fl-need__text">
                  <b>#{o.number} · {o.firstName || 'Client'}</b>
                  <span className="nw-sm">
                    {PLAN_NAME[o.plan as PlanId] ?? o.plan}
                    {o.paymentState ? ` · ${PAYMENT_WORDS[o.paymentState] ?? o.paymentState}` : ''}
                  </span>
                  <StagePill stage={o.stage} />
                  {o.round && <span className="nw-sm fl-roundbadge">{o.closing && o.round.status === 'testing'
                    ? `Round ${o.round.number} · deliver to finish` : roundBadge(o.round.number, o.round.status)}</span>}
                  {due && <span className="fl-due">{due}</span>}
                </span>
                <Chevron />
              </a>
            </li>
          );
        })}
      </ul>
      <a className="fl-link" href="#clients">Client data: find, copy, correct or delete</a>
    </section>
  );
}
