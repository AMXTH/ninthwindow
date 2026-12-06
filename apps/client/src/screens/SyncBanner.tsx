import { useSync } from '../sync.ts';

/** A calm note under the header while answers are only on this phone. */
export function SyncBanner() {
  const status = useSync((s) => s.status);
  return (
    <div className="nw-syncslot" role="status">
      {status !== 'ok' && (
        <p className="nw-banner">
          <span className="nw-led nw-led--amber" aria-hidden="true" />
          {status === 'offline' ? "Saved on this phone — we'll sync when you're back" : "Saved on this phone — we'll try again on your next step"}
        </p>
      )}
    </div>
  );
}
