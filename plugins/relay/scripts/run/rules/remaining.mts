// What remains of the build leg. A leg is the stretch of a run the workflow
// conducts between two checkpoints for a person: plan, build, then fix. The
// build leg runs the implementation, the gate's rounds, the checks and the
// verifier. A leg is one launch unless it stops part-way; what remains of it
// is read from the record's facts alone, so the next launch finishes the leg
// and redoes nothing that answered:
//
//   steps     the plan's steps no step answered
//   gate      a gate round: steps still to land, or none ran since they did
//   checks    the checking agents needed that have not answered on the code as
//             it stands; every one of them while steps are still to land
//   verify    the blocking findings no verifier answered
//
// While a gate round remains, its triage is not taken, so every check is needed.
// A build leg is complete when nothing remains of it, and a build launch is
// handed exactly what remains.

import { CHECK_NODES, type Leg } from '../model.mts';
import { parseLabel } from '../labels.mts';
import { awaitsVerdict } from './blocking.mts';
import type { Triage } from './triage.mts';

export interface Remaining<F> { steps: number[]; gate: boolean; checks: string[]; verify: F[] }

/** Whether a gate round remains: steps are still to land, or no round ran since the last of them. */
export const gateRemains = (steps: readonly number[], gatedSinceChange: boolean): boolean => steps.length > 0 || !gatedSinceChange;

/** The triage that decides which checks are needed: none while a gate round remains, since the latest round has not seen the change. */
export const triageFor = (gate: boolean, triage: Triage | undefined): Triage | undefined => (gate ? undefined : triage);

/** What remains of the build leg. `needed` is the label of every check needed on the change; `answered` those that answered on the
 *  code as it stands. */
export function remainingOf<F extends { open: boolean; verdict?: string; severity: string }>(facts: {
  steps: number[]; gatedSinceChange: boolean; needed: string[]; answered: Set<string>; findings: F[];
}): Remaining<F> {
  const { steps, needed, answered } = facts;
  return {
    steps,
    gate: gateRemains(steps, facts.gatedSinceChange),
    // Steps still to land change the code, so every check remains after them.
    checks: steps.length ? needed : needed.filter((label) => !answered.has(label)),
    verify: facts.findings.filter(awaitsVerdict),
  };
}

/** The nodes a build leg's remaining work belongs to, in their order, and `verdicts` for findings awaiting one. */
export function remainingNodes(remaining: Remaining<unknown>): string[] {
  const checked = new Set(remaining.checks.map((label) => parseLabel(label)!.parts.node));
  return [
    ...(remaining.steps.length ? ['implement'] : []),
    ...(remaining.gate ? ['verify'] : []),
    ...CHECK_NODES.filter((node) => checked.has(node)),
    ...(remaining.verify.length ? ['verdicts'] : []),
  ];
}

/** Whether a leg is complete: a plan leg once a plan is taken, a build leg once nothing remains of it, a fix leg always, since
 *  what it leaves is the next leg's to say. */
export const complete = (leg: Leg, planned: boolean, remaining: Remaining<unknown>): boolean =>
  leg === 'fix' || (leg === 'plan' ? planned : planned && remainingNodes(remaining).length === 0);
