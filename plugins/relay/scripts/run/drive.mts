// What a session may do with a drive, and what it is told to do next. Every
// decision reads the drive's view and hands the rules in rules/ its facts;
// nothing here folds the record's events itself. A drive builds a roadmap one
// ticket at a time, each in a run of its own, and each merges into its epic's
// branch only through the merge rule (drive-merge.mts).
import { design, doneWhen, repositories, type Ports } from '../resolver.mts';
import type { Tracker } from '../ports.mts';
import { driveView, type DriveView, type EpicView, type Signals, type TicketView, type WriteView } from './drive-view.mts';
import { type Gh } from './forge-write.mts';
import { defaultBranch, pushTo, remoteTip, revParse } from './git.mts';
import { Refused, approveLive } from './lifecycle.mts';
import { DRIVE_WORKFLOW } from './drive-contract.mts';
import { liveDigest } from './rules/live.mts';
import { reviewCovers } from './rules/merge.mts';
import { beforeMerge, crossed, navigateDue } from './rules/navigate.mts';
import { CHECK_NODES, NODE_AGENTS, DEFAULT_FIX_ROUNDS, PLUGIN, shellWord } from './model.mts';
import { cloneDir, type DriveRecord } from './record.mts';
import { writersOf } from './drive-intake.mts';
import { bodyRefusal, intakeRefusal } from './rules/intake.mts';
import { beforeStart, leaveEpic } from './rules/stop.mts';
import type { Remaining } from './rules/verifiable.mts';
import { ensureClone } from './workspace.mts';

/** What a drive's verbs reach outside the machine through. */
export interface Deps {
  ports: Ports;
  gh: Gh;
  /** Where a repository is cloned from, and a checkout of it to borrow objects from. */
  locate(repo: string): { url: string; checkout?: string };
  env: NodeJS.ProcessEnv;
}

export type Step =
  | { do: 'ended' }
  | { do: 'resume'; why: string }
  | { do: 'sync' }
  | { do: 'launch' | 'ingest'; id: string; leg: string }
  | { do: 'clarify'; count: number }
  | { do: 'decide'; count: number }
  | { do: 'design'; epic: EpicView; tickets: TicketView[] }
  | { do: 'post'; ticket: TicketView }
  | { do: 'probe'; epic: EpicView; lines: Remaining[] }
  | { do: 'audit'; epic: EpicView }
  | { do: 'replan'; writes: WriteView[] }
  | { do: 'navigate'; epic: EpicView; reason: 'crossing' | 'midpoint' | 'before-merge'; crossed: string[] }
  | { do: 'review'; epic: EpicView }
  | { do: 'build'; ticket: TicketView }
  | { do: 'merge'; ticket: TicketView }
  | { do: 'run'; ticket: TicketView }
  | { do: 'epic-pr'; epic: EpicView }
  | { do: 'merge-epic'; epic: EpicView }
  | { do: 'stop'; why: string }
  | { do: 'end' };

const now = (v: DriveView) => crossed({ files: v.signals.files, themes: v.signals.themes });

/** Why the navigator runs between this epic's tickets, as the navigate rule says. */
function navigation(v: DriveView, epic: EpicView): 'crossing' | 'midpoint' | null {
  const ran = v.navigations;
  return navigateDue({
    merged: epic.counted.filter((t) => t.state === 'merged').length, total: epic.counted.length,
    crossed: now(v), last: ran.length ? ran.at(-1)!.crossed : null,
    midpoint: ran.some((n) => n.epic === epic.id && n.reason === 'midpoint'),
  });
}

/** The one action the drive is at. */
export function nextStep(v: DriveView): Step {
  if (v.ended !== null) return { do: 'ended' };
  if (v.stopped !== null) return { do: 'resume', why: v.stopped };
  if (!v.synced || v.staleSync) return { do: 'sync' };
  const epic = v.epics.find((e) => !e.merged && !e.tickets.every((t) => t.state === 'done' || t.state === 'superseded'));
  if (!epic) return { do: 'end' };

  // What a decision waits on comes first: a run at a checkpoint is held by it, and a ticket without a design is held by the designer.
  if (v.launch && !v.launch.ingested) return { do: v.launch.started ? 'ingest' : 'launch', id: v.launch.id, leg: v.launch.leg };
  if (v.pendingWrites.length) return { do: 'replan', writes: v.pendingWrites };
  if (v.raw.length) return { do: 'clarify', count: v.raw.length };
  const open = v.points.filter((p) => p.state === 'open');
  if (open.length) return { do: 'decide', count: open.length };
  const designing = epic.tickets.filter((t) => t.state === 'designing');
  const undesigned = designing.filter((t) => t.design === null);
  if (undesigned.length) return { do: 'design', epic, tickets: undesigned };
  if (designing.length) return { do: 'post', ticket: designing[0]! };

  const building = epic.tickets.find((t) => t.state === 'building');
  if (building) return { do: 'build', ticket: building };
  const published = epic.tickets.find((t) => t.state === 'published');
  if (published) return { do: 'merge', ticket: published };

  if (epic.tickets.some((t) => t.state === 'planned')) {
    const gate = epic.audit.step;
    if (gate.do === 'probe') return { do: 'probe', epic, lines: gate.lines };
    if (gate.do === 'audit') return { do: 'audit', epic };
    if (gate.do === 'readapt') return { do: 'clarify', count: gate.failing.length };
    if (gate.do === 'stop') return { do: 'stop', why: gate.why };
  }
  const due = navigation(v, epic);
  if (due) return { do: 'navigate', epic, reason: due, crossed: now(v) };

  const conflicts = epic.tickets.filter((t) => t.state === 'planned' && t.conflict).map((t) => t.conflict!);
  const ready = epic.tickets.find((t) => t.ready);
  const barred = beforeStart({ settled: v.settled, started: v.started, terms: v.terms, conflicts });
  if (barred && (ready || conflicts.length)) return { do: 'stop', why: barred };
  if (ready) return { do: 'run', ticket: ready };

  const held = leaveEpic({ id: epic.id, tickets: epic.tickets.map((t) => ({ id: t.id, state: t.state })), redLive: epic.redLive });
  if (held) return { do: 'stop', why: held };

  const pulled = Object.values(epic.pulls);
  if (!pulled.length || epic.liveGreen(pulled[0]!.heads) < epic.lines.length) return { do: 'epic-pr', epic };
  const heads = pulled[0]!.heads;
  if (beforeMerge(v.navigations.filter((n) => n.epic === epic.id && n.reason === 'before-merge'), heads)) return { do: 'navigate', epic, reason: 'before-merge', crossed: now(v) };
  if (!v.terms.mergeEpics) return { do: 'stop', why: `epic boundary: ${epic.id} is complete, and a person merges its pull requests` };
  const reviewed = reviewCovers(epic.review, heads);
  if (reviewed.covers) {
    if (reviewed.approved) return { do: 'merge-epic', epic };
    return { do: 'stop', why: `the reviewer did not approve ${epic.id}'s head` };
  }
  return { do: 'review', epic };
}

const plain = (text: string) => text.replace(/`/g, "'");

/** What is due now, as one command a session can run. */
export function next(v: DriveView): string {
  const step = nextStep(v);
  const at = shellWord(v.roadmap);
  switch (step.do) {
    case 'ended': return `${v.roadmap} is ended: ${v.ended}`;
    case 'resume': return `The drive is stopped: ${plain(step.why)}. Once that is settled, \`drive.mts resume ${at}\`.`;
    case 'sync': return `The tracker was not read yet: \`drive.mts sync ${at}\`.`;
    case 'launch': return `Launch ${step.id} (${step.leg}) was printed and never started: \`drive.mts args ${at} ${step.leg}\` prints its arguments again; start ${PLUGIN}:${DRIVE_WORKFLOW} with them.`;
    case 'ingest': return `Launch ${step.id} (${step.leg}) is not ingested: \`drive.mts ingest ${at}\`.`;
    case 'clarify': return `${step.count} raw point(s) are not clarified: \`drive.mts args ${at} clarify\`, then start ${PLUGIN}:${DRIVE_WORKFLOW} with them.`;
    case 'decide': return `${step.count} point(s) are undecided: \`drive.mts args ${at} decide\`, then start ${PLUGIN}:${DRIVE_WORKFLOW} with them.`;
    case 'design': return `${step.tickets.map((t) => t.id).join(' ')} have no design: \`drive.mts args ${at} design ${shellWord(step.epic.id)}\`, then start ${PLUGIN}:${DRIVE_WORKFLOW} with them.`;
    case 'post': return `${step.ticket.id}'s design is written: \`drive.mts design-body ${at} ${shellWord(step.ticket.id)}\` prints the tracker write to make, which \`posted\` then records.`;
    case 'probe': return `${step.epic.id}'s live lines are not probed: \`drive.mts probe ${at} ${shellWord(step.epic.id)}\`.`;
    case 'audit': return `${step.epic.id}'s live lines are probed: \`drive.mts args ${at} audit ${shellWord(step.epic.id)}\`, then start ${PLUGIN}:${DRIVE_WORKFLOW} with them.`;
    case 'replan': return `${step.writes.length} re-plan write(s) wait for the session: \`drive.mts replan ${at}\` prints them, and \`drive.mts posted ${at} <write> [<new ticket>]\` records each.`;
    case 'navigate': return `The navigator is due at ${step.epic.id} (${step.reason}): \`drive.mts args ${at} navigate ${shellWord(step.epic.id)}\`, then start ${PLUGIN}:${DRIVE_WORKFLOW} with them.`;
    case 'review': return `${step.epic.id}'s pull requests are open: \`drive.mts args ${at} review ${shellWord(step.epic.id)}\`, then start ${PLUGIN}:${DRIVE_WORKFLOW} with them.`;
    case 'build': return step.ticket.started
      ? `${step.ticket.id} is building: \`run-record.mts next ${shellWord(step.ticket.runKey!)}\` names what is due.`
      : `${step.ticket.id} has no run: \`drive.mts run ${at} ${shellWord(step.ticket.id)}\` prints its start.`;
    case 'merge': return `${step.ticket.id} is published: \`drive.mts merge ${at} ${shellWord(step.ticket.id)}\`.`;
    case 'run': return `\`drive.mts run ${at} ${shellWord(step.ticket.id)}\` starts ${step.ticket.id}.`;
    case 'epic-pr': return `${step.epic.id} is complete: \`drive.mts epic-pr ${at} ${shellWord(step.epic.id)}\` opens its pull requests and runs its live checks.`;
    case 'merge-epic': return `${step.epic.id} is approved: \`drive.mts merge-epic ${at} ${shellWord(step.epic.id)}\`.`;
    case 'stop': return `The drive stops: \`drive.mts stop ${at} ${shellWord(plain(step.why))}\`.`;
    case 'end': return `The roadmap is finished: \`drive.mts end ${at} finished\`.`;
  }
}

const slug = (id: string) => id.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');

/** An epic's branch name in every repository: its own namespace, apart from the runs' `relay/`. */
export const epicBranchName = (epic: string) => `relay-epic/${slug(epic)}`;

export const trackerOf = (id: string, ports: Ports): Tracker => {
  const found = ports.trackers.find((t) => t.parse(id) === id);
  if (!found) throw new Refused(`no tracker here reads ${id}`);
  return found;
};

/** Stop the drive on a tracker read it refused, with the tracker's reason; a refusal of the drive's own is passed on. */
async function guarded<T>(drive: DriveRecord, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof Refused) throw error;
    const why = `the tracker refused a read: ${(error as Error).message}`;
    stop(drive, why);
    throw new Refused(`the drive stops: ${why}`);
  }
}

/**
 * Read the tracker: the roadmap's epics in order, each with its done-when and its tickets, their blockers, labels and
 * live lines, and for each open ticket and each epic whether its writers may be built from (rules/intake.mts).
 */
export async function sync(drive: DriveRecord, ports: Ports): Promise<{ epics: number; tickets: number }> {
  const tracker = trackerOf(drive.roadmap, ports);
  const kids = await tracker.children(drive.roadmap);
  const grand = await Promise.all(kids.map((k) => tracker.children(k.id)));
  const nested = grand.some((g) => g.length > 0);
  const decisions = driveView(drive).terms.decisions;
  const under = decisions === null ? null : (nested ? kids.find((_, i) => grand[i]!.some((g) => g.id === decisions))?.id : undefined) ?? (kids.some((k) => k.id === decisions) ? drive.roadmap : undefined);
  if (under) {
    const why = `${decisions} is the decisions ticket and a child of ${under}: remove the link, which would queue it as a ticket`;
    stop(drive, why);
    throw new Refused(why);
  }
  const groups = nested
    ? kids.map((k, i) => ({ id: k.id, title: k.title, state: k.state, body: k.body, tickets: grand[i]! }))
    : [{ id: drive.roadmap, title: drive.roadmap, state: 'open' as const, body: (await tracker.lookup(drive.roadmap))?.body ?? '', tickets: kids }];
  const epics = await guarded(drive, () => Promise.all(groups.map(async (g) => {
    const writers = writersOf(trackerOf(g.id, ports));
    const above = g.tickets.some((t) => t.state === 'open') ? await writers(g.id, g.body) : null;
    return {
      id: g.id, title: g.title, state: g.state, doneWhen: doneWhen(g.body), refused: above ? bodyRefusal(above) : null,
      tickets: await Promise.all(g.tickets.map(async (t) => {
        const read = design(t.body);
        const home = tracker.place(t.id)?.repo ?? null;
        const refused = t.state === 'open' ? intakeRefusal(await writersOf(trackerOf(t.id, ports))(t.id, t.body), above) : null;
        return { id: t.id, title: t.title, state: t.state, labels: t.labels, blockers: await tracker.blockedBy(t.id), designed: read.signedOff !== null, live: read.live, incomplete: read.openPoints, home, repos: repositories(home, t.body), refused };
      })),
    };
  })));
  drive.append('synced', { epics });
  return { epics: epics.length, tickets: epics.reduce((n, e) => n + e.tickets.length, 0) };
}

const BUILT = ['merged', 'superseded'];

/**
 * A ticket's or epic's body as the tracker holds it now, for an agent to be handed or the drive to build from: its
 * writers are read again and the intake rule asked again, so an edit after `sync` is judged at this read. A ticket
 * refused is blocked as a point nobody decided; an epic refused stops the drive. A ticket the drive merged or
 * superseded passed the intake when it was open and is not judged again; a closed one it never built is.
 */
export async function liveBody(drive: DriveRecord, id: string, deps: Pick<Deps, 'ports'>): Promise<string> {
  const v = driveView(drive);
  const tracker = trackerOf(id, deps.ports);
  const item = await tracker.lookup(id);
  if (!item) throw new Refused(`${tracker.name} has no ticket ${id}`);
  const ticket = v.tickets.find((t) => t.id === id);
  if (ticket && BUILT.includes(ticket.state)) return item.body;
  if (ticket?.state === 'blocked') throw new Refused(`${id} is blocked: ${ticket.why}`);
  const epic = ticket ? v.epics.find((e) => e.id === ticket.epic) : v.epics.find((e) => e.id === id);
  if (!epic) return item.body;
  const above = ticket && epic.id !== id
    ? await guarded(drive, async () => {
      const owner = trackerOf(epic.id, deps.ports);
      return writersOf(owner)(epic.id, (await owner.lookup(epic.id))?.body ?? '');
    })
    : null;
  const own = await guarded(drive, () => writersOf(tracker)(id, item.body));
  const why = ticket ? intakeRefusal(own, above) : bodyRefusal(own);
  if (why === null) return item.body;
  if (ticket && ticket.state !== 'done') refusePoint(drive, id, `Whose edits steer ${id}?`, why);
  stop(drive, why);
  throw new Refused(`the drive stops: ${why}`);
}

const nameOf = (repo: string) => repo.split('/').pop()!;

const startLine = (drive: DriveRecord, ticket: TicketView, kind: string, clones: Record<string, string>, bases: Record<string, string>) => [
  'run-record.mts start', shellWord(ticket.id), '--kind', kind, '--straight', '--drive', shellWord(drive.roadmap),
  ...Object.entries(clones).flatMap(([name, dir]) => ['--source', shellWord(`${name}=${dir}`)]),
  ...Object.entries(bases).flatMap(([name, branch]) => ['--base', shellWord(`${name}=${branch}`)]),
].join(' ');

/** A ticket the drive cannot build on becomes a point nobody decided: it is refused and blocks only that ticket. */
export function refusePoint(drive: DriveRecord, ticket: string, question: string, why: string): never {
  const id = `D${driveView(drive).points.length + 1}`;
  drive.append('point', { id, from: [], question, tickets: [ticket], paths: [], theme: 'none', launch: null });
  drive.append('point-refused', { point: id, why });
  throw new Refused(`${ticket} is blocked: ${why}`);
}

function refuse(drive: DriveRecord, ticket: string, why: string): never {
  drive.append('blocked', { ticket, why });
  throw new Refused(`${ticket} is blocked: ${why}`);
}

/**
 * Prepare a ticket's run and print its `start` line: the drive's bare clone of each repository, the epic branch made
 * lazily from the default branch, and the line that starts the run on them. Only the ticket `next` names may start.
 */
export async function run(drive: DriveRecord, id: string, deps: Deps): Promise<string> {
  const v = driveView(drive);
  const step = nextStep(v);
  const again = step.do === 'build' && step.ticket.id === id && step.ticket.runKey !== null && drive.run(step.ticket.runKey) === null;
  if (!again && !(step.do === 'run' && step.ticket.id === id)) {
    throw new Refused(step.do === 'stop' ? `${id} may not start: ${step.why}` : `${id} is not what the drive is at: ${next(v)}`);
  }
  const ticket = (step as { ticket: TicketView }).ticket;
  const epic = v.epics.find((e) => e.id === ticket.epic)!;
  const tracker = trackerOf(id, deps.ports);
  const body = await liveBody(drive, id, deps);
  const designed = design(body);
  if (designed.signedOff === null && ticket.posted === null) refuse(drive, id, 'it has no design: nothing a person signed off, and nothing the drive posted');
  if (designed.live.length && ticket.posted === null) refuse(drive, id, 'its design has live lines that no drive designer wrote, and the session approves none');

  if (ticket.posted !== null && liveDigest(designed.live) !== ticket.posted.digest) {
    refusePoint(drive, id, `The live lines of ${id} differ from the ones the drive posted`, 'its live lines changed after the drive posted its design, so none of them runs');
  }

  const repos = repositories(tracker.place(id)?.repo ?? null, body);
  if (!repos.length) throw new Refused(`${id} names no repository`);
  const clones: Record<string, string> = {};
  const bases: Record<string, string> = {};
  for (const repo of repos) {
    const name = nameOf(repo);
    const where = deps.locate(repo);
    clones[name] = ensureClone(where.url, cloneDir(drive.folder, name), where.checkout);
    const branch = epic.branches[name] ?? epicBranchName(epic.id);
    if (epic.branches[name] === undefined) {
      if (remoteTip(clones[name]!, branch) === null) pushTo(clones[name]!, revParse(clones[name]!, `origin/${defaultBranch(clones[name]!)}`), branch);
      drive.append('epic-branch', { epic: epic.id, repo: name, branch });
    }
    bases[name] = branch;
  }
  if (!again) drive.append('run-started', { ticket: id, key: id, epic: epic.id, repos: Object.keys(clones) });
  return startLine(drive, ticket, designed.kind, clones, bases);
}

/** Pin a run's live approval from what the drive posted: the digest comes from `posted`, never from the session. */
export function approve(drive: DriveRecord, id: string): void {
  const v = driveView(drive);
  const ticket = v.tickets.find((t) => t.id === id);
  if (!ticket?.runKey) throw new Refused(`${id} has no run of this drive`);
  const record = drive.run(ticket.runKey);
  if (!record) throw new Refused(`${id}'s run was not started`);
  if (!ticket.posted) refuse(drive, id, 'no live lines were posted for it, so none can be approved');
  try {
    approveLive(record, ticket.posted.digest, `relay:drive ${drive.roadmap}`);
  } catch (error) {
    if (error instanceof Refused) refuse(drive, id, error.message);
    throw error;
  }
}

export function stop(drive: DriveRecord, why: string): void {
  if (!why.trim()) throw new Refused('stop needs the reason');
  drive.append('stopped', { why });
}

export function resume(drive: DriveRecord, tickets: string[]): void {
  const v = driveView(drive);
  if (v.stopped === null && !tickets.length) throw new Refused(`${drive.roadmap} is not stopped`);
  drive.append('resumed', { unblock: tickets.length ? tickets : 'all' });
}

export function end(drive: DriveRecord, why: string): void {
  if (!why.trim()) throw new Refused('end needs the reason');
  drive.append('ended', { why });
}

const ROLE_MAX_STEPS = 5;

/** The dispatches the tickets left would cost, by role: the fewest, and the most with every fix round spent. Assumes one repository and at most five plan steps per ticket. */
export function estimate(v: DriveView): { tickets: number; roles: Record<string, [number, number]> } {
  const left = v.tickets.filter((t) => !['merged', 'done', 'superseded'].includes(t.state)).length;
  const tickets = v.terms.maxTickets === null ? left : Math.min(left, v.terms.maxTickets);
  const rounds = 1 + DEFAULT_FIX_ROUNDS;
  const per: Record<string, [number, number]> = { planner: [1, 2], implementer: [1, ROLE_MAX_STEPS], gate: [1, rounds], verifier: [0, rounds], fixer: [0, DEFAULT_FIX_ROUNDS * CHECK_NODES.length] };
  for (const agent of CHECK_NODES.flatMap((node) => NODE_AGENTS[node])) per[agent] = [1, rounds];
  return { tickets, roles: Object.fromEntries(Object.entries(per).map(([role, [min, max]]) => [role, [min * tickets, max * tickets]])) };
}

/** What the drive's runs and points show across the roadmap: derived from the record when read, never stored. */
export const signals = (drive: DriveRecord): Signals => driveView(drive).signals;

export function status(v: DriveView): string {
  return [
    `### relay drive ${v.roadmap}: ${v.ended !== null ? `ended (${v.ended})` : v.stopped !== null ? `stopped (${v.stopped})` : 'open'}`,
    '',
    ...v.epics.flatMap((e) => [`${e.id} ${e.title}${e.merged ? ' (merged)' : ''}`, ...e.tickets.map((t) => `- ${t.id} ${t.state}${t.why ? `: ${t.why}` : ''}${t.waitingOn.length ? ` (waiting on ${t.waitingOn.join(' ')})` : ''}`)]),
  ].join('\n');
}
