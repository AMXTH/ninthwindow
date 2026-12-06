import { afterEach, describe, expect, it } from 'vitest';
import { swallowGhostClick } from './press.ts';

const clicks: string[] = [];
const target = document.createElement('button');
target.addEventListener('click', () => clicks.push('click'));
document.body.append(target);
const click = (x: number, y: number) =>
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }));

afterEach(() => { clicks.length = 0; click(-9999, -9999); clicks.length = 0; });

describe('swallowGhostClick', () => {
  it('eats the click that lands where the press was released', () => {
    swallowGhostClick(600, { x: 100, y: 200 });
    click(104, 198);
    expect(clicks).toEqual([]);
    click(104, 198); // once only
    expect(clicks).toEqual(['click']);
  });

  it('lets a tap somewhere else through and stands down (the press that unmounted its own key)', () => {
    swallowGhostClick(600, { x: 100, y: 200 });
    click(300, 600);
    expect(clicks).toEqual(['click']);
    click(100, 200);
    expect(clicks).toEqual(['click', 'click']);
  });

  it('without a point, eats the next click wherever it lands', () => {
    swallowGhostClick();
    click(300, 600);
    expect(clicks).toEqual([]);
  });
});
