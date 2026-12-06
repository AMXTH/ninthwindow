import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from './index';

describe('shared', () => {
  it('exports its package name', () => {
    expect(PACKAGE_NAME).toBe('@ninthwindow/shared');
  });
});
