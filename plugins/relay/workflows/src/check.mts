// Check: the checking agents at once, then one verifier on the new blocking
// findings; and after a fix round, each finding answered again by its
// rechecker, by id.
import { NODE_RECHECKER, isCheckNode, type CheckNode } from '../../scripts/run/model.mts';
import { placeOf } from '../../scripts/run/labels.mts';
import { blocking } from '../../scripts/run/rules/blocking.mts';
import type { Handed } from './args.mts';
import type { Launch } from './launch.mts';
import * as brief from './prompts.mts';
import type { Fresh } from './prompts.mts';

/** The agent that answers a finding again after a fix: its node's rechecker, else the agent that reported it. */
export const recheckerOf = (finding: Handed): string =>
  (isCheckNode(finding.node) ? NODE_RECHECKER[finding.node] : undefined) ?? finding.agent;

/** The given checks at once; the blocking findings they report, each at its place. */
export async function check(l: Launch, dispatched: readonly { node: CheckNode; agent: string; repo: string }[]): Promise<Fresh[]> {
  const answers = await l.all(dispatched.map((d) => () =>
    l.ask('check', d, (label) => brief.check(l.args, label, d.node, d.repo), 'Check')), 'the checks');
  // A live finding is what the record's own runs show: the agent's account of a line raises none.
  return dispatched.flatMap((d, k) => d.node === 'live' ? [] : ((answers[k].findings ?? []) as { severity: string; where: string; what: string }[]).flatMap((f, index) =>
    blocking(f) ? [{ place: placeOf({ ...d, index }), ...d, severity: f.severity, where: f.where, what: f.what }] : []));
}

/** One verifier on the new high and medium findings, when there are any. */
export async function verdicts(l: Launch, fresh: readonly Fresh[], pass: number): Promise<void> {
  if (!fresh.length) return;
  await l.ask('verdict', { pass }, (label) => brief.verdict(l.args, label, fresh), 'Verify');
}

/** Each finding answered again by its rechecker, by id; the ids answered fixed. */
export async function recheck(l: Launch, node: string, round: number, handed: readonly Handed[]): Promise<Set<string>> {
  const groups = new Map<string, Handed[]>();
  for (const f of handed) {
    const key = `${recheckerOf(f)}:${f.repo}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const answers = await l.all([...groups.values()].map((group) => () =>
    l.ask('recheck', { node, agent: recheckerOf(group[0]!), repo: group[0]!.repo, round }, (label) => brief.recheck(l.args, label, node, group), 'Fix')), 'the rechecks');
  const ids = new Set(handed.map((f) => f.id));
  return new Set(answers.flatMap((a) => (a.answers as { id: string; status: string }[]).filter((x) => x.status === 'fixed' && ids.has(x.id)).map((x) => x.id)));
}
