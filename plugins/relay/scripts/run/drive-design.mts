// The drive's autonomous design: the arguments of a drive-nodes launch, the
// vouching for its answers, and what the drive writes to the tracker for them.
//
// The designer, the clarifier, the decider and the epic-reviewer answer through
// the workflow; hooks write each answer to the drive's record, and nothing
// counts until `ingest` has vouched for the launch and held each answer to the
// contract. This is the only module that passes `relay:decider` to a run's
// checkpoint, so that word is only ever the decider's, vouched for.
//
// The drive prints each tracker write, the session makes it, and `posted`
// records it, with the live lines' digest taken from the designer's answer and
// checked against the ticket read back; the tracker port stays read-only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { design } from '../resolver.mts';
import { conforms } from './answer-contract.mts';
import { DRIVE_SCHEMAS, parseDriveLabel, driveAgentOf } from './drive-contract.mts';
import { decisionsBody as renderDecisions, designBlock, spliceDesign } from './drive-render.mts';
import { driveView, rawOrigin, type DriveView } from './drive-view.mts';
import { next, nextStep, trackerOf, type Deps } from './drive.mts';
import { vouchLaunch, type Workflow } from './ingest.mts';
import { Refused, decide, dismiss, note } from './lifecycle.mts';
import { cloneDir, decisionsBodyFile, designBodyFile, driveLayout, type DriveRecord } from './record.mts';
import { auditArgs, brief, navigateArgs, takeAudit, takeNavigate, takeReplan } from './drive-audit.mts';
import { sameHeads } from './rules/merge.mts';
import { attachProblems, pointProblems, standing } from './rules/decision.mts';
import { lineDigests, liveDigest } from './rules/live.mts';
import { shellWord } from './model.mts';

const today = () => new Date().toISOString().slice(0, 10);

/**
 * The next launch's arguments, drawn once for the leg the drive is at. A launch printed and never started is printed
 * again; one started and not ingested is refused.
 */
export async function args(drive: DriveRecord, leg: string, subject: string | undefined, scripts: string, deps: Deps): Promise<Record<string, unknown>> {
  const v = driveView(drive);
  const last = v.launch;
  if (last && !last.ingested && !last.started) return last.args;
  if (last && !last.ingested) throw new Refused(`launch ${last.id} has not been ingested: \`drive.mts ingest ${shellWord(drive.roadmap)}\` first`);
  const step = nextStep(v);
  if (step.do !== leg) throw new Refused(`${leg} is not what the drive is at: ${next(v)}`);
  const id = crypto.randomBytes(6).toString('hex');
  const built: Record<string, unknown> = { launch: id, leg, roadmap: drive.roadmap, folder: drive.folder, scripts, tickets: [], raw: [], known: v.tickets.map((t) => t.id), points: [], epic: null, audit: null, navigate: null };
  if (step.do === 'design') {
    if (subject !== undefined && subject !== step.epic.id) throw new Refused(`${subject} is not the epic the drive is at: ${step.epic.id}`);
    built.tickets = await Promise.all(step.tickets.map(async (t) => {
      const item = await trackerOf(t.id, deps.ports).lookup(t.id);
      if (!item) throw new Refused(`no ticket ${t.id} in the tracker`);
      return { id: t.id, brief: brief(drive, t.id, item.body) };
    }));
  } else if (step.do === 'clarify') {
    built.raw = v.raw.map((r) => ({ id: r.id, ticket: r.ticket, source: r.source, what: r.what, paths: r.paths }));
  } else if (step.do === 'decide') {
    built.points = v.points.filter((p) => p.state === 'open').map((p) => ({ id: p.id, question: p.question, tickets: p.tickets, paths: p.paths, theme: p.theme }));
  } else if (step.do === 'review') {
    const pulled = Object.values(step.epic.pulls);
    built.epic = {
      id: step.epic.id, title: step.epic.title, heads: pulled[0]!.heads,
      repos: Object.entries(step.epic.branches).map(([name, branch]) => ({ name, clone: cloneDir(drive.folder, name), branch })),
      tickets: await Promise.all(step.epic.tickets.map(async (t) => {
        const item = await trackerOf(t.id, deps.ports).lookup(t.id);
        return { id: t.id, brief: brief(drive, t.id, item?.body ?? '') };
      })),
    };
  } else if (step.do === 'audit') {
    if (subject !== undefined && subject !== step.epic.id) throw new Refused(`${subject} is not the epic the drive is at: ${step.epic.id}`);
    built.audit = await auditArgs(drive, step.epic, deps);
  } else if (step.do === 'navigate') {
    if (subject !== undefined && subject !== step.epic.id) throw new Refused(`${subject} is not the epic the drive is at: ${step.epic.id}`);
    built.navigate = await navigateArgs(drive, v, step.epic, step.reason, step.crossed, deps);
  } else {
    throw new Refused(`no launch is drawn for ${leg}: ${next(v)}`);
  }
  drive.append('launch', { id, leg, args: built });
  return built;
}

interface Taken { label: string; kind: ReturnType<typeof parseDriveLabel> & {}; output: any }

function answersOf(drive: DriveRecord, launch: string, refused: string[]): Taken[] {
  const events = drive.events;
  const from = events.findLastIndex((e) => e.event === 'ingested' && e.launch === launch);
  const byLabel = new Map<string, Taken>();
  events.forEach((e, index) => {
    if (e.event !== 'answer' || index <= from || e.output?.launch !== launch) return;
    const label = parseDriveLabel(String(e.output?.label ?? ''));
    if (!label) return void refused.push(`${e.output?.label ?? 'an answer with no label'}: no label of this drive`);
    if (e.agentType !== driveAgentOf(label)) return void refused.push(`${e.output.label}: answered by ${e.agentType}, not ${driveAgentOf(label)}`);
    byLabel.set(e.output.label, { label: e.output.label, kind: label, output: e.output });
  });
  return [...byLabel.values()];
}

const FORGED = /\*\*Signed off:\*\*|\*\*Autonomous:\*\*|<!-- design:|[\r\n]/;

/** Every string of a designer's answer that would break out of its line in the rendered block. */
const forgedLines = (value: unknown): string[] =>
  typeof value === 'string' ? (FORGED.test(value) ? [value] : [])
    : Array.isArray(value) ? value.flatMap(forgedLines)
      : value && typeof value === 'object' ? Object.values(value).flatMap(forgedLines) : [];

const without =({ label: _l, launch: _n, ...rest }: Record<string, any>) => rest;

/** Hand a decision to the run it came from, as the decider's: the only place that word is passed. */
function toRun(drive: DriveRecord, v: DriveView, from: string[], out: { decision: string; rationale: string; dismiss?: boolean }, refused: string[]): void {
  for (const raw of from) {
    const origin = rawOrigin(raw);
    const ticket = origin && v.tickets.find((t) => t.id === origin.ticket);
    const run = ticket?.runKey ? drive.run(ticket.runKey) : null;
    if (!origin || !run) continue;
    const text = `${out.decision} (${out.rationale})`;
    try {
      if (origin.plan) note(run, text, 'relay:decider');
      else if (out.dismiss) dismiss(run, origin.finding!, text, 'relay:decider');
      else decide(run, origin.finding!, text, 'relay:decider');
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refused.push(`${raw}: the run was not taken: ${error.message}`);
    }
  }
}

export interface Ingested { took: string[]; refused: string[] }

/** Take a launch's answers into the drive's record, after vouching for the launch. */
export function ingest(drive: DriveRecord, workflow: Workflow): Ingested {
  const v0 = driveView(drive);
  const refusal = vouchLaunch(v0.launch && { event: { id: v0.launch.id, args: v0.launch.args } as any, started: v0.launch.started }, workflow, 'drive.mts args');
  if (refusal) throw new Refused(refusal);
  const launch = v0.launch!;
  const took: string[] = [];
  const refused: string[] = [];
  for (const a of answersOf(drive, launch.id, refused)) {
    const { kind, parts } = a.kind;
    const wrong = conforms(DRIVE_SCHEMAS[kind], a.output);
    if (wrong) {
      refused.push(`${a.label}: ${wrong}`);
      continue;
    }
    const v = driveView(drive);
    const out = without(a.output);
    switch (kind) {
      case 'design': {
        if (!(launch.args.tickets as { id: string }[]).some((t) => t.id === parts.ticket)) {
          refused.push(`${a.label}: ${parts.ticket} was not handed to the designer`);
          continue;
        }
        const problems = [
          ...forgedLines(out).map((s) => `${JSON.stringify(s.slice(0, 40))} cannot be a line of the design block: it holds a newline or a sign-off, autonomous or design marker`),
          ...(out.repositories as string[]).filter((r) => !/^[\w.-]+\/[\w.-]+$/.test(r)).map((r) => `${r} is not owner/repo`),
          ...(out.open as { question: string; paths: string[]; theme?: string }[]).flatMap((o) => pointProblems({ ...o, tickets: [parts.ticket!] }, new Set([parts.ticket!]))),
        ];
        const stated = design(designBlock(out, drive.roadmap, today())).live;
        if (stated.length !== (out.live as unknown[]).length) problems.push('a live check does not parse as a live line: its oracle must be an exit code and a regular expression');
        if (problems.length) {
          refused.push(`${a.label}: ${problems.join('; ')}`);
          continue;
        }
        drive.append('designed', { ticket: parts.ticket, launch: launch.id, answer: out, digest: liveDigest(stated) });
        break;
      }
      case 'clarify': {
        const known = new Set(v.tickets.map((t) => t.id));
        const handed = launch.args.raw as { id: string; ticket: string }[];
        const points = out.points as (Parameters<typeof pointProblems>[0] & { from: string[] })[];
        const problems = [...attachProblems(handed, points), ...points.flatMap((p) => pointProblems(p, known))];
        if (problems.length) {
          refused.push(`${a.label}: ${problems.join('; ')}`);
          continue;
        }
        points.forEach((p, i) => drive.append('point', { id: `D${v.points.length + i + 1}`, from: p.from, question: p.question, tickets: p.tickets, paths: p.paths, theme: p.theme, launch: launch.id }));
        break;
      }
      case 'decide': {
        const point = v.points.find((p) => p.id === parts.point);
        if (!point || point.state !== 'open' || !(launch.args.points as { id: string }[]).some((p) => p.id === point.id)) {
          refused.push(`${a.label}: ${parts.point} is not an open point handed to the decider`);
          continue;
        }
        const why = standing(out as Parameters<typeof standing>[0]);
        if (why) {
          drive.append('point-refused', { point: point.id, why });
          refused.push(`${a.label}: ${why}`);
          continue;
        }
        const plan = takeReplan(drive, v, point, out.replan, launch.id);
        if (plan) {
          refused.push(`${a.label}: ${plan}`);
          continue;
        }
        drive.append('decided', { point: point.id, decision: out.decision, rationale: out.rationale, sources: out.sources, dismiss: out.dismiss === true, launch: launch.id });
        toRun(drive, v, point.from, out as { decision: string; rationale: string; dismiss?: boolean }, refused);
        break;
      }
      case 'review': {
        const epic = launch.args.epic as { id: string; heads: Record<string, string> } | null;
        if (!epic || epic.id !== parts.epic) {
          refused.push(`${a.label}: ${parts.epic} is not the epic handed to the reviewer`);
          continue;
        }
        const diffed = Object.fromEntries((out.diffed as { repository: string; head: string }[]).map((d) => [d.repository, d.head]));
        if (!sameHeads(diffed, epic.heads)) {
          refused.push(`${a.label}: the heads it diffed (${JSON.stringify(diffed)}) are not the epic's heads (${JSON.stringify(epic.heads)})`);
          continue;
        }
        drive.append('epic-review', { epic: epic.id, approved: out.approved === true, heads: epic.heads, summary: out.summary, launch: launch.id });
        break;
      }
      case 'audit': {
        const wrong = takeAudit(drive, launch, parts.epic!, out);
        if (wrong.length) {
          refused.push(`${a.label}: ${wrong.join('; ')}`);
          continue;
        }
        break;
      }
      case 'navigate': {
        const wrong = takeNavigate(drive, v, launch, parts.epic!, out);
        if (wrong.length) {
          refused.push(`${a.label}: ${wrong.join('; ')}`);
          continue;
        }
        break;
      }
    }
    took.push(a.label);
  }
  drive.append('ingested', { launch: launch.id, took, refused });
  return { took, refused };
}

const ticketOf = (v: DriveView, id: string) => {
  const t = v.tickets.find((x) => x.id === id);
  if (!t) throw new Refused(`${id} is no ticket of this drive`);
  return t;
};

/** What a body write is, for the session to make: the file, and how each tracker takes it. */
function printWrite(id: string, file: string, deps: Deps): string {
  const tracker = trackerOf(id, deps.ports);
  const place = tracker.place(id);
  const how = place
    ? `\`gh issue edit ${place.number} --repo ${place.repo} --body-file ${shellWord(file)}\``
    : `the ${tracker.name} description, through its MCP server or command line`;
  return `Write ${file} as the description of ${id}: ${how}.`;
}

/** Render a ticket's autonomous design into its description and print the write the session makes. */
export async function designBody(drive: DriveRecord, id: string, deps: Deps): Promise<string> {
  const v = driveView(drive);
  const ticket = ticketOf(v, id);
  if (!ticket.design) throw new Refused(`${id} has no design the designer answered and ingest took`);
  const item = await trackerOf(id, deps.ports).lookup(id);
  if (!item) throw new Refused(`no ticket ${id} in the tracker`);
  const outcomes = v.points.filter((p) => p.state === 'decided' && p.tickets.includes(id)).map((p) => `${p.id}: ${p.decision}`);
  const block = designBlock(ticket.design.answer, drive.roadmap, today(), outcomes);
  fs.mkdirSync(driveLayout(drive.folder).results, { recursive: true });
  const file = designBodyFile(drive.folder, id);
  fs.writeFileSync(file, spliceDesign(item.body, block));
  return `${printWrite(id, file, deps)}\nThen record it: \`drive.mts posted ${shellWord(drive.roadmap)} ${shellWord(id)}\`.`;
}

/** Render the standing decisions ticket from the record alone and print the write. */
export function decisionsBody(drive: DriveRecord, deps: Deps): string {
  const v = driveView(drive);
  if (!v.terms.decisions) throw new Refused(`${drive.roadmap} names no decisions ticket: start the drive with --decisions <ticket>`);
  fs.mkdirSync(driveLayout(drive.folder).results, { recursive: true });
  const file = decisionsBodyFile(drive.folder);
  fs.writeFileSync(file, renderDecisions(v));
  return printWrite(v.terms.decisions, file, deps);
}

/**
 * Record that the session posted a ticket's design. The digest is the designer's, and the ticket is read back from the
 * tracker: one whose live lines parse to another digest is refused, whatever the session says it wrote.
 */
export async function posted(drive: DriveRecord, id: string, deps: Deps): Promise<void> {
  const ticket = ticketOf(driveView(drive), id);
  if (!ticket.design) throw new Refused(`${id} has no design the designer answered and ingest took`);
  const item = await trackerOf(id, deps.ports).lookup(id);
  if (!item) throw new Refused(`no ticket ${id} in the tracker`);
  const read = design(item.body);
  if (read.autonomous === null) throw new Refused(`${id}'s description holds no autonomous design: post the body \`design-body\` printed`);
  if (liveDigest(read.live) !== ticket.design.digest) {
    throw new Refused(`${id} reads back with live lines other than the designer's: nothing is recorded as posted`);
  }
  drive.append('posted', { ticket: id, digest: ticket.design.digest, lines: lineDigests(read.live) });
}
