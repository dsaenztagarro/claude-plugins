// The one reading of a pass. The record holds facts: the run's launch, each
// workflow start, what each agent answered, each gate round and live run, and
// what a person answered. Every judgement about the run is derived here, when
// it is read, and every reader asks this view rather than folding the events
// itself.
//
// Where the run stands is never folded here: the view hands the answers that
// stand to the run's own flow, the one the workflow runs, with a driver that
// starts no agent, and reads off where it ended and what it found on the way.
// An answer stands when it comes from the agent type its label names, in the
// shape the answer contract gives its kind; what an agent could misreport is
// taken from the record instead: a gate round's result from the gate's own
// file, a live line's state from its recorded run.
import fs from 'node:fs';
import type { GateResult, Handed, Input } from '../../workflows/src/args.mts';
import { flow, type Finding, type Plan, type Progress } from '../../workflows/src/flow.mts';
import { replay } from '../../workflows/src/runtime.mts';
import { SCHEMAS, conforms } from './answer-contract.mts';
import { agentTypeOf, parseLabel, readFromFile } from './labels.mts';
import { CHECK_NODES, NODE_RECHECKER, PLUGIN, isCheckNode, shellWord, type Checkpoint, type Kind } from './model.mts';
import { liveFile, roundFile, type Event, type Repo, type RunRecord } from './record.mts';
import { fixable as isFixable } from './rules/blocking.mts';
import { redOnChange } from './rules/fault.mts';
import { holds } from './rules/proof.mts';
import { describeRed, lineState, type Fault, type LineState, type LiveLine, type LiveRun } from './rules/live.mts';
import { GATE_LOOP, NO_ROUND, gateMayFix, nodeMayFix, stopOf, type LastRound, type RoundFacts } from './rules/rounds.mts';
import { notNeeded, triageOf } from './rules/triage.mts';

export type { Finding, Progress };

export type State = 'open' | 'waiting' | 'finished' | 'closed' | 'abandoned';

/** What the live node reads of the pass: the lines the record took from the brief, and where each stands on the code as the gate last ran it. */
export interface Live {
  /** Whether the lines were taken from the brief: they are taken once, before the first launch. */
  recorded: boolean;
  lines: LiveLine[];
  /** The developer's latest approval of the lines, by the digest of what they read; null until given. */
  approval: { digest: string; by: string; lines: Record<string, string> } | null;
  /** Checks of the design that lack an oracle or a command: open points, never live checks. */
  openPoints: string[];
  state: Record<string, LineState>;
  /** The latest recorded run of each line, whatever content it ran on. */
  runs: Record<string, LiveRun | null>;
  /** Lines red by their change: a fixer's to mend. */
  red: LiveLine[];
  /** Lines red by their environment: no fixer is sent. */
  environment: { line: LiveLine; fault: Fault }[];
  /** Every line has a run on the content the gate last ran on. */
  settled: boolean;
}

/** A gate round as the gate wrote it, and where in the pass it ran. */
export interface GateRound {
  round: number; at: number; green: boolean;
  problems: { repo: string; step: string }[]; environment: { repo: string; step: string }[];
  /** Per repository, the content id the round ran on. */
  contents: Record<string, string>; moved: boolean;
  /** Absent from a round written before the gate recorded them: such a round has no triage. */
  changed?: Record<string, string[]>; tests?: Record<string, string[]>;
}

/** The run's one launch: the terms its first `args` fixed, and the workflow's latest start under its id. */
export interface Launch { id: string; nodes: string[]; rounds: number; started: Event | null }

export interface View {
  key: string;
  terms: { kind: Kind; rounds: number };
  repos: Repo[];
  ended: 'closed' | 'abandoned' | null;
  plan: Plan | null;
  live: Live;
  launch: Launch | null;
  /** Where the run's flow ends over the answers that stand, for a start that stops for a person, and what it found on the way. */
  progress: Progress;
  /** Each answer of the launch that does not stand, with why. */
  refused: string[];
  /** Why the latest plan was refused, while the run waits for a note on it; null otherwise. */
  planRefusal: string[] | null;
  /** The latest gate round of the pass, whoever ran it, or null. */
  latest: GateRound | null;
  findings: Finding[];
  /** The low findings, kept for the pull request's Notes. */
  noteFindings: { node: string; where: string; what: string }[];
  /** The repositories the latest gate round found holding no change from their base: publish leaves them out. */
  unchanged: string[];
  /** The repositories publish left out as holding no change, by the fact it recorded for each: they need nothing. */
  noChange: string[];
  /** Each commit publish wrote, with its repository, branch and content, recorded before it pushed it. */
  committed: { repo: string; branch: string; commit: string; content: string }[];
  /** Each repository's latest published pull request, the one commit publish wrote, and the content it holds. */
  published: { repo: string; url: string; commit: string; content: string; draft: boolean }[];
  /** What the developer said at each checkpoint the flow read. */
  developerNotes: Record<Checkpoint, string[]>;
  /** Each node's wall-clock in seconds, in the order the flow first took a step of it. */
  wallClock: { node: string; seconds: number }[];
  rounds(node: string): number;
  open(node?: string): Finding[];
  /** The open findings a fixer may take: the verifier upheld each, or the question it sent back was decided. */
  fixable(node?: string): Finding[];
  /** The open findings the verifier sent back as a question for the developer, none of them decided yet. */
  questions: Finding[];
  /** The latest round is red by a step of the change's own. */
  redOnChange: boolean;
  /** The gate is red by the change's own steps and a fix round for it may still run. */
  gateToFix: boolean;
  /** The nodes that may still have a fix round. */
  nodesToFix: string[];
  /** The proof not taken again, the prover having moved the content more times than the run has rounds: how many, and the files its last move left. */
  proofHalt: { times: number; files: string[] } | null;
  /** Each loop's last fix round, `verify` the gate's. */
  lastRounds: Record<string, LastRound>;
  /** A loop's rounds as its next fix round would see them. */
  roundFacts(loop: string): RoundFacts;
  /** Why a loop with something still open stopped, or null. */
  stop(loop: string): 'limit' | 'no-progress' | null;
  waitingAt: Checkpoint | null;
  state: State;
  /** What a start of the flow is handed: the run's terms and the answers that stand, in the record's order. */
  input(scripts: string, straight: boolean): Input;
  /** Where the flow ends over the same answers for a start that is straight or not. */
  progressFor(straight: boolean): Progress;
}

/** The gate's own result for a round, or null when it wrote none. */
export function gateResult(record: RunRecord, round: number): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(roundFile(record.folder, round), 'utf-8'));
  } catch {
    return null;
  }
}

/** The result `live.mts` wrote for a run, or null when it wrote none. */
export function liveResult(record: RunRecord, n: number): LiveRun | null {
  try {
    return JSON.parse(fs.readFileSync(liveFile(record.folder, n), 'utf-8'));
  } catch {
    return null;
  }
}

/** The checking nodes a run has: `live` only when its design has live checks. */
export const nodesOf = (lines: readonly LiveLine[]): string[] => CHECK_NODES.filter((node) => node !== 'live' || lines.length > 0);

const without = ({ label: _label, launch: _launch, ...rest }: Record<string, any>) => rest;

export function view(record: RunRecord): View {
  const pass = record.pass();
  const of = (event: string) => pass.filter((e) => e.event === event);
  const last = (event: string, where: (e: Event) => boolean = () => true) => pass.findLast((e) => e.event === event && where(e));
  const terms = record.terms;
  const repos = record.repos();

  const ran = pass.flatMap((e, index) => (e.event === 'gate-ran' ? [{ e, index }] : []));
  const rounds: GateRound[] = ran.flatMap(({ e, index }) => {
    const result = gateResult(record, e.round);
    return result ? [{ ...result, at: index } as GateRound] : [];
  });
  const lastRan = ran.at(-1);
  const latest = lastRan ? rounds.find((r) => r.at === lastRan.index) ?? null : null;
  /** Every round as the flow reads it: the gate's own result, by the round's number. */
  const gateRounds: GateResult[] = rounds.map((r) => ({ round: r.round, green: r.green, moved: r.moved, fixable: redOnChange(r), notNeeded: notNeeded(triageOf(r)), contents: r.contents }));

  const liveFact = last('live-lines');
  const liveLines: LiveLine[] = liveFact?.lines ?? [];
  /** Each line's latest run before `at`, and where it stands on the content `now`: the gate's latest round's, or, for an answer, the run's own, which the flow holds to the content the gate last ran on before the step. */
  const liveAt = (at: number, now: (ranOn: Record<string, string> | null) => Record<string, string> | null) => Object.fromEntries(liveLines.map((l) => {
    const made = pass.findLast((e, index) => index < at && e.event === 'live-ran' && e.line === l.id);
    const result = made ? liveResult(record, made.n) : null;
    return [l.id, { made, result, state: lineState(l, result, made?.contents ?? null, now(made?.contents ?? null)) }];
  }));
  /** Each line's latest run before an answer, by the content it ran on and what its oracle says of it. */
  const runsAt = (at: number) => {
    const states = liveAt(at, (ranOn) => ranOn);
    return Object.fromEntries(liveLines.map((l) => [l.id, { contents: states[l.id]!.made?.contents ?? null, state: states[l.id]!.state, ...(states[l.id]!.state === 'red' ? { what: describeRed(l, states[l.id]!.result!, states[l.id]!.made!.n) } : {}) }]));
  };
  const now = liveAt(pass.length, () => latest?.contents ?? null);
  const liveState = Object.fromEntries(liveLines.map((l) => [l.id, now[l.id]!.state]));
  const approved = last('live-approved');
  const live: Live = {
    recorded: liveFact !== undefined, lines: liveLines,
    approval: approved ? { digest: approved.digest, by: approved.by, lines: approved.lines ?? {} } : null, openPoints: liveFact?.open ?? [], state: liveState,
    runs: Object.fromEntries(liveLines.map((l) => [l.id, now[l.id]!.result])),
    red: liveLines.filter((l) => liveState[l.id] === 'red'),
    environment: liveLines.filter((l) => liveState[l.id] === 'environment').map((line) => ({ line, fault: now[line.id]!.result!.fault! })),
    settled: liveLines.every((l) => liveState[l.id] !== 'none'),
  };

  const launchEvent = last('launch');
  const launch: Launch | null = launchEvent
    ? { id: launchEvent.id, nodes: launchEvent.nodes, rounds: launchEvent.rounds, started: last('workflow-started', (e) => e.args?.launch === launchEvent.id) ?? null }
    : null;

  // The answers that stand, and the person's, in the order the record holds them; `where` is each one's place in the pass.
  const handed: Handed[] = [];
  const where: number[] = [];
  const refused: string[] = [];
  const take = (h: Handed, at: number) => {
    handed.push(h);
    where.push(at);
  };
  pass.forEach((e, at) => {
    if (e.event === 'developer-note') return take({ person: 'note', checkpoint: e.checkpoint, text: e.text }, at);
    if (e.event === 'approved') return take({ person: 'approved', checkpoint: e.checkpoint }, at);
    if (e.event === 'dismissed') return take({ person: 'dismissed', id: e.id, why: e.why }, at);
    if (e.event === 'decided') return take({ person: 'decided', id: e.id, decision: e.decision }, at);
    if (e.event !== 'answer' || !launch || e.output?.launch !== launch.id) return;
    const text = String(e.output?.label ?? '');
    const label = parseLabel(text);
    if (!label) return void refused.push(`${text || 'an answer with no label'}: no label of this run`);
    if (e.agentType !== agentTypeOf(label)) return void refused.push(`${text}: answered by ${e.agentType}, not ${agentTypeOf(label)}`);
    if (label.kind === 'recheck') {
      const node = label.parts.node!;
      const due = isCheckNode(node) ? `${PLUGIN}:${NODE_RECHECKER[node]}` : null;
      if (e.agentType !== due) return void refused.push(`${text}: ${node} is rechecked by ${due ?? 'no agent'}, not ${e.agentType}`);
    }
    const wrong = conforms(SCHEMAS[label.kind], e.output);
    if (wrong) return void refused.push(`${text}: ${wrong}`);
    const answer = without(e.output);
    // A proof stands only on a content the gate has a word on: one answered on content no round ran on waits for a round there.
    if (label.kind === 'check' && label.parts.agent === 'prover' && !rounds.some((r) => holds(r.contents, e.content))) {
      return void refused.push(`${text}: answered on content no gate round ran on, which a check left or changed: \`gate.mts round ${shellWord(record.key)}\` gives the gate's word on it`);
    }
    if (!readFromFile(label)) return take({ label: text, answer: { ...answer, ...(e.content ? { content: e.content } : {}) } }, at);
    switch (label.kind) {
      case 'gate': {
        // A gate round's result is the gate's own file, for the round the answer names.
        const named = gateRounds.find((round) => round.round === e.output.round);
        if (!named) return void refused.push(`${text}: names round ${e.output.round}, which the record does not hold`);
        return take({ label: text, answer: named }, at);
      }
      case 'check':
        // A live finding is what a recorded run shows, never what the agent says of it: the flow holds each run to the content the gate last ran on.
        return take({ label: text, answer: { runs: runsAt(at), ...(e.content ? { content: e.content } : {}) } }, at);
      default:
        return take({ label: text, answer: { answers: answer.answers, runs: runsAt(at) } }, at);
    }
  });

  const input = (scripts: string, start: boolean): Input => ({
    key: record.key, launch: launch?.id ?? '-', kind: terms.kind, rounds: launch?.rounds ?? terms.rounds, nodes: launch?.nodes ?? nodesOf(liveLines),
    straight: start, drive: record.drive !== null, folder: record.folder, scripts, repos,
    paths: { brief: record.paths.brief, plan: record.paths.plan, gate: record.paths.gate, ws: record.paths.ws }, live: liveLines, handed: [...handed], gate: gateRounds,
  });
  const progressFor = (start: boolean) => replay(flow(input('-', start)));
  // Where a run waits is where a start that stops for a person would: every verb that answers a checkpoint reads it here.
  const progress = progressFor(false);

  const findings = progress.findings;
  const openOf = (node?: string) => findings.filter((f) => f.open && (node === undefined || f.node === node));
  const fixable = (node?: string) => findings.filter((f) => isFixable(f) && (node === undefined || f.node === node));
  const questions = findings.filter((f) => f.open && f.verdict === 'needs-design');
  const spent = progress.rounds;
  const roundsOf = (loop: string) => spent[loop] ?? 0;
  const lastRounds = progress.last;
  const roundFacts = (loop: string): RoundFacts => ({ spent: roundsOf(loop), ...(lastRounds[loop] ?? NO_ROUND) });
  const red = redOnChange(latest);
  const gateToFix = latest !== null && gateMayFix(red, roundFacts(GATE_LOOP), terms.rounds);
  const nodesToFix = CHECK_NODES.filter((node) => nodeMayFix(fixable(node).length > 0, roundFacts(node), terms.rounds));
  const stop = (loop: string) => stopOf(loop === GATE_LOOP ? red : fixable(loop).length > 0, roundFacts(loop), terms.rounds);

  // A node's wall-clock: the union of its steps' spans, each from the answer before it on its line, or the start that asked it, to its own.
  const time = (at: number) => Date.parse(pass[at]!.at);
  const startedBefore = (at: number) => pass.findLast((e, index) => index < at && e.event === 'workflow-started' && e.args?.launch === launch?.id);
  const spans = new Map<string, [number, number][]>();
  for (const step of progress.steps) {
    if (step.at === null) continue;
    const at = where[step.at]!;
    const from = Math.max(step.after === null ? -Infinity : time(where[step.after]!), startedBefore(at) ? Date.parse(startedBefore(at)!.at) : -Infinity);
    const end = time(at);
    spans.set(step.node, [...(spans.get(step.node) ?? []), [Number.isFinite(from) ? Math.min(from, end) : end, end]]);
  }
  const wallClock = [...spans.entries()].map(([node, list]) => {
    let total = 0;
    let reach = -Infinity;
    for (const [from, to] of list.sort((a, b) => a[0] - b[0])) {
      const start = Math.max(from, reach);
      if (to > start) total += to - start;
      reach = Math.max(reach, to);
    }
    return { node, seconds: Math.round(total / 1000) };
  });

  /** The files a move left: those the round on the moved content found changed that the round before it did not. */
  const haltOf = (halt: Progress['proofHalt']) => {
    if (!halt) return null;
    const changed = (round: number | null) => Object.values(rounds.find((r) => r.round === round)?.changed ?? {}).flat();
    const before = new Set(changed(halt.from));
    return { times: halt.times, files: changed(halt.to).filter((file) => !before.has(file)) };
  };
  const ended = record.ended();
  const state: State = ended ?? (progress.wait ? 'waiting' : progress.done ? 'finished' : 'open');

  // Per repository, what the latest publish did with it: published it, or left it out as holding no change.
  const outcomes = new Map(pass.filter((e) => e.event === 'published' || e.event === 'unchanged').map((e) => [e.repo as string, e]));

  return {
    key: record.key, terms: { kind: terms.kind, rounds: launch?.rounds ?? terms.rounds }, repos, ended, plan: progress.plan, live, launch, progress, refused,
    planRefusal: progress.wait?.refusal ?? null, latest, findings,
    noteFindings: progress.notes,
    unchanged: latest?.changed ? repos.filter((r) => latest.changed![r.name]?.length === 0).map((r) => r.name) : [],
    noChange: [...outcomes.entries()].filter(([, e]) => e.event === 'unchanged').map(([repo]) => repo),
    committed: of('committed').map((e) => ({ repo: e.repo as string, branch: e.branch as string, commit: e.commit as string, content: e.content as string })),
    published: [...outcomes.values()].filter((e) => e.event === 'published').map((e) => ({ repo: e.repo as string, url: e.url as string, commit: e.commit as string, content: e.content as string, draft: e.draft === true })),
    developerNotes: progress.developerNotes, wallClock, proofHalt: haltOf(progress.proofHalt),
    rounds: roundsOf, open: openOf, fixable, questions, redOnChange: red, gateToFix, nodesToFix, lastRounds, roundFacts, stop,
    waitingAt: progress.wait?.checkpoint ?? null, state, input, progressFor,
  };
}
