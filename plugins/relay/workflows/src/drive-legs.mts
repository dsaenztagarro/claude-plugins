// One launch of the drive-nodes workflow: the leg the drive printed the
// arguments for, run as code. The drive decided which leg is due; the workflow
// asks that leg's agents, each with its kind's schema from the drive contract,
// the label and launch pinned as constants and the agent type the label names.
// The hooks write each answer to the drive's record, and `drive.mts ingest`
// decides what counts.
import { DRIVE_SCHEMAS, driveAgentOf, driveLabel, parseDriveLabel, type DriveKind } from '../../scripts/run/drive-contract.mts';
import { validate, type DriveArgs } from './drive-args.mts';
import * as brief from './drive-prompts.mts';
import type { Runtime } from './runtime.mts';

export interface Result { launch: string; leg: string; asked: string[]; stopped?: string }

/** A leg that cannot go on; ingest says what was not answered, and the drive prints the leg again. */
class Stopped extends Error {}

const PHASE: Record<DriveKind, string> = { design: 'Design', clarify: 'Clarify', decide: 'Decide', review: 'Review', audit: 'Audit', navigate: 'Navigate' };

function pinned(kind: DriveKind, label: string, launch: string): Record<string, unknown> {
  const schema = DRIVE_SCHEMAS[kind] as { properties: Record<string, unknown> };
  return { ...schema, properties: { ...schema.properties, label: { type: 'string', const: label }, launch: { type: 'string', const: launch } } };
}

export async function run(raw: unknown, rt: Runtime): Promise<Result> {
  const args: DriveArgs = validate(raw);
  const asked: string[] = [];
  const result: Result = { launch: args.launch, leg: args.leg, asked };
  const ask = async (kind: DriveKind, parts: Record<string, string>, prompt: (label: string) => string) => {
    const label = driveLabel(kind, parts);
    asked.push(label);
    const answer = await rt.agent(prompt(label), { label, phase: PHASE[kind], agentType: driveAgentOf(parseDriveLabel(label)!), schema: pinned(kind, label, args.launch) });
    if (answer === null || answer === undefined) throw new Stopped(`${label} gave no answer`);
    return answer;
  };
  const all = async (thunks: (() => Promise<unknown>)[], what: string) => {
    if ((await rt.parallel(thunks)).some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
  };
  try {
    switch (args.leg) {
      case 'design':
        await all(args.tickets.map((t) => () => ask('design', { ticket: t.id }, (label) => brief.design(args, label, t))), 'the designers');
        break;
      case 'clarify':
        await ask('clarify', {}, (label) => brief.clarify(args, label));
        break;
      case 'decide':
        await all(args.points.map((p) => () => ask('decide', { point: p.id }, (label) => brief.decide(args, label, p))), 'the deciders');
        break;
      case 'review':
        await ask('review', { epic: args.epic!.id }, (label) => brief.review(args, label));
        break;
      case 'audit':
        await ask('audit', { epic: args.audit!.epic }, (label) => brief.audit(args, label));
        break;
      case 'navigate':
        await ask('navigate', { epic: args.navigate!.epic }, (label) => brief.navigate(args, label));
        break;
    }
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    result.stopped = error.message;
    rt.log(`stopped: ${error.message}`);
  }
  return result;
}
