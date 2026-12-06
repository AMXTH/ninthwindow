import { Key, type KeyProps } from './Key.tsx';

/** The big rounded key at the foot of a screen: "Begin", "Looks right", "Continue to secure payment". */
export function Pill({ wide, className = '', ...rest }: KeyProps & { wide?: boolean }) {
  return <Key {...rest} className={`nw-pill${wide ? ' nw-pill--wide' : ''} ${className}`.trim()} />;
}
