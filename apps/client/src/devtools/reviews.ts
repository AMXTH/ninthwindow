import data from './reviews.json';

/** Edits Claude finished, waiting for the owner's review. Updated with each build. */
export type ReviewItem = { issue: number; title: string; summary: string; route: string };
export const REVIEWS = data as ReviewItem[];
