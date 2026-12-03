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

/** Whether a run at its findings checkpoint stays there with no leg left to launch: a drive's open question is the decider's to answer. */
export const holdsAtFindings = (facts: { drive: boolean; questions: boolean }): boolean => facts.drive && facts.questions;

/** Whether a drive's run waiting at a checkpoint is held for the drive to answer: a plan the record refused and no answer is recorded for, or a question still open at the findings. */
export const heldByDrive = (facts: { drive: boolean; waitingAt: Checkpoint | null; planRefused: boolean; planAnswered: boolean; questions: boolean }): boolean =>
  facts.drive && ((facts.waitingAt === 'plan' && facts.planRefused && !facts.planAnswered) || (facts.waitingAt === 'findings' && holdsAtFindings(facts)));

/** The checkpoint due after a finished leg, or null. */
export function checkpointAfter(facts: CheckpointFacts): Checkpoint | null {
  if (holdsAtFindings(facts) && facts.leg !== 'plan') return 'findings';
  if (facts.straight || facts.nextLeg === null) return null;
  return CHECKPOINT_AFTER[facts.leg] ?? null;
}
