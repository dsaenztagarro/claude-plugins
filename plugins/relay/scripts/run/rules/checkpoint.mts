// Where the flow waits for an answer it cannot ask an agent for:
//
//   the plan       on a person's run, unless the start is straight; on any
//                  run, straight or a drive's, once the plan broke the run's
//                  rules twice in a row, since asked again unchanged it would
//                  break them again: only a note answers that one
//   the findings   on a person's run, unless the start is straight, when a fix
//                  round is due; on a drive's run whenever a question the
//                  verifier sent back is open, with a fix round due or none,
//                  since a decider answers a question there and a run that
//                  published with it open would leave it to the merge rule
//
// A person's run, straight or not, publishes with its questions under Still
// open: the person reads them in the pull request. A drive's run never waits
// for a person: the decider's answer is the input it waits for. The flow asks
// it, and the flow is bundled from it, so it imports nothing.

import type { Checkpoint } from '../model.mts';

export interface WaitFacts {
  checkpoint: Checkpoint;
  /** This start runs without stopping for a person. */
  straight: boolean;
  drive: boolean;
  /** The plan broke the run's rules twice in a row. */
  refused: boolean;
  /** A fix round of the gate or of a node is due. */
  fixDue: boolean;
  /** A finding the verifier sent back as a question is open. */
  questions: boolean;
}

/** Whether the flow waits at the checkpoint for an answer. */
export function waits(f: WaitFacts): boolean {
  if (f.checkpoint === 'plan') return f.refused || (!f.drive && !f.straight);
  if (f.drive) return f.questions;
  return !f.straight && f.fixDue;
}
