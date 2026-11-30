// The order of one leg of a run, as code: the plan; implement, the gate's
// rounds, the checks and the verifier; or the fix rounds. The record decided
// which leg this is and printed its arguments; the workflow runs the leg and
// steers by its agents' answers, while the hooks write each answer to the
// record, which recomputes what an agent could misreport.
//
// Every agent is asked with its kind's schema from the answer contract, the
// label and launch pinned as constants, and the agent type the label names.
import { ANSWERS, conforms, planProblems, type PlanStep } from '../../scripts/run/answers.mts';
import { BLOCKING, CHECK_NODES, NODE_RECHECKER, agentTypeOf, dueIn, isCheckNode, labelOf, parseLabel, placeOf, type CheckNode, type LabelKind } from '../../scripts/run/model.mts';
import { mayFixGate, mayFixNode, progressed, stalls, type GateState, type NodeState } from '../../scripts/run/rounds.mts';
import { validate, type Args, type Handed } from './args.mts';
import * as brief from './prompts.mts';
import type { Fresh } from './prompts.mts';
import type { Runtime } from './runtime.mts';

export interface Result { key: string; launch: string; leg: string; asked: string[]; stopped?: string }

/** A leg that cannot go on; the record's ingest says what is unfinished, and the session launches it again. */
class Stopped extends Error {}

/** A gate round as its agent answered it; `fixable` when a step is red on the change and green on its base. */
interface GateAnswer { green: boolean; moved: boolean; fixable: boolean }

/** The kind's schema with the label and launch it must echo pinned as constants. */
function pinned(kind: LabelKind, label: string, launch: string): Record<string, unknown> {
  const schema = ANSWERS[kind] as { properties: Record<string, unknown> };
  return { ...schema, properties: { ...schema.properties, label: { type: 'string', const: label }, launch: { type: 'string', const: launch } } };
}

/** The agent that answers a finding again after a fix: its node's rechecker, else the agent that reported it. */
export const recheckerOf = (finding: Handed): string =>
  (isCheckNode(finding.node) ? NODE_RECHECKER[finding.node] : undefined) ?? finding.agent;

class Conductor {
  readonly asked: string[] = [];
  gateRound: number;
  /** The gate and each checking node as their next fix round sees them, from the record's facts on and this leg's answers. */
  readonly gateState: GateState;
  readonly nodes: Record<string, NodeState>;
  /** Whether a gate round after a fix round of this launch moved any content. */
  movedByFix = false;

  readonly args: Args;
  readonly rt: Runtime;

  constructor(args: Args, rt: Runtime) {
    this.args = args;
    this.rt = rt;
    this.gateRound = args.counters.gateRound;
    this.gateState = { fixable: args.gate?.fixable ?? false, rounds: args.counters.rounds.verify!, stalled: args.gate?.stalled ?? false };
    this.nodes = Object.fromEntries(CHECK_NODES.map((node) => [node, {
      open: args.findings.filter((f) => f.node === node).length,
      rounds: args.counters.rounds[node]!,
      progressed: args.counters.progressed[node]!,
    }]));
  }

  get repos(): string[] {
    return this.args.repos.map((r) => r.name);
  }

  /** Ask one agent; a missing answer stops the leg. */
  async ask(kind: LabelKind, parts: Record<string, string | number>, prompt: (label: string) => string, phase: string): Promise<any> {
    const label = labelOf(kind, parts);
    this.asked.push(label);
    const answer = await this.rt.agent(prompt(label), { label, phase, agentType: agentTypeOf(parseLabel(label)!), schema: pinned(kind, label, this.args.launch) });
    if (answer === null || answer === undefined) throw new Stopped(`${label} gave no answer`);
    return answer;
  }

  /** Every thunk at once; any that did not finish stops the leg. */
  async all<T>(thunks: (() => Promise<T>)[], what: string): Promise<T[]> {
    const results = await this.rt.parallel(thunks);
    if (results.some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
    return results as T[];
  }

  async gate(): Promise<GateAnswer> {
    const round = ++this.gateRound;
    const answer: GateAnswer = await this.ask('gate', { round }, (label) => brief.gate(this.args, label, round), 'Gate');
    this.gateState.fixable = answer.fixable;
    return answer;
  }

  /** The gate's fix rounds, each the fixer then the gate, while the rules give it one. */
  async gateRounds(): Promise<void> {
    while (mayFixGate(this.gateState, this.args.rounds)) {
      const round = ++this.gateState.rounds;
      const red = this.gateRound;
      await this.ask('fix', { node: 'verify', round }, (label) => brief.fixGate(this.args, label, red), 'Gate');
      const result = await this.gate();
      if (result.moved) this.movedByFix = true;
      this.gateState.stalled = stalls(result.moved);
    }
  }

  /** Every due check at once, but those in `answered`; the blocking findings they report, each at its place. */
  async checks(nodes: readonly CheckNode[], answered: readonly string[] = []): Promise<Fresh[]> {
    const due = nodes.flatMap((node) => dueIn(node, this.repos).map((d) => ({ node, ...d })))
      .filter((d) => !answered.includes(labelOf('check', d)));
    const answers = await this.all(due.map((d) => () =>
      this.ask('check', d, (label) => brief.check(this.args, label, d.node, d.repo), 'Check')), 'the checks');
    return due.flatMap((d, k) => ((answers[k].findings ?? []) as { severity: string; where: string; what: string }[]).flatMap((f, index) =>
      (BLOCKING as readonly string[]).includes(f.severity) ? [{ place: placeOf({ ...d, index }), ...d, severity: f.severity, where: f.where, what: f.what }] : []));
  }

  /** One verifier on the new high and medium findings, when there are any. */
  async verify(fresh: readonly Fresh[], pass: number): Promise<void> {
    if (!fresh.length) return;
    await this.ask('verdict', { pass }, (label) => brief.verdict(this.args, label, fresh), 'Verify');
  }
}

async function planLeg(c: Conductor): Promise<void> {
  const kind = c.args.plan ? 'replan' : 'plan';
  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await c.ask(kind, {}, (label) => brief.plan(c.args, label, problems), 'Plan');
    const shape = conforms(ANSWERS[kind], answer);
    problems = shape ? [shape] : planProblems(answer.steps as PlanStep[], c.repos);
    if (!problems.length) return;
  }
  throw new Stopped(`the plan broke the run's rules twice: ${problems.join('; ')}`);
}

async function buildLeg(c: Conductor): Promise<void> {
  const nodes = new Set(c.args.nodes);
  if (nodes.has('implement')) {
    const steps = c.args.plan!.steps;
    await c.all(c.repos.map((repo) => async () => {
      for (const [index, step] of steps.entries()) {
        if (step.repo !== repo || c.args.done.includes(index)) continue;
        await c.ask('implement', { step: index, agent: step.agent, repo }, (label) => brief.implement(c.args, label, index), 'Implement');
      }
      return true;
    }), 'the repositories\' steps');
  }
  if (nodes.has('verify')) {
    await c.gate();
    await c.gateRounds();
  }
  // A check that answered on the code as it stands is not asked again: its findings are already recorded.
  // Steps implemented in this launch change that code, so then every check is asked.
  const answered = nodes.has('implement') ? [] : c.args.checked;
  const fresh = await c.checks(CHECK_NODES.filter((node) => nodes.has(node)), answered);
  // A finding an earlier launch raised and no verifier answered is verified now, by its id.
  const owed = c.args.unverified.map((f) => ({ place: f.id, node: f.node, agent: f.agent, repo: f.repo, severity: f.severity, where: f.where, what: f.what }));
  await c.verify([...fresh, ...owed], 1);
}

async function fixLeg(c: Conductor): Promise<void> {
  await c.gateRounds();
  for (const node of CHECK_NODES) {
    let open = c.args.findings.filter((f) => f.node === node);
    while (mayFixNode(c.nodes[node]!, c.args.rounds)) {
      const round = c.nodes[node]!.rounds + 1;
      const handed = open;
      await c.ask('fix', { node, round }, (label) => brief.fix(c.args, label, node, handed), 'Fix');
      const gate = await c.gate();
      if (gate.moved) c.movedByFix = true;
      const fixed = await recheck(c, node, round, handed);
      open = handed.filter((f) => !fixed.has(f.id));
      c.nodes[node] = { open: open.length, rounds: round, progressed: progressed(gate.moved, fixed.size) };
    }
  }
  await c.gateRounds();
  if (c.movedByFix) await c.verify(await c.checks(['prove']), 2);
}

/** Each finding answered again by its rechecker, by id; the ids answered fixed. */
async function recheck(c: Conductor, node: string, round: number, handed: readonly Handed[]): Promise<Set<string>> {
  const groups = new Map<string, Handed[]>();
  for (const f of handed) {
    const key = `${recheckerOf(f)}:${f.repo}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const answers = await c.all([...groups.values()].map((group) => () =>
    c.ask('recheck', { node, agent: recheckerOf(group[0]!), repo: group[0]!.repo, round }, (label) => brief.recheck(c.args, label, node, group), 'Fix')), 'the rechecks');
  const ids = new Set(handed.map((f) => f.id));
  return new Set(answers.flatMap((a) => (a.answers as { id: string; status: string }[]).filter((x) => x.status === 'fixed' && ids.has(x.id)).map((x) => x.id)));
}

const LEGS = { plan: planLeg, build: buildLeg, fix: fixLeg };

export async function run(raw: unknown, rt: Runtime): Promise<Result> {
  const args = validate(raw);
  const c = new Conductor(args, rt);
  const result: Result = { key: args.key, launch: args.launch, leg: args.leg, asked: c.asked };
  try {
    await LEGS[args.leg](c);
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    result.stopped = error.message;
    rt.log(`stopped: ${error.message}`);
  }
  return result;
}
