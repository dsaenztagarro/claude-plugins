// How the run publishes, from what the gate proved of every repository's HEAD.
//
//   ready    the gate ran on HEAD and is green
//   draft    the gate ran on HEAD, is red, and has no fix round left for it:
//            publish as a draft, each red step named under Still open
//   wait     the gate has not run on HEAD, or a round can still fix its red
//
// A live line red by its change counts as the gate's red does: it waits while
// a fix round may still mend it. One red once its rounds are spent, or red by
// its environment, publishes the run as a draft, whatever the gate says.
//
// A gate that has not run on HEAD is answered by running it, which costs no
// fix round, so no red gate here ends the run unpublished.

import { gateMayFix, type RoundFacts } from './rounds.mts';

export interface Publication {
  publish: 'ready' | 'draft' | 'wait';
  /** Why it waits: the gate has not run on HEAD, or its red can still be fixed. */
  why?: 'not-on-head' | 'red' | 'live-red';
}

/** What the live node holds: some line is red, by its change or its environment, and a fix round may still mend a line red by its change. */
export interface LiveFacts { red: boolean; mayFix: boolean }

/** How the run publishes. `gate` is the latest round, or null before one ran; `verify` the gate loop's rounds. */
export function publication(gate: { onHead: boolean; green: boolean; redOnChange: boolean } | null, verify: RoundFacts, cap: number, live: LiveFacts = { red: false, mayFix: false }): Publication {
  if (!gate?.onHead) return { publish: 'wait', why: 'not-on-head' };
  if (!gate.green && gateMayFix(gate.redOnChange, verify, cap)) return { publish: 'wait', why: 'red' };
  if (live.mayFix) return { publish: 'wait', why: 'live-red' };
  return gate.green && !live.red ? { publish: 'ready' } : { publish: 'draft' };
}
