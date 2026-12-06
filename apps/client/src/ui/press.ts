/**
 * Pads act on pointerdown for an instant, physical feel. The browser still sends a `click` after the finger lifts,
 * and if the press changed the screen that click lands on whatever is now underneath. `swallowGhostClick()` eats
 * the next click (within 600 ms) once, in the capture phase, before anything else sees it.
 */
let until = 0;
let installed = false;

export function swallowGhostClick(ms = 600): void {
  until = performance.now() + ms;
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener(
    'click',
    (e) => {
      if (performance.now() > until) return;
      until = 0;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
}
