/** "NinthWindow" as one joined word: the weight change does the split (approved in docs/spec/mockups/logos2.html). */
export function Wordmark({ size = 22, className = '' }: { size?: number; className?: string }) {
  return (
    <span className={`nw-wordmark ${className}`.trim()} style={{ fontSize: size }} aria-label="NinthWindow" role="img">
      <b>Ninth</b><span>Window</span>
    </span>
  );
}
