import type { HTMLAttributes } from 'react';

type Props = HTMLAttributes<HTMLDivElement> & {
  /** 'ink' is the dark card; 'flag' and 'mint' ring the card in that colour (needs a look / ready). */
  tone?: 'white' | 'ink' | 'flag' | 'mint';
};

/** A white pad resting on the table with a soft contact shadow and a long faint one. */
export function Card({ tone = 'white', className = '', ...rest }: Props) {
  return <div {...rest} className={`nw-card${tone === 'white' ? '' : ` nw-card--${tone}`} ${className}`.trim()} />;
}
