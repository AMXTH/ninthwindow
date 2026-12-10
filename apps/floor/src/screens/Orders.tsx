import { useState } from 'react';
import { Key } from '@nw/ui/Key.tsx';
import { PLAN_NAME, type PlanId } from '@ninthwindow/shared';
import type { OrderRow } from '../api.ts';
import { Chevron, hoursUntil, Loading, PAYMENT_WORDS, shortDate, StagePill, useOwner } from './parts.tsx';

const FILTERS = [
  { label: 'All', stage: undefined },
  { label: 'New', stage: 'submitted' },
  { label: 'Brief', stage: 'brief' },
  { label: 'Approved', stage: 'approved' },
  { label: 'Declined', stage: 'declined' },
] as const;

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
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>(FILTERS[0]);
  const list = useOwner<{ orders?: OrderRow[] }>('owner-order', filter.stage ? { list: true, stage: filter.stage } : { list: true }, filter.label);
  const orders = list.data?.orders ?? [];

  return (
    <section className="nw-screen">
      <h1 className="fl-title">Orders</h1>
      <div className="fl-filter" role="group" aria-label="Stage">
        {FILTERS.map((f) => (
          <Key key={f.label} tone={f === filter ? 'dark' : 'light'} aria-pressed={f === filter} onPress={() => setFilter(f)}>{f.label}</Key>
        ))}
      </div>
      <Loading error={list.error} loading={list.loading} />
      {!list.loading && !list.error && orders.length === 0 && <p className="nw-sm">No orders here.</p>}
      <ul className="fl-orders" aria-label="Orders" aria-busy={list.loading}>
        {orders.map((o) => {
          const due = deadline(o.nextDeadline);
          return (
            <li key={o.id}>
              <a className="nw-card fl-orderrow" href={`#order-${o.id}`}>
                <span className="nw-grow fl-need__text">
                  <b>#{o.number} · {o.firstName || 'Client'}</b>
                  <span className="nw-sm">
                    {PLAN_NAME[o.plan as PlanId] ?? o.plan}
                    {o.paymentState ? ` · ${PAYMENT_WORDS[o.paymentState] ?? o.paymentState}` : ''}
                  </span>
                  <StagePill stage={o.stage} />
                  {due && <span className="fl-due">{due}</span>}
                </span>
                <Chevron />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
