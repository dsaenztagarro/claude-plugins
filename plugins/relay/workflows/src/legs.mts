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
import { validate, type Args, type Handed } from './args.mts';
import * as brief from './prompts.mts';
import type { Fresh } from './prompts.mts';
import type { Runtime } from './runtime.mts';

export interface Result { key: string; launch: string; leg: string; asked: string[]; stopped?: string }

/** A leg that cannot go on; the record's ingest says what is unfinished, and the session relaunches it. */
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
  readonly rounds: Record<string, number>;
  /** Whether a gate round after a fix round of this launch moved any content. */
  movedByFix = false;
  /** Whether a gate fix round of this launch moved nothing: the gate gets no more of them. */
  stalled = false;

  readonly args: Args;
  readonly rt: Runtime;

  constructor(args: Args, rt: Runtime) {
    this.args = args;
    this.rt = rt;
    this.gateRound = args.counters.gateRound;
    // A red gate the record sends no fix round to, a stalled or spent one, gets none in this launch either.
    this.stalled = args.gate !== null && !args.gate.green && !args.gate.fixable;
    this.rounds = { ...args.counters.rounds };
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
    return this.ask('gate', { round }, (label) => brief.gate(this.args, label, round), 'Gate');
  }

  /** While the gate is red on the change and rounds are left: the fixer, then the gate; none after a round that moved nothing. */
  async gateRounds(from: GateAnswer): Promise<GateAnswer> {
    let result = from;
    while (result.fixable && !this.stalled && this.rounds.verify! < this.args.rounds) {
      const round = ++this.rounds.verify!;
      const red = this.gateRound;
      await this.ask('fix', { node: 'verify', round }, (label) => brief.fixGate(this.args, label, red), 'Gate');
      result = await this.gate();
      if (result.moved) this.movedByFix = true;
      else this.stalled = true;
    }
    return result;
  }

  /** Every due check at once; the blocking findings they report, each at its place. */
  async checks(nodes: readonly CheckNode[]): Promise<Fresh[]> {
    const due = nodes.flatMap((node) => dueIn(node, this.repos).map((d) => ({ node, ...d })));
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
        if (step.repo !== repo) continue;
        await c.ask('implement', { step: index, agent: step.agent, repo }, (label) => brief.implement(c.args, label, index), 'Implement');
      }
      return true;
    }), 'the repositories\' steps');
  }
  if (nodes.has('verify')) await c.gateRounds(await c.gate());
  const fresh = await c.checks(CHECK_NODES.filter((node) => nodes.has(node)));
  await c.verify(fresh, 1);
}

async function fixLeg(c: Conductor): Promise<void> {
  let gate: GateAnswer = { green: c.args.gate?.green ?? true, moved: false, fixable: c.args.gate?.fixable ?? false };
  gate = await c.gateRounds(gate);
  for (const node of CHECK_NODES) {
    let open = c.args.findings.filter((f) => f.node === node);
    while (open.length && c.rounds[node]! < c.args.rounds) {
      const round = ++c.rounds[node]!;
      const handed = open;
      await c.ask('fix', { node, round }, (label) => brief.fix(c.args, label, node, handed), 'Fix');
      gate = await c.gate();
      if (gate.moved) c.movedByFix = true;
      const fixed = await recheck(c, node, round, handed);
      open = handed.filter((f) => !fixed.has(f.id));
      if (!gate.moved || fixed.size === 0) break;
    }
  }
  if (gate.fixable) gate = await c.gateRounds(gate);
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
