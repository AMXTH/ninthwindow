/**
 * Pads act on pointerdown for an instant, physical feel. The browser still sends a `click` after the finger lifts,
 * and if the press changed the screen that click lands on whatever is now underneath. `swallowGhostClick()` eats
 * the next click (within 600 ms) once, in the capture phase, before anything else sees it.
 *
 * Pass the point where the finger was (or will be) lifted: then only a click landing near it is eaten, and a click
 * anywhere else means no ghost is coming (for example the hold button removed itself), so the guard stands down and
 * that tap goes through.
 */
let until = 0;
let at: { x: number; y: number } | null = null;
let installed = false;
/** How far a ghost click may land from the release point (px). */
const NEAR = 32;

export function swallowGhostClick(ms = 600, point?: { x: number; y: number }): void {
  until = performance.now() + ms;
  at = point ?? null;
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener(
    'click',
    (e) => {
      if (performance.now() > until) return;
      const p = at;
      until = 0;
      at = null;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > NEAR) return; // a real tap elsewhere
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
}
