import { LineCapStyle, LineJoinStyle, type PDFPage, popGraphicsState, pushGraphicsState, rgb, setLineJoin } from 'npm:pdf-lib@1.17.1';

/**
 * The NinthWindow logo as vector paths, copied from the studio's designed-brief logo (AMXTH/ninthwindow-studio
 * scripts/brief/logo.svg, viewBox 36 26 595 146): the line cube (as apps/client/public/icons/cube-line.svg) and the joined
 * wordmark, "Ninth" (Urbanist 800, #141518) and "Window" (Urbanist 500, #7a7e86), outlined to paths. The same logo the
 * robot draws on pages 1-5, so page 6 matches them.
 */
const VIEW = { x: 36, y: 26, w: 595, h: 146 };
const INK = rgb(0x14 / 255, 0x15 / 255, 0x18 / 255);
const GREY = rgb(0x7a / 255, 0x7e / 255, 0x86 / 255);
const MINT = rgb(0x3c / 255, 0xcf / 255, 0x9a / 255);

const CUBE_FACE = 'M141.8 74.3 158.2 65v67.9l-16.4 9.4z';
const CUBE_LINES = ['M100 30 160 64v70l-60 34-60-34V64z', 'M40 64 100 98 160 64M100 98v70'];
const CUBE_FINS = 'M60 75.3 120 41.3M80 86.7 140 52.7M60 75.3v70M80 86.7v70M120 86.7v70M140 75.3v70';
/** The wordmark sits at translate(212 124) scale(0.714) in the logo's viewBox. */
const WORD = { x: 212, y: 124, scale: 0.714 };
const NINTH = 'M6 0V-70H20.91L48.21 -24.93V-70H62.01V0H47.11L19.8 -45.07V0Z M73 -50H86.8V0H73ZM79.99 -55.73Q76.97 -55.73 74.93 -57.73Q72.88 -59.73 72.88 -62.7Q72.88 -65.63 74.93 -67.65Q76.97 -69.67 79.95 -69.67Q82.87 -69.67 84.9 -67.65Q86.92 -65.63 86.92 -62.7Q86.92 -59.73 84.95 -57.73Q82.97 -55.73 79.99 -55.73Z M143.8 -31.8V0H130V-28.02Q130 -30.63 128.72 -32.77Q127.44 -34.91 125.33 -36.17Q123.21 -37.42 120.59 -37.42Q117.99 -37.42 115.85 -36.17Q113.7 -34.91 112.45 -32.77Q111.19 -30.63 111.19 -28.02V0H97.39L97.35 -50H111.15L111.19 -46.29Q113.71 -48.68 117.07 -50.04Q120.43 -51.4 124.2 -51.4Q129.63 -51.4 134.07 -48.76Q138.51 -46.11 141.15 -41.67Q143.8 -37.24 143.8 -31.8Z M180.01 -36.2H170.99L170.98 0H157.18L157.19 -36.2H150.31V-50H157.19L157.18 -65.7H170.98L170.99 -50H180.01Z M234.45 -31.8V0H220.65V-28.02Q220.65 -30.63 219.37 -32.77Q218.09 -34.91 215.98 -36.17Q213.86 -37.42 211.24 -37.42Q208.64 -37.42 206.5 -36.17Q204.35 -34.91 203.1 -32.77Q201.84 -30.63 201.84 -28.02V0H188.04L188 -75H201.8L201.84 -46.29Q204.36 -48.68 207.72 -50.04Q211.08 -51.4 214.85 -51.4Q220.28 -51.4 224.72 -48.76Q229.16 -46.11 231.8 -41.67Q234.45 -37.24 234.45 -31.8Z';
const WINDOW = 'M258.16 0 240.26 -70H248.92L263.02 -14.77L277.07 -70H284.6L298.7 -14.77L312.76 -70H321.42L303.62 0H293.81L280.84 -50.7L267.89 0Z M325.6 -50H334V0H325.6ZM329.86 -58.13Q327.89 -58.13 326.53 -59.43Q325.18 -60.74 325.18 -62.7Q325.18 -64.65 326.53 -65.96Q327.89 -67.27 329.85 -67.27Q331.76 -67.27 333.11 -65.96Q334.46 -64.65 334.46 -62.7Q334.46 -60.74 333.14 -59.43Q331.82 -58.13 329.86 -58.13Z M388.99 -31.12V0H380.59V-29.24Q380.59 -33.03 378.74 -36.13Q376.88 -39.23 373.79 -41.08Q370.69 -42.92 366.9 -42.92Q363.14 -42.92 360.02 -41.08Q356.9 -39.23 355.06 -36.13Q353.21 -33.03 353.21 -29.24V0H344.81L344.8 -50H353.2L353.21 -43.76Q355.83 -47.27 359.9 -49.33Q363.96 -51.4 368.71 -51.4Q374.32 -51.4 378.92 -48.67Q383.53 -45.94 386.26 -41.34Q388.99 -36.73 388.99 -31.12Z M437.25 -75H445.65V0H437.25V-8.52Q434.7 -4.1 430.41 -1.4Q426.12 1.3 420.3 1.3Q414.85 1.3 410.1 -0.75Q405.35 -2.8 401.73 -6.43Q398.1 -10.05 396.05 -14.8Q394 -19.55 394 -25Q394 -30.45 396.05 -35.22Q398.1 -39.99 401.73 -43.62Q405.35 -47.24 410.1 -49.29Q414.85 -51.34 420.3 -51.34Q426.12 -51.34 430.41 -48.64Q434.7 -45.95 437.25 -41.56ZM420.38 -6.83Q425.33 -6.83 428.96 -9.28Q432.58 -11.72 434.55 -15.86Q436.53 -20.01 436.53 -25Q436.53 -30.12 434.53 -34.24Q432.54 -38.36 428.91 -40.79Q425.29 -43.21 420.38 -43.21Q415.46 -43.21 411.43 -40.77Q407.4 -38.32 405 -34.18Q402.59 -30.03 402.59 -25Q402.59 -19.93 405.04 -15.8Q407.49 -11.68 411.54 -9.25Q415.59 -6.83 420.38 -6.83Z M478.2 1.3Q471.3 1.3 465.62 -2.25Q459.95 -5.8 456.57 -11.78Q453.2 -17.75 453.2 -25Q453.2 -30.5 455.15 -35.28Q457.1 -40.05 460.52 -43.68Q463.95 -47.3 468.5 -49.35Q473.05 -51.4 478.2 -51.4Q485.1 -51.4 490.77 -47.85Q496.45 -44.3 499.82 -38.3Q503.2 -32.3 503.2 -25Q503.2 -19.55 501.25 -14.8Q499.3 -10.05 495.88 -6.43Q492.45 -2.8 487.92 -0.75Q483.4 1.3 478.2 1.3ZM478.2 -7.1Q482.91 -7.1 486.67 -9.58Q490.43 -12.06 492.61 -16.14Q494.8 -20.22 494.8 -25Q494.8 -29.88 492.58 -33.99Q490.36 -38.09 486.6 -40.55Q482.84 -43 478.2 -43Q473.5 -43 469.74 -40.52Q465.98 -38.04 463.79 -33.95Q461.6 -29.87 461.6 -25Q461.6 -19.98 463.86 -15.93Q466.12 -11.87 469.9 -9.49Q473.68 -7.1 478.2 -7.1Z M530.55 0H522.04L505.3 -50H513.52L526.39 -11.83L539.15 -50H547.81L560.58 -11.83L573.36 -50H581.63L564.88 0H556.33L543.4 -38.5Z';

/** The logo's width for a given height (its 595 x 146 viewBox). */
export const logoWidth = (height: number) => (height * VIEW.w) / VIEW.h;

/** Draws the logo with its top-left corner at (x, top), `height` points tall. Returns its width. */
export function drawLogo(page: PDFPage, x: number, top: number, height: number): number {
  const k = height / VIEW.h;
  // a point (sx, sy) of the viewBox lands at (x + (sx - VIEW.x) k, top - (sy - VIEW.y) k); drawSvgPath flips y itself
  const cube = { x: x - VIEW.x * k, y: top + VIEW.y * k, scale: k };
  const word = { x: x + (WORD.x - VIEW.x) * k, y: top - (WORD.y - VIEW.y) * k, scale: WORD.scale * k };
  page.drawSvgPath(CUBE_FACE, { ...cube, color: MINT });
  // round joins and caps, as the SVG's stroke-linejoin / stroke-linecap
  page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
  for (const d of CUBE_LINES) page.drawSvgPath(d, { ...cube, borderColor: INK, borderWidth: 4.5, borderLineCap: LineCapStyle.Round });
  page.drawSvgPath(CUBE_FINS, { ...cube, borderColor: INK, borderWidth: 3.375, borderLineCap: LineCapStyle.Round });
  page.pushOperators(popGraphicsState());
  page.drawSvgPath(NINTH, { ...word, color: INK });
  page.drawSvgPath(WINDOW, { ...word, color: GREY });
  return logoWidth(height);
}
