import { forwardRef, type ButtonHTMLAttributes, type PointerEvent, type MouseEvent } from 'react';
import { swallowGhostClick } from './press.ts';

export type Tone = 'light' | 'dark' | 'mint' | 'flag';

export type KeyProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  tone?: Tone;
  /** The key's action. Fires on pointerdown (instant, like a real key) or on keyboard activation. */
  onPress?: () => void;
  /**
   * 'down' (default) acts on pointerdown and swallows the ghost click that follows.
   * Use 'click' for keys inside a scrolling list, where a press may be the start of a scroll.
   */
  act?: 'down' | 'click';
  /** Accessible name, for keys that show only an icon. */
  label?: string;
  /** Held down, for latching keys (a toggle that stays in). */
  down?: boolean;
};

/** A soft rubber key lit from the upper left. Light, dark (main action), mint (on/selected) or flag (needs a look). */
export const Key = forwardRef<HTMLButtonElement, KeyProps>(function Key({ tone = 'light', onPress, act = 'down', label, down, className = '', disabled, children, ...rest }, ref) {
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    rest.onPointerDown?.(e);
    if (act !== 'down' || !onPress || disabled || e.button !== 0) return;
    swallowGhostClick(600, { x: e.clientX, y: e.clientY });
    onPress();
  };
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (!onPress || disabled) return;
    // keyboard (Enter/Space) clicks have detail 0; pointer clicks were handled on pointerdown
    if (act === 'click' || e.detail === 0) onPress();
  };
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={`nw-key${tone === 'light' ? '' : ` nw-key--${tone}`} ${className}`.trim()}
      aria-label={label ?? rest['aria-label']}
      aria-pressed={down ?? rest['aria-pressed']}
      data-down={down || undefined}
      disabled={disabled}
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      {children}
    </button>
  );
});
