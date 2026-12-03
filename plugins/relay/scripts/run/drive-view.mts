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
//                title, state, labels and blockers, in the tracker's order
//   epic-branch  {epic, repo, branch}: an epic's branch in a repository
//   posted       {ticket, digest, lines}: the live lines a drive's designer
//                posted, by digest
//   run-started  {ticket, key, repos}
//   merged       {ticket, heads}: the ticket joined its epic branch
//   blocked      {ticket, why}: a rule refused the ticket; `resumed` lifts it
//   epic-pr      {epic, repo, url, heads}
//   epic-review  {epic, approved, heads}: the reviewer's answer on a head
//   epic-live    {epic, ticket, line, n, heads}: a live line run again on the
//                epic's head; its output is the drive's result file n
//   epic-merged  {epic, repo, url, head}
//   stopped, resumed, ended
import fs from 'node:fs';
import type { Event, DriveRecord, RunRecord } from './record.mts';
import { epicLiveFile } from './record.mts';
import { blocking } from './rules/blocking.mts';
import { lineState, type LiveLine, type LiveRun } from './rules/live.mts';
import { readiness, type QueueTicket } from './rules/queue.mts';
import { outcomeOf, type RunFacts, type TicketState } from './rules/stop.mts';
import { view as runView } from './view.mts';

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
}

const sameHeads = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

function runFacts(run: RunRecord): RunFacts {
  const v = runView(run);
  return {
    abandoned: v.ended === 'abandoned',
    closed: v.ended === 'closed',
    published: v.repos.length > 0 && v.published.length === v.repos.length,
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
  const resumedAt = lastIndex('resumed');
  const stoppedAt = lastIndex('stopped');
  const stopped = stoppedAt > resumedAt ? events[stoppedAt]!.why as string : null;
  const ended = events.find((e) => e.event === 'ended');

  const mergedIds = new Set(events.filter((e) => e.event === 'merged').map((e) => e.ticket as string));
  const flat: QueueTicket[] = (synced?.epics ?? []).flatMap((epic: any, index: number) => epic.tickets.map((t: any) => ({ id: t.id, epic: index, state: t.state, blockers: t.blockers ?? [] })));
  const ready = readiness(flat, mergedIds);

  const blockedWhy = (id: string): string | null => {
    const at = lastIndex('blocked', (e) => e.ticket === id);
    if (at < 0) return null;
    const lifted = events.slice(at + 1).some((e) => e.event === 'resumed' && (e.unblock === 'all' || (Array.isArray(e.unblock) && e.unblock.includes(id))));
    return lifted ? null : events[at]!.why as string;
  };

  const outcomes = new Map<string, 'building' | 'published' | 'failed' | 'unverified'>();
  const startedFacts = events.filter((e) => e.event === 'run-started');
  for (const e of startedFacts) {
    const run = drive.run(e.key);
    outcomes.set(e.ticket, run ? outcomeOf(runFacts(run)) : 'building');
  }

  const stateOf = (id: string, tracker: 'open' | 'closed'): { state: TicketState; why: string | null } => {
    if (mergedIds.has(id)) return { state: tracker === 'closed' ? 'done' : 'merged', why: null };
    if (tracker === 'closed') return { state: 'done', why: null };
    const why = blockedWhy(id);
    if (why !== null) return { state: 'blocked', why };
    return { state: outcomes.get(id) ?? 'planned', why: null };
  };

  const tickets: TicketView[] = [];
  const epics: EpicView[] = (synced?.epics ?? []).map((epic: any, index: number) => {
    const ofEpic = events.filter((e) => e.epic === epic.id);
    const branches: Record<string, string> = {};
    for (const e of ofEpic.filter((x) => x.event === 'epic-branch')) branches[e.repo] = e.branch;
    const pulls: EpicView['pulls'] = {};
    for (const e of ofEpic.filter((x) => x.event === 'epic-pr')) pulls[e.repo] = { url: e.url, heads: e.heads };
    const review = ofEpic.findLast((e) => e.event === 'epic-review');
    const merged = Object.keys(pulls).length > 0 && Object.keys(pulls).every((repo) => ofEpic.some((e) => e.event === 'epic-merged' && e.repo === repo && e.url === pulls[repo]!.url));

    const mine: TicketView[] = epic.tickets.map((t: any) => {
      const placed = startedFacts.findLast((e) => e.ticket === t.id);
      const posted = events.findLast((e) => e.event === 'posted' && e.ticket === t.id);
      const { state, why } = stateOf(t.id, t.state);
      const view: TicketView = {
        id: t.id, title: t.title, epic: epic.id, state, why,
        ready: ready[t.id]!.ready && state === 'planned', waitingOn: ready[t.id]!.waitingOn, conflict: ready[t.id]!.conflict,
        runKey: placed?.key ?? null, started: placed !== undefined && drive.run(placed.key) !== null, repos: placed?.repos ?? [],
        posted: posted ? { digest: posted.digest, lines: posted.lines ?? {} } : null,
        merged: mergedIds.has(t.id),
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
      return ran ? lineState(l.line, result(ran.n), heads ?? ran.heads) : 'none';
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
    } satisfies EpicView;
  });

  const since = events.slice(resumedAt + 1).filter((e) => e.event === 'run-started');
  const settled = since.flatMap((e) => {
    if (mergedIds.has(e.ticket)) return ['merged' as const];
    const outcome = outcomes.get(e.ticket);
    return outcome === 'failed' || outcome === 'unverified' ? [outcome] : [];
  });

  return { roadmap: drive.roadmap, terms, synced: synced !== undefined, stopped, ended: ended ? ended.why as string : null, epics, tickets, settled, started: since.length, liveRuns: events.filter((e) => e.event === 'epic-live').length };
}
