// The order of a drive's agents, written once: the designers, the clarifier,
// the deciders, the verification auditor, the navigator and the epic's
// reviewer. A start is handed what the drive has for each and the answers its
// launch already holds: a stage handed nothing asks nobody, a step with an
// answer starts no agent, and a step that answers nothing ends the start. It
// runs on the same drivers as a run's flow; the drive's ingest takes the
// answers and decides what counts.
import { DRIVE_SCHEMAS, driveAgentOf, driveLabel, parseDriveLabel, type DriveKind } from '../../scripts/run/drive-contract.mts';
import { validate, type DriveArgs } from './drive-args.mts';
import * as brief from './drive-prompts.mts';
import { Stopped, conduct, type Flow, type Runtime } from './runtime.mts';
import { pinned } from './start.mts';

export interface Result { launch: string; asked: string[]; done: boolean; next: string[] }

const PHASE: Record<DriveKind, string> = { design: 'Design', clarify: 'Clarify', decide: 'Decide', review: 'Review', audit: 'Audit', navigate: 'Navigate' };

/** The drive's flow over what one start is handed: where it ends, and what it asked. */
export function* driveFlow(args: DriveArgs): Flow<Result> {
  const answered = new Set(args.handed.map((h) => h.label));
  const asked: string[] = [];
  const next: string[] = [];
  function* ask(kind: DriveKind, parts: Record<string, string>, prompt: (label: string) => string): Flow<unknown> {
    const label = driveLabel(kind, parts);
    if (answered.has(label)) return true;
    asked.push(label);
    const answer = yield { ask: { label, kind, prompt: prompt(label), phase: PHASE[kind] } };
    if (answer === null || answer === undefined) {
      next.push(label);
      throw new Stopped(`${label} gave no answer`);
    }
    return answer;
  }
  function* all(flows: Flow<unknown>[], what: string): Flow<void> {
    const results = (yield { all: flows }) as unknown[];
    if (results.some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
  }
  try {
    yield* all(args.tickets.map((t) => ask('design', { ticket: t.id }, (label) => brief.design(args, label, t))), 'the designers');
    if (args.raw.length) yield* ask('clarify', {}, (label) => brief.clarify(args, label));
    yield* all(args.points.map((p) => ask('decide', { point: p.id }, (label) => brief.decide(args, label, p))), 'the deciders');
    if (args.audit) yield* ask('audit', { epic: args.audit.epic }, (label) => brief.audit(args, label));
    if (args.navigate) yield* ask('navigate', { epic: args.navigate.epic }, (label) => brief.navigate(args, label));
    if (args.epic) yield* ask('review', { epic: args.epic.id }, (label) => brief.review(args, label));
    return { launch: args.launch, asked, done: true, next };
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    return { launch: args.launch, asked, done: false, next };
  }
}

export async function startDrive(raw: unknown, rt: Runtime): Promise<Result> {
  const args = validate(raw);
  const result = await conduct(driveFlow(args), rt, (ask) => ({
    label: ask.label, phase: ask.phase, agentType: driveAgentOf(parseDriveLabel(ask.label)!), schema: pinned(DRIVE_SCHEMAS[parseDriveLabel(ask.label)!.kind], ask.label, args.launch),
  }));
  if (!result.done) rt.log(`stopped: ${result.next.join(' ')} gave no answer`);
  return result;
}
