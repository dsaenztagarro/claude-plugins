// What a build leg still owes, from the record's facts alone, so a launch
// after one that stopped part-way finishes the leg and redoes nothing that
// answered:
//
//   steps     the plan's steps no step answered
//   gate      a gate round: steps still to land, or none ran since they did
//   checks    the checking agents needed that have not answered on the code as
//             it stands; every one of them while steps are still to land
//   verify    the blocking findings no verifier answered
//
// While a gate round is owed its triage is not taken, so every check is needed.
// A build leg is complete when it owes nothing, and a build launch is handed
// exactly this.

import { CHECK_NODES, parseLabel, type Leg } from '../model.mts';
import { owesVerdict } from './blocking.mts';
import type { Triage } from './triage.mts';

export interface Owed<F> { steps: number[]; gate: boolean; checks: string[]; verify: F[] }

/** Whether a gate round is owed: steps are still to land, or no round ran since the last of them. */
export const gateOwed = (steps: readonly number[], gatedSinceChange: boolean): boolean => steps.length > 0 || !gatedSinceChange;

/** The triage that decides which checks are needed: none while a gate round is owed, since the latest round has not seen the change. */
export const triageFor = (gate: boolean, triage: Triage | undefined): Triage | undefined => (gate ? undefined : triage);

/** What the build leg owes. `needed` is the label of every check needed on the change; `answered` those that answered on the
 *  code as it stands. */
export function owedOf<F extends { open: boolean; verdict?: string; severity: string }>(facts: {
  steps: number[]; gatedSinceChange: boolean; needed: string[]; answered: Set<string>; findings: F[];
}): Owed<F> {
  const { steps, needed, answered } = facts;
  return {
    steps,
    gate: gateOwed(steps, facts.gatedSinceChange),
    // Steps still to land change the code, so every check is owed after them.
    checks: steps.length ? needed : needed.filter((label) => !answered.has(label)),
    verify: facts.findings.filter(owesVerdict),
  };
}

/** The nodes a build leg's owed work belongs to, in their order, and `verdicts` for findings owing one. */
export function owedNodes(owed: Owed<unknown>): string[] {
  const checked = new Set(owed.checks.map((label) => parseLabel(label)!.parts.node));
  return [
    ...(owed.steps.length ? ['implement'] : []),
    ...(owed.gate ? ['verify'] : []),
    ...CHECK_NODES.filter((node) => checked.has(node)),
    ...(owed.verify.length ? ['verdicts'] : []),
  ];
}

/** Whether a leg is complete: a plan leg once a plan is taken, a build leg once it owes nothing, a fix leg always, since
 *  what it leaves is the next leg's to say. */
export const complete = (leg: Leg, planned: boolean, owed: Owed<unknown>): boolean =>
  leg === 'fix' || (leg === 'plan' ? planned : planned && owedNodes(owed).length === 0);
