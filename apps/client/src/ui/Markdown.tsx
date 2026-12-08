import type { ReactNode } from 'react';
import type { MdBlock, MdInline } from '@ninthwindow/shared';

/** One run of text; bold and italic wrap it. Always a text node, so a stray `<b>` in the brief stays literal. */
function Inline({ run }: { run: MdInline }) {
  let node: ReactNode = run.text;
  if (run.italic) node = <em>{node}</em>;
  if (run.bold) node = <strong>{node}</strong>;
  return <>{node}</>;
}

const inl = (runs: MdInline[]) => runs.map((r, i) => <Inline key={i} run={r} />);

/** The brief's blocks as h3/h4/h5 (the page's own heading is the h2), p, ul, ol and hr. Text nodes only. */
export function Markdown({ blocks }: { blocks: MdBlock[] }) {
  return (
    <div className="nw-md">
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'h': {
            const H = (['h3', 'h4', 'h5'] as const)[b.level - 1]!;
            return <H key={i}>{inl(b.inl)}</H>;
          }
          case 'p': return <p key={i}>{inl(b.inl)}</p>;
          case 'ul': return <ul key={i}>{b.items.map((it, j) => <li key={j}>{inl(it)}</li>)}</ul>;
          case 'ol': return <ol key={i}>{b.items.map((it, j) => <li key={j}>{inl(it)}</li>)}</ol>;
          case 'hr': return <hr key={i} />;
        }
      })}
    </div>
  );
}
