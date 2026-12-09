// The one reading of a pass. The record holds facts: what was printed and
// started, what each agent answered, each gate round and each live run. Every
// judgement about the run is derived here, when it is read, and every reader
// asks this view rather than folding the events itself.
//
// Two readers that each fold the events will one day disagree about where the
// run is, and a judgement written down when it was made goes stale as soon as
// a later fact changes it. Both are kept out by having one place that reads.
// What each judgement is, the rules under rules/ say; the view hands them the
// facts.
import fs from 'node:fs';
import { CHECK_NODES, isCheckNode, type Checkpoint, type Kind, type Leg } from './model.mts';
import { labelOf } from './labels.mts';
import { liveFile, roundFile, type Event, type Repo, type RunRecord } from './record.mts';
import { fixable as isFixable } from './rules/blocking.mts';
import { checkpointAfter } from './rules/checkpoint.mts';
import { dispatches, triageOf, type Triage } from './rules/triage.mts';
import { complete as legComplete, gateRemains, remainingNodes, remainingOf, triageFor, type Remaining as RemainingOf } from './rules/remaining.mts';
import { holds } from './rules/proof.mts';
import { redOnChange } from './rules/fault.mts';
import { lineState, type Fault, type LineState, type LiveLine, type LiveRun } from './rules/live.mts';
import { GATE_LOOP, NO_ROUND, afterMoved, gateMayFix, nodeMayFix, progressOf, stopOf, type LastRound, type RoundFacts } from './rules/rounds.mts';

export { remainingNodes };

export type State = 'open' | 'waiting' | 'finished' | 'closed' | 'abandoned';

export interface Finding {
  id: string; place: string; node: string; agent: string; repo: string; severity: string; where: string; what: string;
  /** The launch whose check reported it. */
  launch?: string;
  open: boolean;
  /** The verifier's answer, when it gave one. */
  verdict?: 'holds' | 'refuted' | 'needs-design';
  question?: string;
  /** What the developer or the decider decided of the question; the finding then stands as upheld, and the fixer is handed it. */
  decision?: string;
  dismissed?: string;
  /** The live line it was raised for, when it came from the live node. */
  line?: string;
}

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

/**
 * A fix round, and whether the content moved in it: read from the first gate round after the fixer answered, the
 * round that ran on its work. Null while no round has followed: not known yet, which is not the same as nothing.
 */
export interface FixRound { node: string; round: number; moved: boolean | null }

/** What remains of a build leg, as rules/remaining.mts reads it. */
export type Remaining = RemainingOf<Finding>;

/** The latest launch, and where in the pass it was printed. */
export interface Launch {
  event: Event;
  /** Where in the pass it was printed: what comes before belongs to an earlier launch. */
  since: number;
  ingested: boolean;
  started: Event | null;
}

export interface LaunchTimes { id: string; leg: Leg; printed: string; started: string | null; ingested: string | null }

export interface View {
  key: string;
  terms: { kind: Kind; rounds: number; straight: boolean };
  repos: Repo[];
  ended: 'closed' | 'abandoned' | null;
  plan: { summary: string; steps: unknown[]; why?: string } | null;
  /** What remains of the build leg. */
  remaining: Remaining;
  live: Live;
  launch: Launch | null;
  /** Every launch of the pass, in order, with when it was printed, started and ingested. */
  launches: LaunchTimes[];
  /** Why the latest plan was refused at ingest, while no plan has been taken since; null otherwise. */
  planRefusal: string[] | null;
  /** The latest gate round of the pass, whoever ran it, or null. */
  latest: GateRound | null;
  fixRounds: FixRound[];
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
  /** The refused plan was answered: a note at the plan checkpoint came after the refusal. */
  planAnswered: boolean;
  /** What the developer said at each checkpoint. */
  developerNotes: Record<Checkpoint, string[]>;
  finished(node: string): boolean;
  complete(leg: Leg): boolean;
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
  /** Each loop's last fix round, `verify` the gate's. */
  lastRounds: Record<string, LastRound>;
  /** A loop's rounds as its next fix round would see them. */
  roundFacts(loop: string): RoundFacts;
  /** Why a loop with something still open stopped, or null. */
  stop(loop: string): 'limit' | 'no-progress' | null;
  /** Which checks the change needs, from the latest gate round; undefined while every check is needed. */
  triage: Triage | undefined;
  nextLeg: Leg | null;
  waitingAt: Checkpoint | null;
  checkpointDue: Checkpoint | null;
  state: State;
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

export function view(record: RunRecord): View {
  const pass = record.pass();
  const of = (event: string) => pass.filter((e) => e.event === event);
  const last = (event: string, where: (e: Event) => boolean = () => true) => pass.findLast((e) => e.event === event && where(e));
  const at = (e: Event | undefined) => (e ? pass.indexOf(e) : -1);
  const terms = record.terms;
  const repos = record.repos();

  const ran = pass.flatMap((e, index) => (e.event === 'gate-ran' ? [{ e, index }] : []));
  const rounds: GateRound[] = ran.flatMap(({ e, index }) => {
    const result = gateResult(record, e.round);
    return result ? [{ ...result, at: index } as GateRound] : [];
  });
  const lastRan = ran.at(-1);
  const latest = lastRan ? rounds.find((r) => r.at === lastRan.index) ?? null : null;

  const liveFact = last('live-lines');
  const liveLines: LiveLine[] = liveFact?.lines ?? [];
  const liveRan = Object.fromEntries(liveLines.map((l) => [l.id, of('live-ran').findLast((e) => e.line === l.id)]));
  const liveRuns = Object.fromEntries(liveLines.map((l) => [l.id, liveRan[l.id] ? liveResult(record, liveRan[l.id]!.n) : null]));
  const liveState = Object.fromEntries(liveLines.map((l) => [l.id, lineState(l, liveRuns[l.id]!, liveRan[l.id]?.contents ?? null, latest?.contents ?? null)]));
  const approved = last('live-approved');
  const live: Live = {
    recorded: liveFact !== undefined, lines: liveLines,
    approval: approved ? { digest: approved.digest, by: approved.by, lines: approved.lines ?? {} } : null, openPoints: liveFact?.open ?? [], state: liveState, runs: liveRuns,
    red: liveLines.filter((l) => liveState[l.id] === 'red'),
    environment: liveLines.filter((l) => liveState[l.id] === 'environment').map((line) => ({ line, fault: liveRuns[line.id]!.fault! })),
    settled: liveLines.every((l) => liveState[l.id] !== 'none'),
  };

  const fixRounds: FixRound[] = of('fix-round').map((e) => {
    const answered = pass.findLastIndex((a) => a.event === 'answer' && a.output?.label === labelOf('fix', { node: e.node, round: e.round }));
    const after = answered < 0 ? undefined : rounds.find((r) => r.at > answered);
    return { node: e.node, round: e.round, moved: after ? after.moved : null };
  });
  const fixMoved = (node: string, round: number) => fixRounds.find((f) => f.node === node && f.round === round)?.moved === true;

  const verdicts = new Map(of('verdict').map((e) => [e.id as string, e]));
  const rechecks = of('recheck');
  const fixed = new Set(rechecks.filter((e) => e.status === 'fixed' && fixMoved(e.node, e.round)).map((e) => e.id as string));
  const dismissed = new Map(of('dismissed').map((e) => [e.id as string, e.why as string]));
  const decided = new Map(of('decided').map((e) => [e.id as string, e.decision as string]));
  const findings: Finding[] = of('finding').map((e) => {
    const verdict = verdicts.get(e.id);
    const open = !fixed.has(e.id) && !dismissed.has(e.id) && verdict?.verdict !== 'refuted';
    // A decision answers the question the verifier sent back, so the finding stands as upheld.
    const decision = verdict?.verdict === 'needs-design' ? decided.get(e.id) : undefined;
    const upheld = decision === undefined ? verdict?.verdict : 'holds';
    return {
      id: e.id, place: e.place, ...(e.launch ? { launch: e.launch } : {}), node: e.node, agent: e.agent, repo: e.repo, severity: e.severity, where: e.where, what: e.what, open,
      ...(upheld ? { verdict: upheld } : {}),
      ...(decision === undefined ? {} : { decision }),
      ...(open && upheld === 'needs-design' ? { question: verdict!.question as string } : {}),
      ...(dismissed.has(e.id) ? { dismissed: dismissed.get(e.id) } : {}),
      ...(e.line ? { line: e.line as string } : {}),
    };
  });
  const openOf = (node?: string) => findings.filter((f) => f.open && (node === undefined || f.node === node));
  const fixable = (node?: string) => findings.filter((f) => isFixable(f) && (node === undefined || f.node === node));
  const questions = findings.filter((f) => f.open && f.verdict === 'needs-design');
  const roundsOf = (node: string) => fixRounds.filter((f) => f.node === node).length;

  // Each loop's last round, folded in the order the rounds ran.
  let lastRounds: Record<string, LastRound> = {};
  for (const f of fixRounds) {
    lastRounds = afterMoved(lastRounds, f.node, f.moved);
    if (f.node === GATE_LOOP) continue;
    const answered = rechecks.filter((e) => e.node === f.node && e.round === f.round);
    const progress = progressOf({ moved: f.moved, answered: answered.length > 0, fixed: answered.some((e) => e.status === 'fixed') });
    lastRounds = { ...lastRounds, [f.node]: { ...lastRounds[f.node]!, progress } };
  }
  const roundFacts = (loop: string): RoundFacts => ({ spent: roundsOf(loop), ...(lastRounds[loop] ?? NO_ROUND) });

  const planned = last('plan');
  const plan = planned?.plan ?? null;
  const done = new Set(of('step-done').map((e) => e.step));
  /** Where the answer an event was ingested from arrived: a gate round or a check is about the code as it was then. */
  const answeredAt = (label: string, ingested: Event) =>
    pass.findLastIndex((a, index) => index < at(ingested) && a.event === 'answer' && a.output?.label === label);
  // A gate round or a check counts for the change only after the last step of it arrived.
  const changed = Math.max(-1, ...of('step-done').map((e) => answeredAt(labelOf('implement', { step: e.step, agent: e.agent, repo: e.repo }), e)));
  const answeredChecks = of('checked').filter((e) => {
    const answered = answeredAt(labelOf('check', { node: e.node, agent: e.agent, repo: e.repo }), e);
    return answered > changed && !(e.node === 'live' && !live.settled);
  });
  // A proof counts only on the content the gate last ran on; one on any other content, or on none recorded, is taken again.
  const checked = answeredChecks.filter((e) => e.node !== 'prove' || holds(e.content, latest?.contents));
  const steps: number[] = plan ? plan.steps.map((_: unknown, i: number) => i).filter((i: number) => !done.has(i)) : [];
  const implemented = plan !== null && plan.steps.length > 0 && steps.length === 0;
  const gated = implemented && rounds.some((r) => r.at > changed);
  const triage = triageFor(gateRemains(steps, gated), triageOf(latest));
  const repoNames = repos.map((r) => r.name);
  const finished = (node: string): boolean => {
    if (node === 'clone') return last('cloned') !== undefined;
    if (node === 'plan') return plan !== null;
    if (node === 'implement') return implemented;
    if (node === 'verify') return gated;
    if (isCheckNode(node)) return dispatches(node, repoNames, triage, liveLines.length > 0).every((d) => checked.some((e) => e.node === node && e.agent === d.agent && e.repo === d.repo));
    return false;
  };
  const remainingAfter = (answered: Event[]) => remainingOf({
    steps,
    gatedSinceChange: gated,
    needed: CHECK_NODES.flatMap((node) => dispatches(node, repoNames, triage, liveLines.length > 0).map((d) => labelOf('check', { node, ...d }))),
    answered: new Set(answered.map((e) => labelOf('check', { node: e.node, agent: e.agent, repo: e.repo }))),
    findings,
  });
  const remaining = remainingAfter(checked);
  const complete = (leg: Leg) => legComplete(leg, plan !== null, remaining);
  /** The build leg lacks only a proof taken on other content: a fix leg due first ends by proving again. */
  const lacksOnlyTheProof = !complete('build') && legComplete('build', plan !== null, remainingAfter(answeredChecks));

  const red = redOnChange(latest);
  const gateToFix = latest !== null && gateMayFix(red, roundFacts(GATE_LOOP), terms.rounds);
  const nodesToFix = CHECK_NODES.filter((node) => nodeMayFix(fixable(node).length > 0, roundFacts(node), terms.rounds));
  const stop = (loop: string) => stopOf(loop === GATE_LOOP ? red : fixable(loop).length > 0, roundFacts(loop), terms.rounds);
  const replan = at(last('developer-note', (e) => e.checkpoint === 'plan')) > at(planned);
  const fixDue = gateToFix || nodesToFix.length > 0;
  const nextLeg: Leg | null = !planned || replan ? 'plan' : fixDue && lacksOnlyTheProof ? 'fix' : !complete('build') ? 'build' : fixDue ? 'fix' : null;

  const printed = last('launch');
  const since = at(printed);
  const after = (e: Event) => at(e) > since;
  const launch: Launch | null = printed
    ? {
      event: printed,
      since,
      ingested: of('ingested').some((e) => e.launch === printed.id && after(e)),
      started: last('workflow-started', (e) => e.args?.launch === printed.id && after(e)) ?? null,
    }
    : null;

  const launches: LaunchTimes[] = of('launch').map((e) => {
    const later = (event: string, where: (x: Event) => boolean) => pass.find((x, index) => index > at(e) && x.event === event && where(x))?.at ?? null;
    return {
      id: e.id, leg: e.leg, printed: e.at,
      started: later('workflow-started', (x) => x.args?.launch === e.id),
      ingested: later('ingested', (x) => x.launch === e.id),
    };
  });

  const refusedPlan = last('plan-refused');
  const planRefusal: string[] | null = refusedPlan && at(refusedPlan) > at(planned) ? refusedPlan.problems : null;

  // A launch is what leaves a checkpoint.
  const leftBy = pass.findLast((e) => e.event === 'checkpoint' || e.event === 'launch');
  const waitingAt: Checkpoint | null = leftBy?.event === 'checkpoint' ? leftBy.checkpoint : null;

  let checkpointDue: Checkpoint | null = null;
  const taken = (due: Checkpoint) => pass.slice(at(launch!.event)).some((e) => e.event === 'checkpoint' && e.checkpoint === due);
  // A refused plan waits for the developer even on a straight run: launched again, it would be refused again.
  if (launch?.ingested && planRefusal && refusedPlan!.launch === launch.event.id) {
    checkpointDue = taken('plan') ? null : 'plan';
  } else if (launch?.ingested && complete(launch.event.leg)) {
    const due = checkpointAfter({ leg: launch.event.leg, straight: terms.straight, drive: record.drive !== null, questions: questions.length > 0, nextLeg });
    checkpointDue = due && !taken(due) ? due : null;
  }

  const ended = record.ended();
  let state: State;
  if (ended) state = ended;
  // A checkpoint with nothing left to launch is over: every finding it showed was dismissed.
  else if (waitingAt && nextLeg !== null) state = 'waiting';
  else if (launch && (!launch.ingested || !complete(launch.event.leg))) state = 'open';
  else state = planned && nextLeg === null && checkpointDue === null ? 'finished' : 'open';

  const planAnswered = refusedPlan !== undefined && planRefusal !== null && pass.some((e, index) => index > at(refusedPlan) && e.event === 'developer-note' && e.checkpoint === 'plan');
  const developerNotes = { plan: [] as string[], findings: [] as string[] };
  for (const e of of('developer-note')) developerNotes[e.checkpoint as Checkpoint].push(e.text);

  // Per repository, what the latest publish did with it: published it, or left it out as holding no change.
  const outcomes = new Map(pass.filter((e) => e.event === 'published' || e.event === 'unchanged').map((e) => [e.repo as string, e]));

  return {
    key: record.key, terms, repos, ended, plan, remaining, live, launch, launches, planRefusal, planAnswered, latest, fixRounds, findings,
    noteFindings: of('note-finding').map((e) => ({ node: e.node, where: e.where, what: e.what })),
    unchanged: latest?.changed ? repos.filter((r) => latest.changed![r.name]?.length === 0).map((r) => r.name) : [],
    noChange: [...outcomes.entries()].filter(([, e]) => e.event === 'unchanged').map(([repo]) => repo),
    committed: of('committed').map((e) => ({ repo: e.repo as string, branch: e.branch as string, commit: e.commit as string, content: e.content as string })),
    published: [...outcomes.values()].filter((e) => e.event === 'published').map((e) => ({ repo: e.repo as string, url: e.url as string, commit: e.commit as string, content: e.content as string, draft: e.draft === true })),
    developerNotes, finished, complete, rounds: roundsOf, open: openOf, fixable, questions, redOnChange: red, gateToFix, nodesToFix, lastRounds, roundFacts, stop, triage,
    nextLeg, waitingAt, checkpointDue, state,
  };
}
