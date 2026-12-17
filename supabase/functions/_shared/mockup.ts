/** The robot's mockup (plan 2026-12-16-brief-mockups): the colours and type it used for the designed brief. */

/** The system font stacks a mockup may use (no web fonts: the app is phone-only with no outside fonts). */
export const MOCKUP_FONTS = ['system-sans', 'system-serif', 'system-rounded', 'system-mono'] as const;
export type MockupFont = typeof MOCKUP_FONTS[number];

/** The colours (each `#rrggbb`) and font the robot reports for the designed brief and page 6. */
export interface MockupTheme { bg: string; surface: string; text: string; muted: string; accent: string; font: MockupFont }

const COLOUR_KEYS = ['bg', 'surface', 'text', 'muted', 'accent'] as const;
const THEME_KEYS = [...COLOUR_KEYS, 'font'].sort().join(',');
const HEX = /^#[0-9a-fA-F]{6}$/;

/** The robot's reported theme, checked: exactly the six keys, each colour `#` and 6 hex digits, the font one of the four.
 * A fresh object, or null when anything is off. */
export function checkTheme(v: unknown): MockupTheme | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== THEME_KEYS) return null;
  for (const k of COLOUR_KEYS) {
    const c = o[k];
    if (typeof c !== 'string' || !HEX.test(c)) return null;
  }
  if (typeof o.font !== 'string' || !(MOCKUP_FONTS as readonly string[]).includes(o.font)) return null;
  return {
    bg: o.bg as string, surface: o.surface as string, text: o.text as string, muted: o.muted as string, accent: o.accent as string,
    font: o.font as MockupFont,
  };
}

/** A mockup run's storage paths in `brief-mockups` (studio-order hands out upload URLs for them, studio-report accepts
 * exactly these): the robot's PDF and one shot per screen, in screen order, under `<orderId>/d<draftId>-b<buildId>/`;
 * `full` the quoted bigger version's 2 preview shots (full-1.png, full-2.png), stored after the screens' shots. */
export function mockupPaths(orderId: string, draftId: number, buildId: number, screens: number): { pdf: string; shots: string[]; full: string[] } {
  const prefix = `${orderId.toLowerCase()}/d${draftId}-b${buildId}`;
  return {
    pdf: `${prefix}/brief.pdf`, shots: Array.from({ length: screens }, (_, i) => `${prefix}/shot-${i + 1}.png`),
    full: [1, 2].map((i) => `${prefix}/full-${i}.png`),
  };
}

/** A stored shot of the bigger version (full-1.png, full-2.png), as opposed to one of the brief's own screens. */
export const isFullShot = (path: string) => /\/full-[12]\.png$/.test(path);
/** A list of stored shots split into the brief's own screens and the bigger version's 2. */
export const splitShots = (paths: readonly string[]) => ({ own: paths.filter((p) => !isFullShot(p)), full: paths.filter(isFullShot) });
