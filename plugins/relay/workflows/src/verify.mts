// Verify: the gate on the worktrees' content, and the gate's own fix rounds, each
// the fixer then the gate, while the rules give it one. Whether a round is red
// on the change, and which checks it finds needed, is the gate's answer.
import { GATE_LOOP, gateMayFix } from '../../scripts/run/rules/rounds.mts';
import { triageFrom } from '../../scripts/run/rules/triage.mts';
import type { Launch } from './launch.mts';
import * as brief from './prompts.mts';

/** A gate round as its agent answered it; `fixable` when a step is red on the change and green on its base, `notNeeded` the
 *  checking agents the change makes no work for. */
export interface GateAnswer { green: boolean; moved: boolean; fixable: boolean; notNeeded: string[] }

/** One gate round; the launch learns whether it is red on the change and which checks it needs. */
export async function gate(l: Launch): Promise<GateAnswer> {
  const round = ++l.gateRound;
  const answer: GateAnswer = await l.ask('gate', { round }, (label) => brief.gate(l.args, label, round), 'Gate');
  l.redOnChange = answer.fixable;
  l.triage = triageFrom(answer.notNeeded);
  return answer;
}

/** The gate's fix rounds, each the fixer then the gate, while the rules give it one. */
export async function gateRounds(l: Launch): Promise<void> {
  while (gateMayFix(l.redOnChange, l.facts(GATE_LOOP), l.args.rounds)) {
    const round = ++l.spent[GATE_LOOP]!;
    const red = l.gateRound;
    await l.ask('fix', { node: GATE_LOOP, round }, (label) => brief.fixGate(l.args, label, red), 'Gate');
    l.moved(GATE_LOOP, (await gate(l)).moved);
  }
}
