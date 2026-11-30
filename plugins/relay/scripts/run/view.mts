// The one reading of a pass. The record holds facts: what was printed and
// started, what each agent answered, each seal and each gate round. Every
// judgement about the run is derived here, when it is read, and every reader
// asks this view rather than folding the events itself.
//
// Two readers that each fold the events will one day disagree about where the
// run is, and a judgement written down when it was made goes stale as soon as
// a later fact changes it. Both are kept out by having one place that reads.
import fs from 'node:fs';
import { CHECKPOINT_AFTER, CHECK_NODES, LEG_NODES, dueIn, isCheckNode, labelOf, parseLabel, type Checkpoint, type Kind, type Leg } from './model.mts';
import { roundFile, type Event, type Repo, type RunRecord } from './record.mts';
import { mayFixGate, mayFixNode, progressed as progressedBy, stalls, type GateState, type NodeState } from './rounds.mts';

export type State = 'open' | 'waiting' | 'finished' | 'closed' | 'abandoned';

export interface Finding {
  id: string; place: string; node: string; agent: string; repo: string; severity: string; where: string; what: string;
  /** The launch whose check reported it. */
  launch?: string;
  open: boolean;
  /** The verifier's answer, when it gave one. */
  verdict?: 'holds' | 'refuted' | 'needs-design';
  question?: string;
  dismissed?: string;
}

/** A gate round as the gate wrote it, and where in the pass it ran. */
export interface GateRound {
  round: number; at: number; green: boolean;
  problems: { repo: string; step: string }[]; environment: { repo: string; step: string }[];
  heads: Record<string, string>; moved: boolean; left: string[];
}

/**
 * A fix round, and whether the content moved in it: read from the first gate round after the fixer answered, the
 * round that sealed its work. Null while no round has followed: not known yet, which is not the same as nothing.
 */
export interface FixRound { node: string; round: number; moved: boolean | null }

/** The latest launch, and where in the pass it was printed. */
/**
 * What a build leg still owes, as the record stands: the plan steps not done, a gate round on the change, the checks
 * that have not answered on the code as it stands, and the blocking findings no verifier has answered. A build leg
 * is complete when it owes nothing, and a build launch is handed exactly this.
 */
export interface Owed { steps: number[]; gate: boolean; checks: string[]; verify: Finding[] }

/** The nodes a build leg's owed work belongs to, in their order, and `verdicts` for findings owing one. */
export function owedNodes(owed: Owed): string[] {
  const checked = new Set(owed.checks.map((label) => parseLabel(label)!.parts.node));
  return [
    ...(owed.steps.length ? ['implement'] : []),
    ...(owed.gate ? ['verify'] : []),
    ...CHECK_NODES.filter((node) => checked.has(node)),
    ...(owed.verify.length ? ['verdicts'] : []),
  ];
}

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
  /** What the build leg still owes. */
  owed: Owed;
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
  /** What the developer said at each checkpoint. */
  developerNotes: Record<Checkpoint, string[]>;
  finished(node: string): boolean;
  complete(leg: Leg): boolean;
  rounds(node: string): number;
  open(node?: string): Finding[];
  /** The open findings a fixer may take: the verifier upheld each, and none is a question for the developer. */
  fixable(node?: string): Finding[];
  /** The gate is red by the change's own steps and a fix round for it may still run. */
  gateToFix: boolean;
  /** The gate as its next fix round would see it, or null before it ran. */
  gate: GateState | null;
  /** The nodes that may still have a fix round. */
  nodesToFix: string[];
  /** Each checking node as its next fix round would see it. */
  node(node: string): NodeState;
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
  const findings: Finding[] = of('finding').map((e) => {
    const verdict = verdicts.get(e.id);
    const open = !fixed.has(e.id) && !dismissed.has(e.id) && verdict?.verdict !== 'refuted';
    return {
      id: e.id, place: e.place, ...(e.launch ? { launch: e.launch } : {}), node: e.node, agent: e.agent, repo: e.repo, severity: e.severity, where: e.where, what: e.what, open,
      ...(verdict ? { verdict: verdict.verdict } : {}),
      ...(open && verdict?.verdict === 'needs-design' ? { question: verdict.question as string } : {}),
      ...(dismissed.has(e.id) ? { dismissed: dismissed.get(e.id) } : {}),
    };
  });
  const openOf = (node?: string) => findings.filter((f) => f.open && (node === undefined || f.node === node));
  const fixable = (node?: string) => openOf(node).filter((f) => f.verdict === 'holds');
  const unverified = () => openOf().filter((f) => f.verdict === undefined);
  const roundsOf = (node: string) => fixRounds.filter((f) => f.node === node).length;

  /** Whether the node's last fix round showed progress; true before its first. */
  const progressed = (node: string) => {
    const lastFix = fixRounds.findLast((f) => f.node === node);
    if (!lastFix) return true;
    const answered = rechecks.filter((e) => e.node === node && e.round === lastFix.round);
    return progressedBy(lastFix.moved, answered.length ? answered.filter((e) => e.status === 'fixed').length : null);
  };
  const nodeState = (node: string): NodeState => ({ open: fixable(node).length, rounds: roundsOf(node), progressed: progressed(node) });

  const planned = last('plan');
  const plan = planned?.plan ?? null;
  const done = new Set(of('step-done').map((e) => e.step));
  /** Where the answer an event was ingested from arrived: a gate round or a check is about the code as it was then. */
  const answeredAt = (label: string, ingested: Event) =>
    pass.findLastIndex((a, index) => index < at(ingested) && a.event === 'answer' && a.output?.label === label);
  // A gate round or a check counts for the change only after the last step of it arrived.
  const changed = Math.max(-1, ...of('step-done').map((e) => answeredAt(labelOf('implement', { step: e.step, agent: e.agent, repo: e.repo }), e)));
  // A proof is about the code as it stood: a fix round that moved the content after it leaves it to be made again.
  const movedByFix = Math.max(-1, ...fixRounds.filter((f) => f.moved === true).map((f) =>
    pass.findLastIndex((e) => e.event === 'answer' && e.output?.label === labelOf('fix', { node: f.node, round: f.round }))));
  const changedFor = (node: string) => (node === 'prove' ? Math.max(changed, movedByFix) : changed);
  const checked = of('checked').filter((e) => answeredAt(labelOf('check', { node: e.node, agent: e.agent, repo: e.repo }), e) > changedFor(e.node));
  const finished = (node: string): boolean => {
    if (node === 'clone') return last('cloned') !== undefined;
    if (node === 'plan') return plan !== null;
    if (node === 'implement') return plan !== null && plan.steps.length > 0 && plan.steps.every((_: unknown, i: number) => done.has(i));
    if (node === 'verify') return finished('implement') && rounds.some((r) => r.at > changed);
    if (isCheckNode(node)) return dueIn(node, repos.map((r) => r.name)).every((due) => checked.some((e) => e.node === node && e.agent === due.agent && e.repo === due.repo));
    return false;
  };
  // A build leg is complete only once every blocking finding it raised has a verdict.
  const dueChecks = CHECK_NODES.flatMap((node) => dueIn(node, repos.map((r) => r.name)).map((d) => labelOf('check', { node, ...d })));
  const answered = new Set(checked.map((e) => labelOf('check', { node: e.node, agent: e.agent, repo: e.repo })));
  const owed = ((): Owed => {
    const steps = plan ? plan.steps.map((_: unknown, i: number) => i).filter((i: number) => !done.has(i)) : [];
    // Steps still to land change the code, so every check is owed after them.
    return {
      steps,
      gate: steps.length > 0 || !finished('verify'),
      checks: steps.length ? dueChecks : dueChecks.filter((label) => !answered.has(label)),
      verify: unverified(),
    };
  })();
  const complete = (leg: Leg) => leg === 'fix' || (leg === 'plan' ? finished('plan') : plan !== null && owedNodes(owed).length === 0);

  // Only a fix round's own movement ends the gate's rounds: one run again with nothing changed is not a fix round.
  const gateState: GateState | null = latest
    ? { fixable: latest.problems.length > 0, rounds: roundsOf('verify'), stalled: stalls(fixRounds.findLast((f) => f.node === 'verify')?.moved ?? null) }
    : null;
  const gateToFix = gateState !== null && mayFixGate(gateState, terms.rounds);
  const nodesToFix = CHECK_NODES.filter((node) => mayFixNode(nodeState(node), terms.rounds));
  const replan = at(last('developer-note', (e) => e.checkpoint === 'plan')) > at(planned);
  const nextLeg: Leg | null = !planned || replan ? 'plan' : !complete('build') ? 'build' : gateToFix || nodesToFix.length ? 'fix' : null;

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
  } else if (!terms.straight && launch?.ingested && complete(launch.event.leg) && nextLeg !== null) {
    const due = CHECKPOINT_AFTER[launch.event.leg as Leg];
    checkpointDue = due && !taken(due) ? due : null;
  }

  const ended = record.ended();
  let state: State;
  if (ended) state = ended;
  // A checkpoint with nothing left to launch is over: every finding it showed was dismissed.
  else if (waitingAt && nextLeg !== null) state = 'waiting';
  else if (launch && (!launch.ingested || !complete(launch.event.leg))) state = 'open';
  else state = planned && nextLeg === null ? 'finished' : 'open';

  const developerNotes = { plan: [] as string[], findings: [] as string[] };
  for (const e of of('developer-note')) developerNotes[e.checkpoint as Checkpoint].push(e.text);

  return {
    key: record.key, terms, repos, ended, plan, owed, launch, launches, planRefusal, latest, fixRounds, findings,
    noteFindings: of('note-finding').map((e) => ({ node: e.node, where: e.where, what: e.what })),
    developerNotes, finished, complete, rounds: roundsOf, open: openOf, fixable, gateToFix, gate: gateState, nodesToFix, node: nodeState, nextLeg, waitingAt, checkpointDue, state,
  };
}
