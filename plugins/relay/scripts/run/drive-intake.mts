// Reading a body's writers through the tracker port, for the intake rule to judge (rules/intake.mts). This module
// asks the tracker and hands the facts over; it decides nothing. A read the tracker refuses throws with its own
// reason, and the caller stops the drive on it.
import { repositories } from '../resolver.mts';
import type { Tracker } from '../ports.mts';
import type { Body, Writer } from './rules/intake.mts';

/** A tracker's writers reader: a user's access to the same repositories of the same ticket is asked once. */
export function writersOf(tracker: Tracker) {
  const asked = new Map<string, Promise<boolean>>();
  return async function bodyOf(id: string, body: string): Promise<Body> {
    const home = tracker.place(id)?.repo ?? null;
    const repos = repositories(home, body);
    const writers = await Promise.all((await tracker.actors(id)).map(async (actor): Promise<Writer> => {
      if (actor.kind !== 'user') return { ...actor, mayWrite: false };
      const key = [tracker.place(id) ? '' : id, actor.id, ...repos].join('\0');
      if (!asked.has(key)) asked.set(key, tracker.mayWrite(id, actor.id, repos));
      return { ...actor, mayWrite: await asked.get(key)! };
    }));
    return { id, writers };
  };
}
