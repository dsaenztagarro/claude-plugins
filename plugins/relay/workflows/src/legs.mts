// The order of one leg of a run, as code: the plan; implement, the gate's
// rounds, the checks and the verifier; or the fix rounds. The record decided
// which leg this is and printed its arguments; the workflow runs the leg and
// steers by its agents' answers, while the hooks write each answer to the
// record, which recomputes what an agent could misreport.
//
// Every agent is asked with its kind's schema from the answer contract, the
// label and launch pinned as constants, and the agent type the label names.
import { ANSWERS, conforms, planProblems, type PlanStep } from '../../scripts/run/answers.mts';
import { CHECK_NODES, NODE_RECHECKER, agentTypeOf, isCheckNode, labelOf, parseLabel, placeOf, type CheckNode, type LabelKind } from '../../scripts/run/model.mts';
import { blocking } from '../../scripts/run/rules/blocking.mts';
import { dispatches, isNeeded, triageFrom, type Triage } from '../../scripts/run/rules/triage.mts';
import { proofStale } from '../../scripts/run/rules/proof.mts';
import { GATE_LOOP, afterMoved, gateMayFix, nodeMayFix, progressOf, type LastRound, type RoundFacts } from '../../scripts/run/rules/rounds.mts';
import { validate, type Args, type Handed } from './args.mts';
import * as brief from './prompts.mts';
import type { Fresh } from './prompts.mts';
import type { Runtime } from './runtime.mts';

export interface Result { key: string; launch: string; leg: string; asked: string[]; stopped?: string }

/** A leg that cannot go on; the record's ingest says what is unfinished, and the session launches it again. */
class Stopped extends Error {}

/** A gate round as its agent answered it; `fixable` when a step is red on the change and green on its base, `notNeeded` the
 *  checking agents the change makes no work for. */
interface GateAnswer { green: boolean; moved: boolean; fixable: boolean; notNeeded: string[] }

/** The kind's schema with the label and launch it must echo pinned as constants. */
function pinned(kind: LabelKind, label: string, launch: string): Record<string, unknown> {
  const schema = ANSWERS[kind] as { properties: Record<string, unknown> };
  return { ...schema, properties: { ...schema.properties, label: { type: 'string', const: label }, launch: { type: 'string', const: launch } } };
}

/** The agent that answers a finding again after a fix: its node's rechecker, else the agent that reported it. */
export const recheckerOf = (finding: Handed): string =>
  (isCheckNode(finding.node) ? NODE_RECHECKER[finding.node] : undefined) ?? finding.agent;

/** Where the prover was last asked, for a fix leg: before this launch, since a fix leg starts only once a proof answered. */
const PROVED_BEFORE_LAUNCH = -1;

class Conductor {
  readonly asked: string[] = [];
  gateRound: number;
  /** Whether the latest gate round is red by a step of the change's own. */
  redOnChange: boolean;
  /** The checks the latest gate round of this launch finds needed; undefined before one ran, when the record's remaining checks
   *  are already triaged. */
  triage: Triage | undefined = undefined;
  /** Each loop's rounds spent and how its last one ended, from the record's facts on and this leg's answers. */
  readonly spent: Record<string, number>;
  last: Record<string, LastRound>;
  /** Where in `asked` each fix round of this launch whose gate moved the content was answered. */
  readonly movedAt: number[] = [];

  readonly args: Args;
  readonly rt: Runtime;

  constructor(args: Args, rt: Runtime) {
    this.args = args;
    this.rt = rt;
    this.gateRound = args.counters.gateRound;
    this.redOnChange = args.gate?.redOnChange ?? false;
    this.spent = { ...args.counters.rounds };
    this.last = { ...args.counters.last };
  }

  facts(loop: string): RoundFacts {
    return { spent: this.spent[loop]!, ...this.last[loop]! };
  }

  /** The gate after `loop`'s fix round found whether it moved the content. */
  moved(loop: string, moved: boolean): void {
    this.last = afterMoved(this.last, loop, moved);
    if (moved) this.movedAt.push(this.asked.length - 1);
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
    this.redOnChange = answer.fixable;
    this.triage = triageFrom(answer.notNeeded);
    return answer;
  }

  /** The gate's fix rounds, each the fixer then the gate, while the rules give it one. */
  async gateRounds(): Promise<void> {
    while (gateMayFix(this.redOnChange, this.facts(GATE_LOOP), this.args.rounds)) {
      const round = ++this.spent[GATE_LOOP]!;
      const red = this.gateRound;
      await this.ask('fix', { node: GATE_LOOP, round }, (label) => brief.fixGate(this.args, label, red), 'Gate');
      this.moved(GATE_LOOP, (await this.gate()).moved);
    }
  }

  /** The given checks at once; the blocking findings they report, each at its place. */
  async checks(dispatched: readonly { node: CheckNode; agent: string; repo: string }[]): Promise<Fresh[]> {
    const answers = await this.all(dispatched.map((d) => () =>
      this.ask('check', d, (label) => brief.check(this.args, label, d.node, d.repo), 'Check')), 'the checks');
    return dispatched.flatMap((d, k) => ((answers[k].findings ?? []) as { severity: string; where: string; what: string }[]).flatMap((f, index) =>
      blocking(f) ? [{ place: placeOf({ ...d, index }), ...d, severity: f.severity, where: f.where, what: f.what }] : []));
  }

  /** One verifier on the new high and medium findings, when there are any. */
  async verify(fresh: readonly Fresh[], pass: number): Promise<void> {
    if (!fresh.length) return;
    await this.ask('verdict', { pass }, (label) => brief.verdict(this.args, label, fresh), 'Verify');
  }
}

async function planLeg(c: Conductor): Promise<void> {
  const kind = c.args.plan ? 'replan' : 'plan';
  let problems: string[] = [...c.args.refusal];
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await c.ask(kind, {}, (label) => brief.plan(c.args, label, problems), 'Plan');
    const shape = conforms(ANSWERS[kind], answer);
    problems = shape ? [shape] : planProblems(answer.steps as PlanStep[], c.repos);
    if (!problems.length) return;
  }
  throw new Stopped(`the plan broke the run's rules twice: ${problems.join('; ')}`);
}

/** A build leg runs what the record says remains of it, and nothing else. */
async function buildLeg(c: Conductor): Promise<void> {
  const { remaining } = c.args;
  if (remaining.steps.length) {
    const steps = c.args.plan!.steps;
    await c.all(c.repos.map((repo) => async () => {
      for (const index of remaining.steps) {
        const step = steps[index]!;
        if (step.repo !== repo) continue;
        await c.ask('implement', { step: index, agent: step.agent, repo }, (label) => brief.implement(c.args, label, index), 'Implement');
      }
      return true;
    }), 'the repositories\' steps');
  }
  if (remaining.gate) {
    await c.gate();
    await c.gateRounds();
  }
  const dispatched = remaining.checks.map((label) => parseLabel(label)!.parts).map((p) => ({ node: p.node as CheckNode, agent: p.agent!, repo: p.repo! }))
    .filter((d) => isNeeded(c.triage, d.agent));
  const fresh = await c.checks(dispatched);
  const verdictsAwaited = remaining.verify.map((f) => ({ place: f.id, node: f.node, agent: f.agent, repo: f.repo, severity: f.severity, where: f.where, what: f.what }));
  await c.verify([...fresh, ...verdictsAwaited], 1);
}

async function fixLeg(c: Conductor): Promise<void> {
  await c.gateRounds();
  for (const node of CHECK_NODES) {
    let open = c.args.findings.filter((f) => f.node === node);
    while (nodeMayFix(open.length > 0, c.facts(node), c.args.rounds)) {
      const round = ++c.spent[node]!;
      const handed = open;
      await c.ask('fix', { node, round }, (label) => brief.fix(c.args, label, node, handed), 'Fix');
      const { moved } = await c.gate();
      c.moved(node, moved);
      const fixed = await recheck(c, node, round, handed);
      open = handed.filter((f) => !fixed.has(f.id));
      c.last = { ...c.last, [node]: { ...c.last[node]!, progress: progressOf({ moved, answered: true, fixed: fixed.size > 0 }) } };
    }
  }
  await c.gateRounds();
  if (proofStale(PROVED_BEFORE_LAUNCH, c.movedAt)) await c.verify(await c.checks(dispatches('prove', c.repos).map((d) => ({ node: 'prove' as const, ...d }))), 2);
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
