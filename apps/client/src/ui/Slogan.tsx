/**
 * The owner's slogan, always on two lines: "Your app." above "Your way.". The break is two block spans, not wrapping,
 * so it holds at every width; the space between them keeps it one phrase for screen readers.
 */
export function Slogan({ className = '' }: { className?: string }) {
  return (
    <h1 className={`nw-slogan ${className}`.trim()} tabIndex={-1}>
      <span>Your app.</span> <span>Your way.</span>
    </h1>
  );
}
