// The order of a run, written once. Every start of the build-nodes workflow
// runs it from the top, handed the answers the run holds: a step with an
// answer that stands starts no agent, and a step that answers nothing ends
// the start, since every later step reads its answer. The record runs the
// same flow over the same answers with a driver that starts no agent, to say
// what comes next, where each finding stands and how many rounds each loop
// spent; nothing else states the order.
//
//   plan       the planner, asked once more when a plan breaks the run's
//              rules; then the plan checkpoint, where a note asks it again
//   implement  the plan's steps, each repository's in order and the
//              repositories at once
//   gate       a round on the change, then the gate's fix rounds
//   checks     every needed checking agent at once, then the verifier on the
//              new blocking findings; then the findings checkpoint
//   fix        the gate's fix rounds, each node's, the gate's again for what
//              they left red; then the proof and the live lines taken again
//              when a round moved the content since they answered, and the
//              rounds again for what that raised; and the latest gate round
//              the record holds, when it ran on other content than the flow's
//              last, as the gate's word on the content as it stands
//
// A checkpoint is an input, not a state: the flow ends there while the run
// holds no answer of the person's (or, under a drive, the decider's), and a
// checkpoint the run already went past, which the record shows by holding an
// answer recorded after it, is none.
import { SCHEMAS, conforms, planProblems, type PlanStep } from '../../scripts/run/answer-contract.mts';
import { LOCATION, labelOf, placeOf, readFromFile, type LabelKind } from '../../scripts/run/labels.mts';
import { CHECK_NODES, MAX_NOTES, NODE_RECHECKER, isCheckNode, type CheckNode, type Checkpoint } from '../../scripts/run/model.mts';
import { blocking, fixable } from '../../scripts/run/rules/blocking.mts';
import { waits } from '../../scripts/run/rules/checkpoint.mts';
import { holds } from '../../scripts/run/rules/proof.mts';
import { GATE_LOOP, NO_ROUND, afterMoved, gateMayFix, nodeMayFix, progressOf, proofMayRepeat, type LastRound, type RoundFacts } from '../../scripts/run/rules/rounds.mts';
import { dispatches, triageFrom, type Triage } from '../../scripts/run/rules/triage.mts';
import type { GateResult, Handed, Input, Person } from './args.mts';
import * as brief from './prompts.mts';
import type { Fresh, Plan } from './prompts.mts';
import { Stopped, type Flow } from './runtime.mts';

export type { Plan };

export interface Finding {
  id: string; place: string; node: string; agent: string; repo: string; severity: string; where: string; what: string;
  open: boolean;
  /** The verifier's answer, or `holds` once a question it sent back was decided. */
  verdict?: 'holds' | 'refuted' | 'needs-design';
  question?: string;
  decision?: string;
  dismissed?: string;
  /** The live line it was raised for, when it came from the live node. */
  line?: string;
}

/** A step the flow took: its label, the node it belongs to, where in the record its answer is, and the answer before it on its line. */
export interface Step { label: string; node: string; at: number | null; after: number | null }

/** Where a run stands, as its flow reads the answers it was handed. */
export interface Progress {
  /** The flow ran to its end. */
  done: boolean;
  /** The steps it asked and got no answer for: what comes next. */
  next: string[];
  /** The checkpoint it ended at for want of an answer, and for a refused plan the problems and the plan's label. */
  wait: { checkpoint: Checkpoint; refusal: string[] | null; plan: string | null } | null;
  plan: Plan | null;
  findings: Finding[];
  /** The low findings and the notes, for the pull request's Notes. */
  notes: { node: string; where: string; what: string }[];
  rounds: Record<string, number>;
  last: Record<string, LastRound>;
  /** The latest gate round of the flow is red by a step of the change's own. */
  redOnChange: boolean;
  /** Each step taken, in the order the flow took it. */
  steps: Step[];
  /** The labels it asked an agent for. */
  asked: string[];
  /** The steps an agent answered whose result the record reads from a file: the start ended there, and the next reads them from the record. */
  read: string[];
  /** The proof not taken again, once the prover itself moved the content more times than the run has rounds: how many, and the round before and after the last move. */
  proofHalt: { times: number; from: number | null; to: number } | null;
  developerNotes: Record<Checkpoint, string[]>;
}

interface Kept extends Omit<Finding, 'open' | 'verdict' | 'question'> { raw?: 'holds' | 'refuted' | 'needs-design'; asked?: string; fixed: boolean }

const isOpen = (f: Kept) => !f.fixed && f.dismissed === undefined && f.raw !== 'refuted';
const upheld = (f: Kept) => (f.decision === undefined ? f.raw : 'holds');

/** The node a step belongs to, for its wall-clock. */
function nodeOf(kind: LabelKind, parts: Record<string, string | number>): string {
  if (kind === 'gate' || (kind === 'fix' && parts.node === GATE_LOOP)) return GATE_LOOP;
  if (kind === 'check' || kind === 'recheck' || kind === 'fix') return String(parts.node);
  return kind;
}

/** A line of the flow: the record index of the last answer it took, so a step's wall-clock starts after it. */
interface Line { at: number | null }

class Run {
  readonly input: Input;
  private readonly answers = new Map<string, { answer: Record<string, any>; at: number }[]>();
  private readonly people: { entry: Person; at: number }[] = [];
  private readonly used = new Set<number>();
  /** The furthest record index of an answer the flow has taken: a checkpoint is passed by an answer after it. */
  private cursor = -1;
  done = false;
  readonly next: string[] = [];
  wait: Progress['wait'] = null;
  plan: Plan | null = null;
  readonly kept: Kept[] = [];
  readonly notes: Progress['notes'] = [];
  readonly spent: Record<string, number> = Object.fromEntries([GATE_LOOP, ...CHECK_NODES].map((loop) => [loop, 0]));
  last: Record<string, LastRound> = Object.fromEntries([GATE_LOOP, ...CHECK_NODES].map((loop) => [loop, NO_ROUND]));
  gateRound = 0;
  redOnChange = false;
  triage: Triage | undefined = undefined;
  /** The content the latest gate round ran on, when the record handed it; a proof stands only on it. */
  content: Record<string, string> | null = null;
  /** How many of the flow's gate rounds found the content moved, and how many had when the proof and the live lines answered. */
  moves = 0;
  /** The round the flow last took, by its number. */
  round: number | null = null;
  /** Each time a proof answered on content its own check moved: the round the flow stood on, and the round on the moved content. */
  readonly proofMoves: { from: number | null; to: number }[] = [];
  proofHalt: Progress['proofHalt'] = null;
  provedAt: number | null = null;
  livedAt: number | null = null;
  readonly steps: Step[] = [];
  readonly asked: string[] = [];
  readonly planNotes: string[] = [];
  readonly fixNotes: string[] = [];
  readonly read: string[] = [];

  constructor(input: Input) {
    this.input = input;
    input.handed.forEach((h: Handed, at) => {
      if ('label' in h) this.answers.set(h.label, [...(this.answers.get(h.label) ?? []), { answer: h.answer, at }]);
      else this.people.push({ entry: h, at });
    });
  }

  get repos(): string[] {
    return this.input.repos.map((r) => r.name);
  }

  get liveDue(): boolean {
    return this.input.nodes.includes('live') && this.input.live.length > 0;
  }

  facts(loop: string): RoundFacts {
    return { spent: this.spent[loop]!, ...this.last[loop]! };
  }

  moved(loop: string, moved: boolean): void {
    this.last = afterMoved(this.last, loop, moved);
  }

  /** Ask one step: from the first handed answer that stands, else from an agent; none ends the flow. */
  *ask(line: Line, kind: LabelKind, parts: Record<string, string | number>, prompt: (label: string) => string, phase: string, stands: (answer: Record<string, any>) => boolean = () => true): Flow<any> {
    const label = labelOf(kind, parts);
    const node = nodeOf(kind, parts);
    const held = (this.answers.get(label) ?? []).find((h) => stands(h.answer));
    if (held) {
      this.steps.push({ label, node, at: held.at, after: line.at });
      line.at = Math.max(line.at ?? -1, held.at);
      this.cursor = Math.max(this.cursor, held.at);
      return held.answer;
    }
    this.asked.push(label);
    const answer = yield { ask: { label, kind, prompt: prompt(label), phase } };
    if (answer === null || answer === undefined) {
      this.next.push(label);
      throw new Stopped(`${label} gave no answer`);
    }
    this.steps.push({ label, node, at: null, after: line.at });
    // The record reads this step's result from a file, never from the agent: the next start takes it from the record.
    const asked = { kind, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, String(v)])) };
    if (readFromFile(asked)) {
      this.read.push(label);
      throw new Stopped(`${label} is read from the record by the next start`);
    }
    return answer;
  }

  /** Each sub-flow at once, each on a line of its own from this one; any that did not finish ends the flow. */
  *all<T>(line: Line, makers: ((sub: Line) => Flow<T>)[], what: string): Flow<T[]> {
    const subs = makers.map(() => ({ at: line.at }));
    const results: (T | null)[] = yield { all: makers.map((make, i) => make(subs[i]!)) };
    line.at = subs.reduce<number | null>((max, s) => (s.at === null ? max : Math.max(max ?? -1, s.at)), line.at);
    if (results.some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
    return results as T[];
  }

  /** The answers after the furthest one taken that are the person's at this checkpoint, in order, not yet read. */
  private answeredAt(checkpoint: Checkpoint): { entry: Person; at: number }[] {
    return this.people.filter((p) => p.at > this.cursor && !this.used.has(p.at) && 'checkpoint' in p.entry && p.entry.checkpoint === checkpoint);
  }

  private take(p: { at: number }): void {
    this.used.add(p.at);
    this.cursor = Math.max(this.cursor, p.at);
  }

  /** Whether the run holds an agent's answer recorded after the furthest one taken: the checkpoint was gone past. */
  private passed(): boolean {
    return [...this.answers.values()].some((list) => list.some((h) => h.at > this.cursor));
  }

  /** Whether a live answer holds a run of the line on the content the gate last ran on, the flow's. */
  ranOn(answer: Record<string, any>, line: string): boolean {
    return holds(answer.runs?.[line]?.contents, this.content);
  }

  /** The gate's word on a content: the latest round the record holds on it, whoever ran it. */
  wordOn(content: Record<string, string> | null | undefined): GateResult | null {
    return this.input.gate.findLast((round) => holds(round.contents, content)) ?? null;
  }

  private stop(checkpoint: Checkpoint, refusal: string[] | null = null, plan: string | null = null): never {
    this.wait = { checkpoint, refusal, plan };
    throw new Stopped(`waits at the ${checkpoint} checkpoint`);
  }

  /** The plan checkpoint: a note asks the planner again; an approval, or an answer recorded after it, goes on. */
  planCheckpoint(refused: string[] | null, label: string): 'note' | 'go' {
    if (!waits({ checkpoint: 'plan', straight: this.input.straight, drive: this.input.drive, refused: refused !== null, fixDue: false, questions: false })) return 'go';
    const answer = this.answeredAt('plan').find((p) => p.entry.person === 'note' || refused === null);
    if (answer) {
      this.take(answer);
      if (answer.entry.person !== 'note') return 'go';
      this.planNotes.push(answer.entry.text);
      return 'note';
    }
    if (this.passed()) return 'go';
    return this.stop('plan', refused, refused ? label : null);
  }

  /** The dismissals, decisions and notes for the fixer, each read once the finding it names is raised. */
  private readFindingsAnswers(): void {
    for (const { entry, at } of this.people) {
      if (this.used.has(at)) continue;
      if (entry.person === 'note' && entry.checkpoint === 'findings') this.fixNotes.push(entry.text);
      else if (entry.person === 'dismissed' && this.byId(entry.id)) this.byId(entry.id)!.dismissed = entry.why;
      else if (entry.person === 'decided' && this.byId(entry.id)?.raw === 'needs-design') this.byId(entry.id)!.decision = entry.decision;
      else continue;
      this.used.add(at);
    }
  }

  /**
   * The findings checkpoint: the answers given there are read, then an approval, or an answer recorded after it, goes
   * on. A drive's run goes on only once the decider left no question open.
   */
  findingsCheckpoint(): void {
    this.readFindingsAnswers();
    const facts = { checkpoint: 'findings' as const, straight: this.input.straight, drive: this.input.drive, refused: false, fixDue: this.fixDue(), questions: this.questions().length > 0 };
    if (!waits(facts)) return;
    if (this.input.drive) this.stop('findings');
    const approval = this.answeredAt('findings').find((p) => p.entry.person === 'approved');
    if (approval) return this.take(approval);
    if (this.passed()) return;
    this.stop('findings');
  }

  byId(id: string): Kept | undefined {
    return this.kept.find((f) => f.id === id);
  }

  fixable(node?: string): Kept[] {
    return this.kept.filter((f) => fixable({ open: isOpen(f), severity: f.severity, ...(upheld(f) ? { verdict: upheld(f) } : {}) }) && (node === undefined || f.node === node));
  }

  questions(): Kept[] {
    return this.kept.filter((f) => isOpen(f) && f.raw === 'needs-design' && f.decision === undefined);
  }

  fixDue(): boolean {
    return gateMayFix(this.redOnChange, this.facts(GATE_LOOP), this.input.rounds)
      || CHECK_NODES.some((node) => nodeMayFix(this.fixable(node).length > 0, this.facts(node), this.input.rounds));
  }

  /** The findings a check's answer raises: the blocking ones, which await the verifier, and the rest kept as notes. */
  raise(d: { node: CheckNode; agent: string; repo: string }, answer: Record<string, any>): Fresh[] {
    if (d.node === 'live') {
      // A live finding is what the record's own runs show, one per line red by its change with none open: the agent's account raises none.
      const reds = Object.entries((answer.runs ?? {}) as Record<string, { state: string; what?: string }>).filter(([, run]) => run.state === 'red').map(([line, run]) => ({ line, what: run.what! }));
      for (const red of reds) {
        if (this.kept.some((f) => isOpen(f) && f.line === red.line)) continue;
        const index = this.kept.filter((f) => f.node === 'live').length;
        this.kept.push({ id: `F${this.kept.length + 1}`, place: placeOf({ ...d, index }), ...d, severity: 'high', where: `live line ${red.line}`, what: red.what, line: red.line, raw: 'holds', fixed: false });
      }
      return [];
    }
    const reported = (answer.findings ?? []) as { severity: string; where: string; what: string }[];
    const fresh: Fresh[] = [];
    reported.forEach((r, index) => {
      if (!blocking(r)) return;
      const f: Kept = { id: `F${this.kept.length + 1}`, place: placeOf({ ...d, index }), ...d, severity: r.severity, where: r.where, what: r.what, fixed: false };
      this.kept.push(f);
      fresh.push({ place: f.place, node: d.node, agent: d.agent, repo: d.repo, severity: r.severity, where: r.where, what: r.what });
    });
    const low = [...reported.filter((r) => !blocking(r)), ...((answer.notes ?? []) as { where: string; what: string }[])];
    for (const n of low.slice(0, MAX_NOTES)) this.notes.push({ node: d.node, where: n.where, what: n.what });
    return fresh;
  }

  progress(): Progress {
    const developerNotes = { plan: [...this.planNotes], findings: [...this.fixNotes] };
    return {
      done: this.done, next: [...this.next], wait: this.wait, plan: this.plan,
      findings: this.kept.map((k) => {
        const { raw: _raw, fixed: _fixed, asked, ...f } = k;
        const verdict = upheld(k);
        const open = isOpen(k);
        return { ...f, open, ...(verdict ? { verdict } : {}), ...(open && verdict === 'needs-design' ? { question: asked ?? f.what } : {}) };
      }),
      notes: [...this.notes], rounds: { ...this.spent }, last: { ...this.last }, redOnChange: this.redOnChange,
      steps: [...this.steps], asked: [...this.asked], read: [...this.read], proofHalt: this.proofHalt, developerNotes,
    };
  }
}

const recheckerOf = (f: Kept): string => (isCheckNode(f.node) ? NODE_RECHECKER[f.node] : undefined) ?? f.agent;

function* plan(r: Run, line: Line): Flow<void> {
  let broken = 0;
  let problems: string[] = [];
  for (let attempt = 1; ; attempt++) {
    const replaced = r.plan;
    const shown = problems;
    const answer = yield* r.ask(line, 'plan', { attempt }, (label) => brief.plan(r.input, label, replaced, r.planNotes, shown), 'Plan');
    const shape = conforms(SCHEMAS.plan, { ...answer, label: labelOf('plan', { attempt }), launch: r.input.launch });
    problems = shape ? [shape] : planProblems(answer.steps as PlanStep[], r.repos);
    if (problems.length) {
      if (++broken < 2) continue;
      broken = 0;
      r.planCheckpoint(problems, labelOf('plan', { attempt }));
      continue;
    }
    broken = 0;
    r.plan = { summary: answer.summary, steps: answer.steps, ...(answer.why ? { why: answer.why } : {}) };
    if (r.planCheckpoint(null, labelOf('plan', { attempt })) === 'go') return;
  }
}

function* implement(r: Run, line: Line): Flow<void> {
  const planned = r.plan!;
  yield* r.all(line, r.repos.map((repo) => function* (sub: Line): Flow<boolean> {
    for (const [index, step] of planned.steps.entries()) {
      if (step.repo !== repo) continue;
      yield* r.ask(sub, 'implement', { step: index, agent: step.agent, repo }, (label) => brief.implement(r.input, label, planned, index), 'Implement');
    }
    return true;
  }), 'the repositories\' steps');
}

/** One gate round: the flow learns whether it is red on the change, which checks it needs, and whether it moved the content. */
function* gate(r: Run, line: Line): Flow<{ moved: boolean }> {
  const round = ++r.gateRound;
  const answer = yield* r.ask(line, 'gate', { round }, (label) => brief.gate(r.input, label), 'Gate');
  return taken(r, answer);
}

/**
 * A gate round's result taken in: whether it is red on the change, which checks it needs, and whether it moved the
 * content. Moved is read from the content this round ran on against the content of the round the flow took before it,
 * never from a round's own flag, which a round no step took would have measured instead.
 */
function taken(r: Run, answer: Record<string, any>): { moved: boolean } {
  const moved = answer.contents && r.content ? !holds(answer.contents, r.content) : answer.moved === true;
  r.redOnChange = answer.fixable === true;
  r.triage = triageFrom(answer.notNeeded ?? []);
  r.content = answer.contents ?? null;
  r.round = typeof answer.round === 'number' ? answer.round : null;
  if (moved) r.moves++;
  return { moved };
}

/** The gate's fix rounds, each the fixer then the gate, while the rules give it one. */
function* gateRounds(r: Run, line: Line): Flow<void> {
  while (gateMayFix(r.redOnChange, r.facts(GATE_LOOP), r.input.rounds)) {
    const round = r.spent[GATE_LOOP]! + 1;
    yield* r.ask(line, 'fix', { node: GATE_LOOP, round }, (label) => brief.fixGate(r.input, label, r.fixNotes), 'Gate');
    r.spent[GATE_LOOP] = round;
    r.moved(GATE_LOOP, (yield* gate(r, line)).moved);
  }
}

/** The given nodes' needed agents at once; the blocking findings they raise, each at its place. */
function* checks(r: Run, line: Line, nodes: readonly CheckNode[], pass: number): Flow<Fresh[]> {
  const dispatched = nodes.flatMap((node) => dispatches(node, r.repos, r.triage, r.liveDue).map((d) => ({ node, ...d })));
  // A proof stands only on a content the gate has a word on: the one its last round in the flow ran on, or another a round the record holds ran on.
  // A live check stands only once every line has a run on the content the gate last ran on before it.
  const stands = (node: CheckNode) => (answer: Record<string, any>) => (node === 'prove' ? holds(answer.content, r.content) || r.wordOn(answer.content) !== null
    : node === 'live' ? r.input.live.every((l) => r.ranOn(answer, l.id)) : true);
  const answers = yield* r.all(line, dispatched.map((d) => (sub: Line) =>
    r.ask(sub, 'check', { ...d, pass }, (label) => brief.check(r.input, label, d.node, d.repo, r.plan), 'Check', stands(d.node))), 'the checks');
  const proof = answers[dispatched.findIndex((d) => d.node === 'prove')];
  if (proof?.content && !holds(proof.content, r.content)) {
    const word = r.wordOn(proof.content)!;
    r.proofMoves.push({ from: r.round, to: word.round });
    taken(r, word);
  }
  if (nodes.includes('prove')) r.provedAt = r.moves;
  if (nodes.includes('live')) r.livedAt = r.moves;
  return dispatched.flatMap((d, k) => r.raise(d, answers[k]!));
}

/** One verifier on the new blocking findings, when there are any. */
function* verdicts(r: Run, line: Line, fresh: readonly Fresh[], pass: number): Flow<void> {
  if (!fresh.length) return;
  const answer = yield* r.ask(line, 'verdict', { pass }, (label) => brief.verdict(r.input, label, fresh), 'Verify');
  for (const [named, v] of Object.entries<any>(answer.verdicts ?? {})) {
    // A place is the same in every pass that runs the check: it names only a finding this pass raised.
    const found = r.byId(named) ?? r.kept.findLast((f) => f.place === named && fresh.some((x) => x.place === named));
    if (!found || !isOpen(found)) continue;
    if (v.refutedBy && LOCATION.test(String(v.refutedBy))) found.raw = 'refuted';
    else if (v.needsDesign) {
      found.raw = 'needs-design';
      found.asked = String(v.needsDesign);
    } else found.raw = 'holds';
  }
}

/** Each finding answered again by its rechecker, by id; the ids that stand fixed, which a live line's recorded run alone answers. */
function* recheck(r: Run, line: Line, node: string, round: number, handed: readonly Kept[]): Flow<Set<string>> {
  const groups = new Map<string, Kept[]>();
  for (const f of handed) groups.set(`${recheckerOf(f)}:${f.repo}`, [...(groups.get(`${recheckerOf(f)}:${f.repo}`) ?? []), f]);
  const answers = yield* r.all(line, [...groups.values()].map((group) => (sub: Line) =>
    r.ask(sub, 'recheck', { node, agent: recheckerOf(group[0]!), repo: group[0]!.repo, round }, (label) => brief.recheck(r.input, label, node, group), 'Fix')), 'the rechecks');
  const ids = new Set(handed.map((f) => f.id));
  return new Set(answers.flatMap((a) => ((a.answers ?? []) as { id: string; status: string }[]).filter((x) => {
    if (!ids.has(x.id)) return false;
    const lineOf = r.byId(x.id)?.line;
    return a.runs && lineOf !== undefined ? r.ranOn(a, lineOf) && a.runs[lineOf].state === 'green' : x.status === 'fixed';
  }).map((x) => x.id)));
}

/** Each checking node's fix rounds, in the nodes' order, while the rules give it one. */
function* fixRounds(r: Run, line: Line): Flow<void> {
  for (const node of CHECK_NODES) {
    let open = r.fixable(node);
    while (nodeMayFix(open.length > 0, r.facts(node), r.input.rounds)) {
      const round = r.spent[node]! + 1;
      const handed = open;
      yield* r.ask(line, 'fix', { node, round }, (label) => brief.fix(r.input, label, node, handed, r.fixNotes), 'Fix');
      r.spent[node] = round;
      const { moved } = yield* gate(r, line);
      r.moved(node, moved);
      const fixed = yield* recheck(r, line, node, round, handed);
      // A fix stands only once the gate after it found the content moved.
      if (moved) for (const id of fixed) r.byId(id)!.fixed = true;
      open = handed.filter((f) => !f.fixed);
      r.last = { ...r.last, [node]: { ...r.last[node]!, progress: progressOf({ moved, answered: true, fixed: fixed.size > 0 }) } };
    }
  }
}

/** The proof and the live lines taken again once a round moved the content since they answered; whether either was. */
function* again(r: Run, line: Line, pass: number): Flow<boolean> {
  let prove = r.provedAt !== null && r.provedAt !== r.moves;
  // A prover that moves the content each time it is asked would be asked for ever: past the run's rounds it is not asked again, and the run publishes unproved.
  if (prove && !proofMayRepeat(r.proofMoves.length, r.input.rounds)) {
    r.proofHalt = { times: r.proofMoves.length, ...r.proofMoves.at(-1)! };
    prove = false;
  }
  const live = r.liveDue && r.livedAt !== null && r.livedAt !== r.moves;
  if (prove) yield* verdicts(r, line, yield* checks(r, line, ['prove'], pass), pass);
  if (live) yield* checks(r, line, ['live'], pass);
  return prove || live;
}

function* order(r: Run): Flow<void> {
  const line: Line = { at: null };
  yield* plan(r, line);
  yield* implement(r, line);
  yield* gate(r, line);
  yield* gateRounds(r, line);
  yield* verdicts(r, line, yield* checks(r, line, CHECK_NODES, 1), 1);
  r.findingsCheckpoint();
  for (let pass = 2; ; pass++) {
    yield* gateRounds(r, line);
    yield* fixRounds(r, line);
    yield* gateRounds(r, line);
    if (yield* again(r, line, pass)) continue;
    // The latest round the record holds, a session's after the flow's own, is the gate's word on the content as it stands.
    const latest = r.input.gate.at(-1);
    if (latest && !holds(latest.contents, r.content)) {
      taken(r, latest);
      continue;
    }
    if (!r.input.drive) return;
    // A drive's run waits for the decider on a question the proof taken again raised, and fixes what it decided.
    r.findingsCheckpoint();
    if (!r.fixDue()) return;
  }
}

/** The run's flow over its input: where it ends, for want of an answer or at its end, and what it read on the way. */
export function* flow(input: Input): Flow<Progress> {
  const r = new Run(input);
  try {
    yield* order(r);
    r.done = true;
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
  }
  return r.progress();
}
