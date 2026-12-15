import type { Stage } from '../api.ts';

/** Every order stage, in the order an order moves through them. */
export const STAGES: readonly Stage[] = ['submitted', 'brief', 'approved', 'full_build', 'building', 'testing', 'delivered', 'complete', 'declined'];

/** A stage in plain words. */
export const STAGE_WORDS: Record<string, string> = {
  submitted: 'New', brief: 'Brief', approved: 'Approved', full_build: 'Full build', building: 'Building', testing: 'Testing', delivered: 'Delivered',
  complete: 'Complete', declined: 'Declined',
};

/** Dot, pill background and pill text for each stage. A colour never appears without its stage word. */
export const STAGE_STYLE: Record<Stage, { dot: string; pill: string; ink: string }> = {
  submitted: { dot: '#e5534b', pill: '#fde4e1', ink: '#9b2a23' },
  brief: { dot: '#f2a516', pill: '#fff0cc', ink: '#7a5000' },
  approved: { dot: '#2fae6b', pill: '#dcf5e6', ink: '#17663d' },
  full_build: { dot: '#d6488f', pill: '#fbe3ef', ink: '#8f1f58' },
  building: { dot: '#3b7ddd', pill: '#e0ebfb', ink: '#1f4f99' },
  testing: { dot: '#8a5cd6', pill: '#ece4fa', ink: '#5a3399' },
  delivered: { dot: '#1fa5a5', pill: '#d9f3f2', ink: '#0e6767' },
  complete: { dot: '#3a3d43', pill: '#e4e6ea', ink: '#2a2c30' },
  declined: { dot: '#b4b8bf', pill: '#f0f1f3', ink: '#62666d' },
};

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
/** WCAG contrast ratio between two #rrggbb colours. */
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
