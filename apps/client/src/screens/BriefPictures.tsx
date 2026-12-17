/**
 * The brief's pictures (brief mockups): the first shot in a phone frame beside the headline, the rest in a row under
 * "How it works". Nothing when the brief has none (a plain brief). Images lazy-load, carry the screen names as alt text
 * and never push the page sideways (they shrink to their column).
 */
export function BriefPictures({ mockups, headline }: { mockups: { url: string; alt: string }[]; headline?: string | null }) {
  const [hero, ...rest] = mockups;
  if (!hero) return null;
  return (
    <div className="nw-pics" data-testid="brief-pictures">
      <div className="nw-pics__hero">
        <div className="nw-pics__phone">
          <img src={hero.url} alt={hero.alt} width={390} height={844} loading="lazy" decoding="async" />
        </div>
        {headline && <p className="nw-pics__headline">{headline}</p>}
      </div>
      {rest.length > 0 && (
        <>
          <h3 className="nw-pics__label">How it works</h3>
          <ul className="nw-pics__row" style={{ gridTemplateColumns: `repeat(${rest.length}, minmax(0, 1fr))` }}>
            {rest.map((m) => (
              <li key={m.url} className="nw-pics__phone">
                <img src={m.url} alt={m.alt} width={390} height={844} loading="lazy" decoding="async" />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * The quoted bigger version's 2 preview pictures (owner 2026-12-17), on its card right above its button, so the client
 * sees what they would pay for. Nothing unless there are exactly 2.
 */
export function FullPictures({ mockups, kind }: { mockups?: { url: string; alt: string }[]; kind: 'full' | 'recommended' }) {
  if (!mockups || mockups.length !== 2) return null;
  return (
    <div className="nw-pics nw-pics--full" data-testid="full-pictures">
      <h4 className="nw-pics__label">A peek at the {kind} version</h4>
      <ul className="nw-pics__row" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        {mockups.map((m) => (
          <li key={m.url} className="nw-pics__phone">
            <img src={m.url} alt={m.alt} width={390} height={844} loading="lazy" decoding="async" />
          </li>
        ))}
      </ul>
    </div>
  );
}
