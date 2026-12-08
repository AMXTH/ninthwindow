import { beforeEach, describe, expect, it } from 'vitest';
import { devKeys, notesStore, type Note } from './store.ts';
import { ratingsStore } from './ratings.ts';

const note = (id: string): Note => ({ id, text: 'x', tag: 'bug', at: 1, context: { route: '#floor', ua: 'ua', viewport: '1x1' } });

describe('Dev tools storage per app', () => {
  beforeEach(() => localStorage.clear());

  it("the client's /dev/ build keeps its original keys, so notes already on the phone survive", () => {
    expect(devKeys()).toEqual({ notes: 'nw.notes.v1', ratings: 'nw.ratings.v1', reviews: 'nw.reviews.v1' });
  });

  it('another app gets its own keys', () => {
    expect(devKeys('floor')).toEqual({ notes: 'nw.floor.notes.v1', ratings: 'nw.floor.ratings.v1', reviews: 'nw.floor.reviews.v1' });
  });

  it("a note queued in one app's store is not in the other's", () => {
    const client = notesStore(devKeys().notes);
    const floor = notesStore(devKeys('floor').notes);
    expect(notesStore(devKeys().notes)).toBe(client); // one store per key
    floor.getState().add(note('floor-1'));
    expect(floor.getState().notes.map((n) => n.id)).toEqual(['floor-1']);
    expect(client.getState().notes).toEqual([]);
    expect(localStorage.getItem('nw.notes.v1') ?? '').not.toContain('floor-1');
    expect(localStorage.getItem('nw.floor.notes.v1')).toContain('floor-1');
  });

  it('ratings are kept apart the same way', () => {
    ratingsStore(devKeys('floor').ratings).getState().add({ id: 'r1', gadget: 'floor', by: '', at: 1, scores: { fun: 3 }, comment: '' });
    expect(ratingsStore(devKeys().ratings).getState().ratings).toEqual([]);
  });
});
