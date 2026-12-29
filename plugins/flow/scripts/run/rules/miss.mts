// Whether a checking agent's answer stands. A check answers one of three
// ways: it ran, with what it found; it was not needed, with why; or it did
// not run, with why.
//
//   a miss         it did not run, or it was not needed where the gate
//                  round's triage needs it and leaves the agent no say
//   a first miss   no answer: the next start asks the check again
//   a second miss  the check is finished as not run, and the run publishes
//                  as a draft with it under Still open
//
// The flow asks it of every check whose answer the record does not read from
// a file, and the record's view runs the flow. The workflow is bundled from
// it, so it imports nothing but the run's rules.
import { leavesToAgent, isNeeded, type Triage } from './triage.mts';

export const OUTCOMES = ['ran', 'not-needed', 'not-run'] as const;
export type Outcome = typeof OUTCOMES[number];

/** The misses after which a check is finished as not run. */
export const MISSES = 2;

/** Whether a check's answer is a miss: it did not run, or it was not needed where `triage` needs the agent. */
export const missed = (outcome: Outcome, agent: string, triage: Triage | undefined): boolean =>
  outcome === 'not-run' || (outcome === 'not-needed' && isNeeded(triage, agent) && !leavesToAgent(agent));

/** What a check's misses make of it: asked again, or finished as not run. */
export const afterMisses = (misses: number): 'ask' | 'not-run' => (misses >= MISSES ? 'not-run' : 'ask');
