// The one reading of a drive. Its record holds facts: what the tracker showed,
// each epic branch made, each run started, each merge, each epic pull request
// and live run, each stop. Everything else is derived here, when it is read:
// the queue in the tracker's order, whether a ticket is ready, the state of
// each ticket, and whether the drive is stopped or ended. A run's outcome is
// read through the run's own view, never by folding its events.
//
// The facts, by event:
//   start        the terms: mergeEpics, maxTickets, maxFailures, decisions
//   synced       the epics and their tickets as the tracker showed them: id,
//                title, state, labels and blockers, in the tracker's order, and
//                each ticket's and epic's intake verdict: `refused`, why its
//                writers may not be built from, or null
//   epic-branch  {epic, repo, branch}: an epic's branch in a repository
//   posted       {ticket, digest, lines}: the live lines a drive's designer
//                posted, by digest
//   launch       {id, stage, args}: what a start of the drive-nodes workflow is
//                handed, drawn once for the agents the drive is at
//   workflow-started, answer   as a run's: the hooks write them
//   ingested     {launch, took, refused}: the drive took the launch's answers
//   designed     {ticket, launch, answer, digest}: the designer's answer, and
//                the digest of the live lines its rendered design states
//   point        {id, from, question, tickets, paths, theme, launch}: a
//                decision point, numbered D<n>, covering the raw points `from`
//   decided      {point, decision, rationale, sources, dismiss, launch}
//   point-refused {point, why}: no decision stands; `resumed` lifts it
//   run-started  {ticket, key, repos}
//   merged       {ticket, heads}: the ticket joined its epic branch
//   blocked      {ticket, why}: a rule refused the ticket; `resumed` lifts it
//   epic-pr      {epic, repo, url, heads}
//   epic-review  {epic, approved, heads, summary}: the reviewer's answer on a head
//   epic-live    {epic, ticket, line, n, heads}: a live line run again on the
//                epic's head; its output is the drive's result file n
//   epic-merged  {epic, repo, url, head}
//   probed       {epic, ticket, line, digest, ok, problems, notices, ref}: the
//                drive's own probe of a live line, by the line's digest
//   audited      {epic, launch, summary, judged, coverage}: the auditor's answer
//   navigated    {epic, reason, crossed, heads, verdict, evidence, summary, launch}
//   replan       {id, epic, source, launch, writes}: the writes a re-plan asks for
//   replan-posted {write, kind, ticket}: the session made a write and the drive read it back
//   stopped, resumed, ended
import fs from 'node:fs';
import type { Blocker } from '../ports.mts';
import { design } from '../resolver.mts';
import type { DriveArgs } from '../../workflows/src/drive-args.mts';
import type { DriveBody } from './drive-contract.mts';
import { designBlock } from './drive-render.mts';
import type { Event, DriveRecord, RunRecord } from './record.mts';
import { epicLiveFile } from './record.mts';
import { blocking } from './rules/blocking.mts';
import { lineDigests, lineState, liveDigest, type LiveLine, type LiveRun } from './rules/live.mts';
import { sameHeads } from './rules/merge.mts';
import { readiness, type QueueTicket } from './rules/queue.mts';
import type { PointShape } from './rules/decision.mts';
import { type Write } from './rules/replan.mts';
import { outcomeOf, type RunFacts, type TicketState } from './rules/stop.mts';
import { audit, enabling, failing, type AuditFacts, type AuditStep } from './rules/verifiable.mts';
import { CHECK_NODES } from './model.mts';
import { GATE_LOOP } from './rules/rounds.mts';
import { view as runView } from './view.mts';

/** The designer's answer as the record holds it. */
export interface Designed {
  launch: string;
  digest: string;
  answer: DriveBody<'design'>;
}

/** A ticket as the tracker showed it when the drive last read it. */
export interface SyncedTicket {
  id: string; title: string; state: 'open' | 'closed'; labels: string[]; blockers: Blocker[];
  /** A person signed its design off. */
  designed: boolean;
  live: LiveLine[]; incomplete: string[]; home: string | null; repos: string[]; refused: string | null;
}

/** An epic and its tickets as the tracker showed them when the drive last read it. */
export interface SyncedEpic { id: string; title: string; state: 'open' | 'closed'; doneWhen: string[]; refused: string | null; tickets: SyncedTicket[] }

/** A decision point, with where it stands. */
export interface PointView extends PointShape {
  id: string;
  /** The raw points it covers. */
  from: string[];
  state: 'open' | 'decided' | 'refused';
  decision?: string;
  rationale?: string;
  sources?: string[];
  dismiss?: boolean;
  /** Why a refused point is. */
  why?: string;
  /** A refused re-plan: it blocks no ticket, and names the tickets it would have touched. */
  plan: boolean;
  touches: string[];
}

/** A point someone raised that the clarifier has not yet merged into a point. */
export interface RawView { id: string; ticket: string; source: 'design' | 'question' | 'audit'; what: string; paths: string[] }

/** A re-plan write, and whether the session made it and the drive read it back. */
export type WriteView = Write & { replan: string; posted: boolean; created: string | null };

export interface Signals {
  runs: { ticket: string; epic: string; fixRounds: Record<string, number>; files: Record<string, number>; redLive: string[] }[];
  /** Per file, the tickets whose findings are in it. */
  files: Record<string, string[]>;
  /** Every decision point, with the tickets it touches. */
  points: { id: string; state: PointView['state']; paths: string[]; theme: string; tickets: string[] }[];
  /** Per file, the points that name code in it; per theme, the decided points of it. */
  paths: Record<string, string[]>;
  themes: Record<string, string[]>;
  refusedPlans: { point: string; why: string; tickets: string[] }[];
}

/** What a raw point's id says of where it came from: a run's question, or none. */
export const rawId = {
  open: (ticket: string, index: number) => `${ticket}:open:${index}`,
  question: (ticket: string, finding: string) => `${ticket}:${finding}`,
};
export function rawOrigin(id: string): { ticket: string; finding: string } | null {
  const question = /^(.+):(F\d+)$/.exec(id);
  return question ? { ticket: question[1]!, finding: question[2]! } : null;
}

export interface TicketView {
  id: string;
  title: string;
  epic: string;
  state: TicketState;
  /** Why a blocked ticket is. */
  why: string | null;
  ready: boolean;
  waitingOn: string[];
  conflict: string | null;
  /** The key of its run, once one was started. */
  runKey: string | null;
  /** Whether the run's record exists: a run is recorded before the session starts it. */
  started: boolean;
  repos: string[];
  /** What the drive's designer posted of its live lines. */
  posted: { digest: string; lines: Record<string, string> } | null;
  merged: boolean;
  /** The designer's answer for it, once ingested. */
  design: Designed | null;
  /** The tracker showed no design on it and the drive has not posted one. */
  needsDesign: boolean;
  /** A person signed its design off, so no re-plan touches it. */
  signedOff: boolean;
  /** The repository it lives in, and every repository its description says it touches, as the tracker showed them. */
  home: string | null;
  sites: string[];
}

export interface EpicView {
  id: string;
  title: string;
  index: number;
  tickets: TicketView[];
  /** Per repository, the branch the epic builds on. */
  branches: Record<string, string>;
  /** Per repository, the latest epic pull request. */
  pulls: Record<string, { url: string; heads: Record<string, string> }>;
  /** Whether every pull request the drive opened for it merged. */
  merged: boolean;
  review: { approved: boolean; heads: Record<string, string> } | null;
  /** The live lines of its merged tickets, each as that ticket's run approved it. */
  lines: { ticket: string; line: LiveLine }[];
  /** How the epic's live lines stand on the heads given: the lines with a green run on exactly them. */
  liveGreen(heads: Record<string, string>): number;
  /** `<ticket> <line>` of each line whose latest run on the epic is red or by its environment. */
  redLive: string[];
  /** The tickets that count: all but those the drive closed as superseded. */
  counted: TicketView[];
  doneWhen: string[];
  /** What the epic's live lines need before a ticket of it builds: the facts, and the audit rule's answer on them. */
  audit: { facts: AuditFacts; step: AuditStep };
}

export interface DriveView {
  roadmap: string;
  terms: { mergeEpics: boolean; maxTickets: number | null; maxFailures: number; decisions: string | null };
  /** Whether the tracker was read at all. */
  synced: boolean;
  /** Why the drive is stopped, or null; a drive stopped is still open. */
  stopped: string | null;
  ended: string | null;
  epics: EpicView[];
  tickets: TicketView[];
  /** Tickets settled since the drive was last resumed, in the order they were started. */
  settled: ('merged' | 'failed' | 'unverified')[];
  /** Tickets started since the drive was last resumed. */
  started: number;
  /** Live runs on epic heads the drive made, so a result file is never overwritten. */
  liveRuns: number;
  /** Every decision point, in the order the record numbered them. */
  points: PointView[];
  /** The raw points still to be clarified. */
  raw: RawView[];
  /** The latest launch of the drive-nodes workflow. */
  launch: { id: string; stage: string; args: DriveArgs; started: Event | null; ingested: boolean } | null;
  /** What the runs and points show across the roadmap, derived here and never stored. */
  signals: Signals;
  /** Every re-plan the drive asked for, and the writes of them the session has yet to make. */
  replans: { id: string; epic: string; source: string; writes: WriteView[] }[];
  pendingWrites: WriteView[];
  /** A re-plan write was read back since the tracker was last read. */
  staleSync: boolean;
  /** Each time the navigator was taken in, in order. */
  navigations: { epic: string; reason: string; crossed: string[]; heads: Record<string, string> }[];
}

const fileOf = (where: string) => where.split(':')[0]!;

function runFacts(run: RunRecord): RunFacts {
  const v = runView(run);
  return {
    abandoned: v.ended === 'abandoned',
    closed: v.ended === 'closed',
    published: v.published.length > 0 && v.published.length + v.noChange.length === v.repos.length,
    draft: v.published.some((p) => p.draft),
    redOnChange: v.redOnChange || v.live.red.length > 0,
    blocking: v.findings.filter((f) => f.open && blocking(f)).length,
  };
}

export function driveView(drive: DriveRecord): DriveView {
  const events = drive.events;
  const start = events.find((e) => e.event === 'start')!;
  const terms = { mergeEpics: start.mergeEpics === true, maxTickets: start.maxTickets ?? null, maxFailures: start.maxFailures, decisions: start.decisions ?? null };
  const lastIndex = (event: string, where: (e: Event) => boolean = () => true) => events.findLastIndex((e) => e.event === event && where(e));
  const synced = events.findLast((e) => e.event === 'synced');
  const syncedEpics: SyncedEpic[] = synced?.epics ?? [];
  const resumedAt = lastIndex('resumed');
  const stoppedAt = lastIndex('stopped');
  const stopped = stoppedAt > resumedAt ? events[stoppedAt]!.why as string : null;
  const ended = events.find((e) => e.event === 'ended');

  const mergedIds = new Set(events.filter((e) => e.event === 'merged').map((e) => e.ticket as string));
  const flat: QueueTicket[] = syncedEpics.flatMap((epic, index) => epic.tickets.map((t) => ({ id: t.id, epic: index, state: t.state, blockers: t.blockers ?? [] })));
  const ready = readiness(flat, mergedIds);

  const pointFacts = events.filter((e) => e.event === 'point');
  const refusedAt = (id: string) => events.findLastIndex((e) => e.event === 'point-refused' && pointFacts.some((p) => p.id === e.point && p.tickets.includes(id)));
  const syncedTickets = new Map<string, SyncedTicket>(syncedEpics.flatMap((epic) => epic.tickets.map((t) => [t.id, t] as const)));
  const postedOf = (id: string) => events.findLast((e) => e.event === 'posted' && e.ticket === id);
  const needsDesign = (id: string) => syncedTickets.get(id)?.designed === false && postedOf(id) === undefined;
  const blockedWhy = (id: string): string | null => {
    const unfit = syncedTickets.get(id)?.refused;
    if (typeof unfit === 'string') return unfit;
    const blocked = lastIndex('blocked', (e) => e.ticket === id);
    const refused = refusedAt(id);
    const at = Math.max(blocked, refused);
    if (at < 0) return null;
    const lifted = events.slice(at + 1).some((e) => e.event === 'resumed' && (e.unblock === 'all' || (Array.isArray(e.unblock) && e.unblock.includes(id))));
    if (lifted) return null;
    const why = events[at]!.why as string;
    return at === refused && refused > blocked ? `${events[at]!.point}: ${why}` : why;
  };

  const points: PointView[] = pointFacts.map((p) => {
    const decided = events.findLast((e) => e.event === 'decided' && e.point === p.id);
    const refused = events.findLast((e) => e.event === 'point-refused' && e.point === p.id);
    const base = { id: p.id, from: p.from ?? [], question: p.question, tickets: p.tickets, paths: p.paths ?? [], theme: p.theme, plan: p.plan === true || refused?.plan === true, touches: p.touches ?? [] };
    if (refused) return { ...base, state: 'refused' as const, why: refused.why as string };
    if (decided) return { ...base, state: 'decided' as const, decision: decided.decision, rationale: decided.rationale, sources: decided.sources, dismiss: decided.dismiss === true };
    return { ...base, state: 'open' as const };
  });
  const covered = new Set(points.flatMap((p) => p.from));
  const deferredOn = new Set(points.filter((p) => p.state === 'open').flatMap((p) => p.tickets));
  const designs = new Map<string, Designed>();
  for (const e of events.filter((x) => x.event === 'designed')) designs.set(e.ticket, { launch: e.launch, digest: e.digest, answer: e.answer });
  const rawAll: RawView[] = [...designs.entries()].flatMap(([ticket, d]) => d.answer.open.map((o, index) => ({ id: rawId.open(ticket, index), ticket, source: 'design' as const, what: o.question, paths: o.paths })));

  const posts = events.filter((e) => e.event === 'replan-posted');
  const replans = events.filter((e) => e.event === 'replan').map((r) => ({
    id: r.id as string, epic: r.epic as string, source: r.source as string,
    writes: (r.writes as Write[]).map((w): WriteView => {
      const made = posts.findLast((p) => p.write === w.id);
      return { ...w, replan: r.id, posted: made !== undefined, created: w.kind === 'create' ? made?.ticket ?? null : null };
    }),
  }));
  const pendingWrites = replans.flatMap((r) => r.writes.filter((w) => !w.posted));
  const superseded = new Set(posts.filter((p) => p.kind === 'supersede').map((p) => p.ticket as string));
  const builtAt = (id: string) => {
    const merged = lastIndex('merged', (e) => e.ticket === id);
    return merged >= 0 ? merged : syncedTickets.get(id)?.state === 'closed' ? lastIndex('synced') : -1;
  };
  const { adapted, enabledAt } = enabling(replans, points, builtAt);
  const lastPost = lastIndex('replan-posted');
  const staleSync = lastPost > events.findLastIndex((e) => e.event === 'synced');

  // A ticket's latest amend that came after its design or its posting: the amended body is the design from then on.
  const amended = new Map<string, { live: LiveLine[]; incomplete: string[] }>();
  for (const e of events) {
    if (e.event === 'designed' || e.event === 'posted') amended.delete(e.ticket);
    if (e.event === 'replan-posted' && e.kind === 'amend') {
      const write = replans.flatMap((r) => r.writes).find((w) => w.id === e.write);
      if (write?.kind === 'amend') amended.set(e.ticket, { live: design(write.body).live, incomplete: design(write.body).openPoints });
    }
  }
  const liveOf = (t: SyncedTicket): { live: LiveLine[]; incomplete: string[] } => {
    const d = designs.get(t.id);
    return amended.get(t.id) ?? (d ? { live: design(designBlock(d.answer, drive.roadmap, '')).live, incomplete: [] } : { live: t.live ?? [], incomplete: t.incomplete ?? [] });
  };
  const audits = new Map<string, { facts: AuditFacts; step: AuditStep }>();
  for (const epic of syncedEpics) {
    const counted = epic.tickets.filter((t) => !superseded.has(t.id));
    const todo = counted.filter((t) => t.state === 'open' && !mergedIds.has(t.id) && typeof t.refused !== 'string' && blockedWhy(t.id) === null);
    const probeOf = (ticket: string, line: LiveLine) => {
      const at = events.findLastIndex((e) => e.event === 'probed' && e.ticket === ticket && e.line === line.id && e.digest === liveDigest([line]));
      const p = at > (enabledAt.get(ticket) ?? -1) ? events[at] : undefined;
      return p ? { ok: p.ok === true, problems: (p.problems ?? []) as string[] } : null;
    };
    const lastAudit = events.findLastIndex((e) => e.event === 'audited' && e.epic === epic.id);
    const facts: AuditFacts = {
      epic: epic.id,
      remaining: todo.flatMap((t) => liveOf(t).live.map((line) => ({ ticket: t.id, line: line.id, digest: liveDigest([line]), title: line.title, probe: probeOf(t.id, line), live: line }))),
      incomplete: todo.flatMap((t) => liveOf(t).incomplete.map((what) => ({ ticket: t.id, what }))),
      lines: counted.flatMap((t) => liveOf(t).live.map((line) => ({ ticket: t.id, line: line.id }))),
      doneWhen: epic.doneWhen ?? [],
      anchor: todo[0]?.id ?? null,
      audit: lastAudit > Math.max(lastPost, ...epic.tickets.map((t) => enabledAt.get(t.id) ?? -1)) ? { judged: events[lastAudit]!.judged, coverage: events[lastAudit]!.coverage } : null,
      covered, adapted,
    };
    audits.set(epic.id, { facts, step: audit(facts) });
  }
  const current = [...audits.values()].find(({ facts }) => facts.anchor !== null);
  for (const f of current ? failing(current.facts) : []) if (f.ticket) rawAll.push({ id: f.key, ticket: f.ticket, source: 'audit', what: f.what, paths: [] });

  const outcomes = new Map<string, 'building' | 'published' | 'failed' | 'unverified'>();
  const startedFacts = events.filter((e) => e.event === 'run-started');
  for (const e of startedFacts) {
    const run = drive.run(e.key);
    outcomes.set(e.ticket, run ? outcomeOf(runFacts(run)) : 'building');
  }

  const stateOf = (id: string, tracker: 'open' | 'closed'): { state: TicketState; why: string | null } => {
    if (superseded.has(id)) return { state: 'superseded', why: null };
    if (mergedIds.has(id)) return { state: tracker === 'closed' ? 'done' : 'merged', why: null };
    if (tracker === 'closed') return { state: 'done', why: null };
    const why = blockedWhy(id);
    if (why !== null) return { state: 'blocked', why };
    const outcome = outcomes.get(id);
    if (outcome) return { state: outcome, why: null };
    if (deferredOn.has(id) || rawAll.some((r) => r.ticket === id && !covered.has(r.id))) return { state: 'deferred-on-decision', why: null };
    return { state: needsDesign(id) ? 'designing' : 'planned', why: null };
  };

  const tickets: TicketView[] = [];
  const epics: EpicView[] = syncedEpics.map((epic, index) => {
    const ofEpic = events.filter((e) => e.epic === epic.id);
    const branches: Record<string, string> = {};
    for (const e of ofEpic.filter((x) => x.event === 'epic-branch')) branches[e.repo] = e.branch;
    const pulls: EpicView['pulls'] = {};
    for (const e of ofEpic.filter((x) => x.event === 'epic-pr')) pulls[e.repo] = { url: e.url, heads: e.heads };
    const review = ofEpic.findLast((e) => e.event === 'epic-review');
    const merged = Object.keys(pulls).length > 0 && Object.keys(pulls).every((repo) => ofEpic.some((e) => e.event === 'epic-merged' && e.repo === repo && e.url === pulls[repo]!.url));

    const mine: TicketView[] = epic.tickets.map((t) => {
      const placed = startedFacts.findLast((e) => e.ticket === t.id);
      const posted = postedOf(t.id);
      const { state, why } = stateOf(t.id, t.state);
      const view: TicketView = {
        id: t.id, title: t.title, epic: epic.id, state, why,
        ready: ready[t.id]!.ready && state === 'planned', waitingOn: ready[t.id]!.waitingOn, conflict: ready[t.id]!.conflict,
        runKey: placed?.key ?? null, started: placed !== undefined && drive.run(placed.key) !== null, repos: placed?.repos ?? [],
        posted: posted ? (amended.has(t.id) ? { digest: liveDigest(amended.get(t.id)!.live), lines: lineDigests(amended.get(t.id)!.live) } : { digest: posted.digest, lines: posted.lines ?? {} }) : null,
        merged: mergedIds.has(t.id),
        design: designs.get(t.id) ?? null, needsDesign: needsDesign(t.id), signedOff: t.designed === true, home: t.home ?? null, sites: t.repos ?? [],
      };
      return view;
    });
    tickets.push(...mine);

    const lines = mine.filter((t) => t.merged && t.runKey).flatMap((t) => {
      const run = drive.run(t.runKey!);
      return run ? runView(run).live.lines.map((line) => ({ ticket: t.id, line })) : [];
    });
    const lived = ofEpic.filter((e) => e.event === 'epic-live');
    const result = (n: number): LiveRun | null => {
      try {
        return JSON.parse(fs.readFileSync(epicLiveFile(drive.folder, n), 'utf-8'));
      } catch {
        return null;
      }
    };
    const latest = (ticket: string, line: string) => lived.findLast((e) => e.ticket === ticket && e.line === line);
    const stateOfLine = (l: { ticket: string; line: LiveLine }, heads: Record<string, string> | null) => {
      const ran = latest(l.ticket, l.line.id);
      return ran ? lineState(l.line, result(ran.n), ran.heads, heads ?? ran.heads) : 'none';
    };
    return {
      id: epic.id, title: epic.title, index, tickets: mine, branches, pulls, merged,
      review: review ? { approved: review.approved === true, heads: review.heads ?? {} } : null,
      lines,
      liveGreen: (heads: Record<string, string>) => lines.filter((l) => {
        const ran = latest(l.ticket, l.line.id);
        return ran !== undefined && sameHeads(ran.heads, heads) && stateOfLine(l, heads) === 'green';
      }).length,
      redLive: lines.filter((l) => ['red', 'environment'].includes(stateOfLine(l, null))).map((l) => `${l.ticket} ${l.line.id}`),
      counted: mine.filter((t) => t.state !== 'superseded'), doneWhen: epic.doneWhen ?? [], audit: audits.get(epic.id)!,
    } satisfies EpicView;
  });

  // A run waiting at the findings raises a point of its own for each question a check asked.
  for (const t of tickets.filter((x) => x.runKey && x.state === 'building')) {
    const run = drive.run(t.runKey!);
    if (!run) continue;
    const rv = runView(run);
    if (rv.waitingAt === 'findings') for (const f of rv.questions) rawAll.push({ id: rawId.question(t.id, f.id), ticket: t.id, source: 'question', what: f.question ?? f.what, paths: [f.where] });
  }
  const raw = rawAll.filter((r) => !covered.has(r.id));
  const lastLaunch = events.findLast((e) => e.event === 'launch');
  const launch: DriveView['launch'] = lastLaunch
    ? {
      id: lastLaunch.id, stage: lastLaunch.stage, args: lastLaunch.args,
      started: events.slice(events.lastIndexOf(lastLaunch) + 1).findLast((e) => e.event === 'workflow-started' && e.args?.launch === lastLaunch.id) ?? null,
      ingested: events.slice(events.lastIndexOf(lastLaunch) + 1).some((e) => e.event === 'ingested' && e.launch === lastLaunch.id),
    }
    : null;

  const since = events.slice(resumedAt + 1).filter((e) => e.event === 'run-started');
  const settled = since.flatMap((e) => {
    if (mergedIds.has(e.ticket)) return ['merged' as const];
    const outcome = outcomes.get(e.ticket);
    return outcome === 'failed' || outcome === 'unverified' ? [outcome] : [];
  });

  const runs: Signals['runs'] = tickets.flatMap((t) => {
    const record = t.runKey ? drive.run(t.runKey) : null;
    if (!record) return [];
    const rv = runView(record);
    const files: Record<string, number> = {};
    for (const f of rv.findings) files[fileOf(f.where)] = (files[fileOf(f.where)] ?? 0) + 1;
    return [{ ticket: t.id, epic: t.epic, fixRounds: Object.fromEntries([GATE_LOOP, ...CHECK_NODES].map((n) => [n, rv.rounds(n)])), files, redLive: [...rv.live.red.map((l) => l.id), ...rv.live.environment.map((e) => e.line.id)] }];
  });
  const group = (pairs: [string, string][]) => {
    const out: Record<string, string[]> = {};
    for (const [key, value] of pairs) if (!(out[key] ??= []).includes(value)) out[key]!.push(value);
    return out;
  };
  const signals: Signals = {
    runs,
    files: group(runs.flatMap((r) => Object.keys(r.files).map((file): [string, string] => [file, r.ticket]))),
    points: points.map((p) => ({ id: p.id, state: p.state, paths: p.paths, theme: p.theme ?? 'none', tickets: [...new Set([...p.tickets, ...p.touches])] })),
    paths: group(points.flatMap((p) => p.paths.map((path): [string, string] => [fileOf(path), p.id]))),
    themes: group(points.filter((p) => p.state === 'decided' && p.theme && p.theme !== 'none').map((p): [string, string] => [p.theme!, p.id])),
    refusedPlans: points.filter((p) => p.state === 'refused' && p.plan).map((p) => ({ point: p.id, why: p.why!, tickets: [...new Set([...p.tickets, ...p.touches])] })),
  };
  const navigations = events.filter((e) => e.event === 'navigated').map((e) => ({ epic: e.epic as string, reason: e.reason as string, crossed: (e.crossed ?? []) as string[], heads: (e.heads ?? {}) as Record<string, string> }));

  return { roadmap: drive.roadmap, terms, synced: synced !== undefined, stopped, ended: ended ? ended.why as string : null, epics, tickets, settled, started: since.length, liveRuns: events.filter((e) => e.event === 'epic-live').length, points, raw, launch, signals, replans, pendingWrites, staleSync, navigations };
}
