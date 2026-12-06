type Props = { step: number; total: number; label?: string };

/** Recessed track that fills in ink as the client moves through the questions. */
export function Progress({ step, total, label = 'Progress' }: Props) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (step / total) * 100)) : 0;
  return (
    <div
      className="nw-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={step}
      aria-valuetext={`Step ${step} of ${total}`}
    >
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}
