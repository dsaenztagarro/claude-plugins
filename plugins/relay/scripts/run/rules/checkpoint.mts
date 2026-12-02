// Which checkpoint a leg that finished leaves a run at, for a person to answer:
//
//   a person's run   the checkpoint after the leg, unless the run is straight
//                    or no leg is left to launch
//   a drive's run    the findings checkpoint whenever a question is open,
//                    straight or not and with a leg left or none, since a
//                    decider answers a question there and a run that
//                    published with it open would leave it to the merge rule
//
// A person's run, straight or not, publishes with its questions under Still
// open: the person reads them in the pull request.

import { CHECKPOINT_AFTER, type Checkpoint, type Leg } from '../model.mts';

export interface CheckpointFacts {
  /** The leg whose launch was just taken in. */
  leg: Leg;
  straight: boolean;
  drive: boolean;
  /** A finding the verifier sent back as a question for the developer is open. */
  questions: boolean;
  nextLeg: Leg | null;
}

/** The checkpoint due after a finished leg, or null. */
export function checkpointAfter(facts: CheckpointFacts): Checkpoint | null {
  if (facts.drive && facts.questions && facts.leg !== 'plan') return 'findings';
  if (facts.straight || facts.nextLeg === null) return null;
  return CHECKPOINT_AFTER[facts.leg] ?? null;
}
