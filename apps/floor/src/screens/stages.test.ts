import { expect, test } from 'vitest';
import { contrast, STAGE_STYLE, STAGE_WORDS, STAGES } from './stages.ts';

test('every stage has a style and a word', () => {
  expect(STAGES).toEqual(['submitted', 'brief', 'approved', 'full_build', 'building', 'testing', 'delivered', 'complete', 'declined']);
  for (const s of STAGES) {
    expect(STAGE_STYLE[s].dot).toMatch(/^#[0-9a-f]{6}$/);
    expect(STAGE_WORDS[s]).toBeTruthy();
  }
});

test('pill text passes 4.5:1 on its pill', () => {
  for (const s of STAGES) expect(contrast(STAGE_STYLE[s].ink, STAGE_STYLE[s].pill)).toBeGreaterThanOrEqual(4.5);
});

test('values match the spec', () => {
  expect(STAGE_STYLE.submitted).toEqual({ dot: '#e5534b', pill: '#fde4e1', ink: '#9b2a23' });
  expect(STAGE_STYLE.brief).toEqual({ dot: '#f2a516', pill: '#fff0cc', ink: '#7a5000' });
  expect(STAGE_STYLE.approved).toEqual({ dot: '#2fae6b', pill: '#dcf5e6', ink: '#17663d' });
  expect(STAGE_STYLE.building).toEqual({ dot: '#3b7ddd', pill: '#e0ebfb', ink: '#1f4f99' });
  expect(STAGE_STYLE.testing).toEqual({ dot: '#8a5cd6', pill: '#ece4fa', ink: '#5a3399' });
  expect(STAGE_STYLE.delivered).toEqual({ dot: '#1fa5a5', pill: '#d9f3f2', ink: '#0e6767' });
  expect(STAGE_STYLE.complete).toEqual({ dot: '#3a3d43', pill: '#e4e6ea', ink: '#2a2c30' });
  expect(STAGE_STYLE.declined).toEqual({ dot: '#b4b8bf', pill: '#f0f1f3', ink: '#62666d' });
});

test('full_build: "Full build", grouped after Approved, with its own colour', () => {
  expect(STAGE_WORDS.full_build).toBe('Full build');
  expect(STAGES.indexOf('full_build')).toBe(STAGES.indexOf('approved') + 1);
  const others = STAGES.filter((s) => s !== 'full_build').map((s) => STAGE_STYLE[s].dot);
  expect(others).not.toContain(STAGE_STYLE.full_build.dot);
});
