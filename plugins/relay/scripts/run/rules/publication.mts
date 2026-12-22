// How the run publishes, from what the gate proved of every worktree's
// content as it stands.
//
//   ready    the gate ran on the content and is green
//   draft    the gate ran on the content, is red, and has no fix round left
//            for it: publish as a draft, each red step named under Still open
//   wait     the gate has not run on the content, or a round can still fix
//            its red
//
// A live line red by its change counts as the gate's red does: it waits while
// a fix round may still mend it. One red once its rounds are spent, or red by
// its environment, publishes the run as a draft, whatever the gate says.
//
// A gate that has not run on the content is answered by running it, which
// costs no fix round, so no red gate here ends the run unpublished. A run
// whose proof was not taken again on the content it publishes, or with a
// check finished as not run, publishes as a draft, whatever the gate says.

import { gateMayFix, type RoundFacts } from './rounds.mts';

export interface Publication {
  publish: 'ready' | 'draft' | 'wait';
  /** Why it waits: the gate has not run on the content, or its red can still be fixed. */
  why?: 'not-on-content' | 'red' | 'live-red';
}

/** What the live node holds: some line is red, by its change or its environment, and a fix round may still mend a line red by its change. */
export interface LiveFacts { red: boolean; mayFix: boolean }

/**
 * How the run publishes. `gate` is the latest round, or null before one ran; `verify` the gate loop's rounds; `checked`
 * whether the proof was taken on the content and every check ran.
 */
export function publication(gate: { onContent: boolean; green: boolean; redOnChange: boolean } | null, verify: RoundFacts, cap: number, live: LiveFacts = { red: false, mayFix: false }, checked = true): Publication {
  if (!gate?.onContent) return { publish: 'wait', why: 'not-on-content' };
  if (!gate.green && gateMayFix(gate.redOnChange, verify, cap)) return { publish: 'wait', why: 'red' };
  if (live.mayFix) return { publish: 'wait', why: 'live-red' };
  return gate.green && !live.red && checked ? { publish: 'ready' } : { publish: 'draft' };
}
