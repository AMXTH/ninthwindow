import type { Stage } from '../api.ts';

/** The five lights under the belt, in order. */
export const BELT_STAGES = ['Submitted', 'Brief', 'Building', 'Testing', 'Delivered'] as const;

/** Which light an order stage reaches. A declined order stops at Brief; a stage this build does not know shows Submitted. */
export function beltIndex(stage: Stage | (string & {})): number {
  switch (stage) {
    case 'submitted': return 0;
    case 'brief': case 'declined': return 1;
    case 'approved': case 'building': return 2;
    case 'testing': return 3;
    case 'delivered': case 'complete': return 4;
    default: return 0;
  }
}

/**
 * The factory line from the approved order-page mockup (docs/spec/mockups/mock.html, screen 2), drawn in ink,
 * with five stage lights. Lights up to the current stage glow mint; the wire up to it is ink.
 * A declined order is a quiet belt: the line stops at Brief, its lights go out to a dark ink (no glow, no pulse),
 * the rest of the line is dashed and faded, and the label reads Declined.
 */
export function Belt({ stage }: { stage: Stage | (string & {}) }) {
  const now = beltIndex(stage);
  const quiet = stage === 'declined';
  const label = quiet ? 'Order progress: declined after the brief' : `Order progress: ${BELT_STAGES[now]}, step ${now + 1} of 5`;
  return (
    <div className="nw-card nw-belt" role="img" aria-label={label} data-quiet={quiet || undefined}>
      <svg className="nw-belt__art" viewBox="0 0 320 170" aria-hidden="true">
        {/* factory */}
        <path className="ink" d="M18 118V62l34 20V62l34 20V48h40v70" />
        <path className="ink" d="M96 48V22h14v26" />
        <path className="ink" d="M100 14c4-6 12-6 14-2 6-4 14 0 12 6" strokeWidth="1.8" />
        <rect className="ink" x="32" y="94" width="14" height="12" rx="2" />
        <rect className="ink" x="66" y="94" width="14" height="12" rx="2" />
        {/* belt */}
        <rect className="ink" x="96" y="126" width="210" height="16" rx="8" />
        <g className="ink">
          {[112, 150, 188, 226, 264, 292].map((cx) => <circle key={cx} cx={cx} cy="134" r="3" />)}
        </g>
        <path className="ink" d="M120 142v18M282 142v18" />
        {/* robot arm holding the brief */}
        <path className="ink" d="M230 126v-10h16v10" />
        <path className="ink" d="M238 116 222 82l-30-10" />
        <circle className="ink" cx="222" cy="82" r="5" />
        <path className="ink" d="M192 72l-8-6M192 72l-6 8" />
        <rect className="ink" x="160" y="50" width="26" height="32" rx="3" style={{ fill: '#fff' }} />
        <path className="ink" d="M166 60h14M166 66h14M166 72h9" strokeWidth="1.6" />
        {/* phone on the belt */}
        <rect className="ink" x="136" y="92" width="20" height="34" rx="5" style={{ fill: '#fff' }} />
        <rect className="nw-belt__lit" x="140" y="98" width="12" height="18" rx="2" fill="#3ccf9a" />
        {/* box at the end */}
        <path className="ink" d="M266 126v-20h28v20M266 106l6-8h28l-6 8M294 126l6-8v-20" />
        <path className="ink" d="M150 88c-4-6-2-10 2-12M156 88c4-6 2-10-2-12" strokeWidth="1.4" opacity=".5" />
      </svg>
      <div className="nw-belt__lights" aria-hidden="true">
        {BELT_STAGES.map((s, i) => (
          <span key={s} style={{ display: 'contents' }}>
            {i > 0 && <span className={`nw-belt__wire${i <= now ? ' nw-belt__wire--on' : ''}`} />}
            <span className={`nw-led${i <= now ? ' nw-led--on' : ''}${i === now ? ' nw-belt__now' : ''}`} />
          </span>
        ))}
      </div>
      <div className="nw-belt__labels" aria-hidden="true">
        {BELT_STAGES.map((s, i) => (i === now ? <b key={s}>{quiet ? 'Declined' : s}</b> : <span key={s}>{s}</span>))}
      </div>
    </div>
  );
}
