// Fix: each checking node's fix rounds, the fixer, the gate and the rechecks,
// while the rules give the node one; and the proof taken again once a fix
// round moved the code since the prover answered.
import { CHECK_NODES } from '../../scripts/run/model.mts';
import { proofStale } from '../../scripts/run/rules/proof.mts';
import { nodeMayFix, progressOf } from '../../scripts/run/rules/rounds.mts';
import { dispatches } from '../../scripts/run/rules/triage.mts';
import { check, recheck, verdicts } from './check.mts';
import type { Launch } from './launch.mts';
import * as brief from './prompts.mts';
import { gate } from './verify.mts';

/** Where the prover was last asked, for a fix leg: before this launch, since a fix leg starts only once a proof answered. */
const PROVED_BEFORE_LAUNCH = -1;

/** Each checking node's fix rounds, in the nodes' order, on the findings the record handed over. */
export async function fixRounds(l: Launch): Promise<void> {
  for (const node of CHECK_NODES) {
    let open = l.args.findings.filter((f) => f.node === node);
    while (nodeMayFix(open.length > 0, l.facts(node), l.args.rounds)) {
      const round = ++l.spent[node]!;
      const handed = open;
      await l.ask('fix', { node, round }, (label) => brief.fix(l.args, label, node, handed), 'Fix');
      const { moved } = await gate(l);
      l.moved(node, moved);
      const fixed = await recheck(l, node, round, handed);
      open = handed.filter((f) => !fixed.has(f.id));
      l.last = { ...l.last, [node]: { ...l.last[node]!, progress: progressOf({ moved, answered: true, fixed: fixed.size > 0 }) } };
    }
  }
}

/** The prover asked again, and its new findings verified, when a fix round of this launch moved the code. */
export async function proveAgain(l: Launch): Promise<void> {
  if (!proofStale(PROVED_BEFORE_LAUNCH, l.movedAt)) return;
  await verdicts(l, await check(l, dispatches('prove', l.repos).map((d) => ({ node: 'prove' as const, ...d }))), 2);
}

/** The live lines run again when a fix round of this launch moved the code, since a run on the earlier commit no longer counts. */
export async function liveAgain(l: Launch): Promise<void> {
  if (!l.args.live.length || !proofStale(PROVED_BEFORE_LAUNCH, l.movedAt)) return;
  await check(l, dispatches('live', l.repos, undefined, true).map((d) => ({ node: 'live' as const, ...d })));
}
