import type { RefLink } from './refs.ts';

/** Question id → answer. `ref_links` holds the link references (see refs.ts). */
export type Answers = Record<string, string | string[] | RefLink[]>;
