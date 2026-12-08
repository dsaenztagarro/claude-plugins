// The drive's verification audit, its navigator and its re-plans: probing an
// epic's live lines itself, the arguments of the audit and navigate legs, the
// vouched answers of those legs, and the writes a re-plan asks the session to
// make and `posted` reads back. The decisions are the rules': rules/verifiable,
// rules/navigate and rules/replan; this module hands them facts and records
// what they answer.
//
// The drive never writes to the tracker. A re-plan's create, supersede and
// amend writes are printed, the session makes them, and `posted` records each
// only after reading the tracker back.
import fs from 'node:fs';
import { repositories } from '../resolver.mts';
import { probeAt } from '../live.mts';
import { liveBody, next, nextStep, trackerOf, type Deps } from './drive.mts';
import { decisionsBody as renderDecisions } from './drive-render.mts';
import { driveView, type DriveView, type EpicView, type PointView } from './drive-view.mts';
import { defaultBranch, remoteTip, revParse } from './git.mts';
import { Refused } from './lifecycle.mts';
import { shellWord } from './model.mts';
import { briefFile, cloneDir, driveLayout, replanBodyFile, type DriveRecord } from './record.mts';
import { verdictOf } from './rules/navigate.mts';
import { auditPlanProblems, isEmpty, normalise, replanProblems, touched, writesOf, type PlanTicket } from './rules/replan.mts';
import { AUDIT_RAW } from './rules/verifiable.mts';
import { ensureClone } from './workspace.mts';

/** A ticket as the tracker showed it when an agent was handed it, written where the agent reads it. */
export function brief(drive: DriveRecord, id: string, body: string): string {
  fs.mkdirSync(driveLayout(drive.folder).results, { recursive: true });
  const file = briefFile(drive.folder, id);
  fs.writeFileSync(file, body);
  return file;
}

/** The epic's repositories' clones and the commit each ticket's `relay.json` is read at: the epic branch's tip, or the default branch before there is one. */
async function sitesOf(drive: DriveRecord, epic: EpicView, ticket: string, deps: Deps) {
  const tracker = trackerOf(ticket, deps.ports);
  const body = await liveBody(drive, ticket, deps);
  return repositories(tracker.place(ticket)?.repo ?? null, body).map((repo) => {
    const name = repo.split('/').pop()!;
    const where = deps.locate(repo);
    const clone = ensureClone(where.url, cloneDir(drive.folder, name), where.checkout);
    const branch = epic.branches[name];
    const ref = (branch ? remoteTip(clone, branch) : null) ?? revParse(clone, `origin/${defaultBranch(clone)}`);
    return { name, clone, ref };
  });
}

/** Probe every live line the audit waits on, as the drive: each result is a `probed` fact, and only such a fact counts. */
export async function probeEpic(drive: DriveRecord, epicId: string, deps: Deps): Promise<string[]> {
  const v = driveView(drive);
  const step = nextStep(v);
  if (step.do !== 'probe' || step.epic.id !== epicId) throw new Refused(`probe is not what the drive is at: ${next(v)}`);
  const out: string[] = [];
  for (const l of step.lines) {
    const sites = await sitesOf(drive, step.epic, l.ticket, deps);
    const { problems, notices } = probeAt(sites.map((s) => ({ clone: s.clone, ref: s.ref })), [l.live!], deps.env);
    drive.append('probed', { epic: epicId, ticket: l.ticket, line: l.line, digest: l.digest, ok: problems.length === 0, problems, notices, ref: Object.fromEntries(sites.map((s) => [s.name, s.ref])) });
    out.push(`${l.ticket} ${l.line}: ${problems.length ? `red (${problems.join('; ')})` : 'green'}`);
  }
  return out;
}

/** A ticket closed in the tracker that the drive did not merge: nothing of it is built or judged, so no leg reads it. */
export const neverBuilt = (t: { state: string; merged: boolean }): boolean => t.state === 'done' && !t.merged;

export async function auditArgs(drive: DriveRecord, epic: EpicView, deps: Deps) {
  const remaining = epic.audit.facts.remaining;
  return {
    epic: epic.id, title: epic.title, doneWhen: epic.doneWhen,
    tickets: await Promise.all(epic.counted.filter((t) => t.state !== 'blocked' && !neverBuilt(t)).map(async (t) => {
      const body = await liveBody(drive, t.id, deps);
      const own = remaining.filter((l) => l.ticket === t.id).map((l) => ({ id: l.line, title: l.title, digest: l.digest, probe: l.probe }));
      const built = own.length ? [] : epic.audit.facts.lines.filter((l) => l.ticket === t.id).map((l) => ({ id: l.line, title: '(already built)', digest: 'built', probe: null }));
      return { id: t.id, brief: brief(drive, t.id, body), lines: [...own, ...built] };
    })),
  };
}

export async function navigateArgs(drive: DriveRecord, v: DriveView, epic: EpicView, reason: string, crossed: string[], deps: Deps) {
  const repos = Object.entries(epic.branches).map(([name, branch]) => ({ name, clone: cloneDir(drive.folder, name), branch }));
  const body = async (id: string) => brief(drive, id, await liveBody(drive, id, deps));
  const decisions = v.terms.decisions;
  return {
    epic: epic.id, title: epic.title, reason, crossed, repos,
    heads: Object.fromEntries(repos.map((r) => [r.name, remoteTip(r.clone, r.branch) ?? ''])),
    plan: await body(epic.id),
    designs: await Promise.all(epic.counted.filter((t) => !['merged', 'done', 'blocked'].includes(t.state)).map(async (t) => ({ id: t.id, brief: await body(t.id) }))),
    decisions: decisions ? { id: decisions, brief: brief(drive, decisions, renderDecisions(v)) } : null,
  };
}

type Launch = NonNullable<DriveView['launch']>;
const objects = (value: unknown): Record<string, any>[] => (Array.isArray(value) ? value : []);

/** Take the auditor's answer: every line handed with a probe judged once, every done-when line mapped, every mapped line the epic's own. */
export function takeAudit(drive: DriveRecord, launch: Launch, epic: string, out: Record<string, any>): string[] {
  const handed = launch.args.audit as { epic: string; doneWhen: string[]; tickets: { id: string; lines: { id: string; digest: string; probe: unknown }[] }[] } | null;
  if (!handed || handed.epic !== epic) return [`${epic} is not the epic handed to the auditor`];
  const lines = handed.tickets.flatMap((t) => t.lines.map((l) => ({ ticket: t.id, ...l })));
  const judged = objects(out.lines);
  const problems: string[] = [];
  for (const j of judged) if (!lines.some((l) => l.ticket === j.ticket && l.id === j.line)) problems.push(`${j.ticket} ${j.line} is no line handed to the auditor`);
  for (const l of lines.filter((x) => x.probe !== null)) {
    const count = judged.filter((j) => j.ticket === l.ticket && j.line === l.id).length;
    if (count !== 1) problems.push(`${l.ticket} ${l.id} is judged ${count} times, and once is due`);
  }
  const coverage = objects(out.coverage);
  for (const c of coverage) {
    if (!handed.doneWhen.includes(c.done)) problems.push(`"${c.done}" is no done-when line handed to the auditor`);
    for (const r of objects(c.covered)) if (!lines.some((l) => l.ticket === r.ticket && l.id === r.line)) problems.push(`"${c.done}" names ${r.ticket} ${r.line}, a line the epic does not have`);
  }
  for (const done of handed.doneWhen) if (coverage.filter((c) => c.done === done).length !== 1) problems.push(`"${done}" is mapped ${coverage.filter((c) => c.done === done).length} times, and once is due`);
  if (problems.length) return problems;
  drive.append('audited', {
    epic, launch: launch.id, summary: out.summary,
    judged: judged.map((j) => ({ ticket: j.ticket, line: j.line, digest: lines.find((l) => l.ticket === j.ticket && l.id === j.line)!.digest, autonomous: j.autonomous === true, why: j.why })),
    coverage: coverage.map((c) => ({ done: c.done, covered: objects(c.covered).map((r) => ({ ticket: r.ticket, line: r.line })) })),
  });
  return [];
}

const planTickets = (v: DriveView): Map<string, PlanTicket> =>
  new Map(v.tickets.map((t) => [t.id, { signedOff: t.signedOff, merged: t.state === 'merged' || t.state === 'done', superseded: t.state === 'superseded', repos: t.sites, home: t.home }]));

/** Record a re-plan the rules allow, as the writes it asks for; or the problems that refuse it. */
function replanned(drive: DriveRecord, v: DriveView, epic: string, source: string, launch: string, plan: ReturnType<typeof normalise>): string[] {
  const problems = replanProblems(plan, planTickets(v));
  if (problems.length) return problems;
  const id = `R${v.replans.length + 1}`;
  drive.append('replan', { id, epic, source, launch, writes: writesOf(id, plan, epic) });
  return [];
}

/**
 * The re-plan a decider's answer carries, recorded when the rules allow it. A point that raised a failing live line
 * stands only with one: no decision without a re-plan makes the line autonomous. Returns why the answer is refused.
 */
export function takeReplan(drive: DriveRecord, v: DriveView, point: PointView, raw: unknown, launch: string): string | null {
  const plan = normalise(raw);
  const audit = point.from.some((id) => AUDIT_RAW.test(id));
  if (isEmpty(plan) && !audit) return null;
  const epic = v.tickets.find((t) => t.id === point.tickets[0])?.epic ?? '';
  const keys = point.from.filter((id) => AUDIT_RAW.test(id));
  const problems = isEmpty(plan) ? ['a decision about a failing live line must re-plan: no decision without a re-plan makes it autonomous']
    : auditPlanProblems(plan, keys).length ? auditPlanProblems(plan, keys) : replanned(drive, v, epic, point.id, launch, plan);
  if (!problems.length) return null;
  drive.append('point-refused', { point: point.id, why: problems.join('; '), plan: !isEmpty(plan) });
  return problems.join('; ');
}

/** Take the navigator's answer: its verdict as it counts, and the re-plan it asks for, or a refused plan. */
export function takeNavigate(drive: DriveRecord, v: DriveView, launch: Launch, epic: string, out: Record<string, any>): string[] {
  const handed = launch.args.navigate as { epic: string; reason: string; crossed: string[]; heads: Record<string, string> } | null;
  if (!handed || handed.epic !== epic) return [`${epic} is not the epic handed to the navigator`];
  const evidence = ((out.evidence ?? []) as string[]).filter((e) => e.trim());
  const verdict = verdictOf({ verdict: out.verdict, evidence });
  drive.append('navigated', { epic, reason: handed.reason, crossed: handed.crossed, heads: handed.heads, verdict, evidence, summary: out.summary, launch: launch.id });
  const plan = normalise(out.replan);
  if (verdict === 'continue' || isEmpty(plan)) return [];
  const problems = replanned(drive, v, epic, 'navigate', launch.id, plan);
  if (problems.length) {
    const id = `D${v.points.length + 1}`;
    drive.append('point', { id, from: [], question: `The navigator's ${verdict} of ${epic}: ${out.summary}`, tickets: [], touches: touched(plan), plan: true, paths: [], theme: 'none', launch: launch.id });
    drive.append('point-refused', { point: id, why: problems.join('; '), plan: true });
  }
  return [];
}

/** Print the writes of every re-plan the session has yet to make, each body in a file of its own. */
export function printReplan(drive: DriveRecord): string {
  const v = driveView(drive);
  if (!v.pendingWrites.length) throw new Refused(`no re-plan write waits: ${next(v)}`);
  fs.mkdirSync(driveLayout(drive.folder).bodies, { recursive: true });
  const at = shellWord(drive.roadmap);
  const lines = v.pendingWrites.flatMap((w) => {
    if (w.kind === 'supersede') {
      const by = /^R\d+\.\d+$/.test(w.replacement) ? `the ticket ${w.replacement} creates` : w.replacement;
      return [`${w.id}: close ${w.ticket} as not planned, with a comment linking its replacement (${by}); then \`drive.mts posted ${at} ${w.id}\`.`];
    }
    const file = replanBodyFile(drive.folder, w.id);
    fs.writeFileSync(file, w.body);
    if (w.kind === 'amend') return [`${w.id}: replace the description of ${w.ticket} with the body in ${file}`, `then \`drive.mts posted ${at} ${w.id}\`.`];
    return [
      `${w.id}: create a ticket titled ${shellWord(w.title)} under ${w.parent}; body in ${file}`,
      ...(w.blocks.length ? [`  it blocks ${w.blocks.join(', ')}`] : []), ...(w.blockedBy.length ? [`  it is blocked by ${w.blockedBy.join(', ')}`] : []),
      `then \`drive.mts posted ${at} ${w.id} <new ticket>\`.`,
    ];
  });
  return lines.join('\n');
}

export const WRITE = /^R\d+\.\d+$/;

/** Record a re-plan write the session made, after reading the tracker back: what the drive printed is what must be there. */
export async function postedWrite(drive: DriveRecord, id: string, ticket: string | undefined, deps: Deps): Promise<void> {
  const v = driveView(drive);
  const write = v.replans.flatMap((r) => r.writes).find((w) => w.id === id);
  if (!write) throw new Refused(`${id} is no write of a re-plan`);
  if (write.posted) throw new Refused(`${id} is recorded already`);
  if (write.kind === 'create') {
    if (!ticket) throw new Refused(`${id} names the ticket the session created: \`drive.mts posted ${shellWord(drive.roadmap)} ${id} <new ticket>\``);
    const tracker = trackerOf(ticket, deps.ports);
    const child = (await tracker.children(write.parent)).find((c) => c.id === ticket);
    if (!child) throw new Refused(`${ticket} is not a ticket of ${write.parent}`);
    if (child.title !== write.title) throw new Refused(`${ticket} is titled "${child.title}", not "${write.title}"`);
    if (child.body.trim() !== write.body.trim()) throw new Refused(`${ticket} reads back with a description other than the one printed`);
    for (const waiting of write.blocks) {
      if (!(await tracker.blockedBy(waiting)).some((b) => b.id === ticket)) throw new Refused(`${ticket} does not block ${waiting}`);
    }
    const blocked = await tracker.blockedBy(ticket);
    for (const first of write.blockedBy) if (!blocked.some((b) => b.id === first)) throw new Refused(`${ticket} is not blocked by ${first}`);
    drive.append('replan-posted', { write: id, kind: 'create', ticket });
    return;
  }
  const item = await trackerOf(write.ticket, deps.ports).lookup(write.ticket);
  if (!item) throw new Refused(`no ticket ${write.ticket} in the tracker`);
  if (write.kind === 'supersede') {
    if (item.state !== 'closed') throw new Refused(`${write.ticket} is still open: close it as not planned first`);
    if (WRITE.test(write.replacement) && !v.replans.flatMap((r) => r.writes).find((w) => w.id === write.replacement)?.posted) throw new Refused(`${write.replacement} is not recorded yet: record the ticket it creates first`);
  } else if (item.body.trim() !== write.body.trim()) {
    throw new Refused(`${write.ticket} reads back with a description other than the one printed`);
  }
  drive.append('replan-posted', { write: id, kind: write.kind, ticket: write.ticket });
}
