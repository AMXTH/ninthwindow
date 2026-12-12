import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Sheet } from './Sheet.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Sheet', () => {
  it('Escape closes a lone sheet', () => {
    const onClose = vi.fn();
    act(() => root.render(<Sheet title="A" onClose={onClose}><button>x</button></Sheet>));
    act(() => { dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('with two sheets stacked, Escape closes only the top one', () => {
    const under = vi.fn();
    const over = vi.fn();
    act(() => root.render(<><Sheet title="Under" onClose={under}><button>x</button></Sheet><Sheet title="Over" onClose={over}><button>y</button></Sheet></>));
    act(() => { dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect([under.mock.calls.length, over.mock.calls.length]).toEqual([0, 1]);
  });
});
