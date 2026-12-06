import { useId } from 'react';

/**
 * The Home cartoon: a small, friendly app factory in black-ink line art, resting on the table with a soft shadow.
 * Geometry from the approved order-page mockup (docs/spec/mockups/mock.html, screen 2): the saw-tooth factory, chimney
 * and puff, belt and rollers, the robot arm holding a brief, and the shipping box. A phone with a mint screen rides the
 * belt slowly and drops into the box; two puffs drift from the chimney. Both stop under reduced motion.
 * Decorative: the slogan beside it says what matters.
 */
export function Factory({ className = '' }: { className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className={`nw-factory ${className}`.trim()} viewBox="0 0 320 196" aria-hidden="true" focusable="false">
      <defs>
        <filter id={`${id}-lift`} x="-10%" y="-10%" width="120%" height="130%">
          <feDropShadow dx="0" dy="5" stdDeviation="5" floodColor="#141518" floodOpacity=".10" />
        </filter>
        <filter id={`${id}-blur`} x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
        <radialGradient id={`${id}-glow`} cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#ffffff" stopOpacity=".95" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* a soft pool of light behind the factory, and the shadow it casts on the table */}
      <circle cx="96" cy="78" r="78" fill={`url(#${id}-glow)`} />
      <ellipse cx="164" cy="176" rx="150" ry="9" fill="#141518" opacity=".13" filter={`url(#${id}-blur)`} />

      <g filter={`url(#${id}-lift)`}>
        {/* factory */}
        <path className="ink paper" d="M18 160V96l34 20V96l34 20V80h40v80z" />
        <path className="ink paper" d="M96 80V50h14v30" />
        <rect className="ink paper" x="32" y="128" width="14" height="12" rx="2" />
        <rect className="ink lit" x="66" y="128" width="14" height="12" rx="2" />
        <rect className="ink paper" x="100" y="96" width="12" height="18" rx="2" />
        <path className="ink" d="M48 160v-10h18v10" />

        {/* belt */}
        <path className="ink" d="M120 166v18M282 166v18" />
        <rect className="ink paper" x="96" y="150" width="210" height="16" rx="8" />
        <g className="ink nw-factory__rollers">
          {[112, 150, 188, 226, 264, 292].map((cx) => <circle key={cx} cx={cx} cy="158" r="3" />)}
        </g>

        {/* robot arm holding the brief */}
        <path className="ink" d="M230 150v-10h16v10" />
        <path className="ink" d="M238 140 222 106l-30-10" />
        <circle className="ink paper" cx="222" cy="106" r="5" />
        <path className="ink" d="M192 96l-8-6M192 96l-6 8" />
        <rect className="ink paper" x="160" y="72" width="26" height="32" rx="3" />
        <path className="ink" d="M166 82h14M166 88h14M166 94h9" strokeWidth="1.6" />

        {/* the shipping box */}
        <path className="ink paper" d="M266 150v-20h28v20z" />
        <path className="ink paper" d="M266 130l6-8h28l-6 8z" />
        <path className="ink paper" d="M294 150l6-8v-20l-6 8z" />
      </g>

      {/* chimney puffs */}
      <g className="nw-factory__puffs">
        <path className="ink" d="M100 40c4-6 12-6 14-2 6-4 14 0 12 6" strokeWidth="1.8" />
        <circle className="ink nw-factory__puff" cx="122" cy="28" r="4" strokeWidth="1.6" />
        <circle className="ink nw-factory__puff nw-factory__puff--2" cx="132" cy="18" r="3" strokeWidth="1.4" />
      </g>

      {/* a phone riding the belt */}
      <g className="nw-factory__rider">
        <rect className="ink paper" x="136" y="116" width="20" height="34" rx="5" />
        <rect x="140" y="122" width="12" height="18" rx="2" fill="var(--acc)" />
        <path className="ink" d="M150 112c-4-6-2-10 2-12M156 112c4-6 2-10-2-12" strokeWidth="1.4" opacity=".45" />
      </g>
    </svg>
  );
}
