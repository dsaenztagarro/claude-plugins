// One start of the build-nodes workflow: the run's flow, from the top, over
// the answers it was handed, each step it asks an agent of the type its label
// names with its kind's schema, the label and launch pinned as constants.
import { SCHEMAS } from '../../scripts/run/answer-contract.mts';
import { agentTypeOf, parseLabel, type LabelKind } from '../../scripts/run/labels.mts';
import { validate } from './args.mts';
import { flow } from './flow.mts';
import { conduct, type Runtime } from './runtime.mts';

/** A schema with the label and launch its answer must echo pinned as constants. */
export function pinned(schema: unknown, label: string, launch: string): Record<string, unknown> {
  const s = schema as { properties: Record<string, unknown> };
  return { ...s, properties: { ...s.properties, label: { type: 'string', const: label }, launch: { type: 'string', const: launch } } };
}

export interface Result { key: string; launch: string; asked: string[]; done: boolean; next: string[]; read: string[]; wait?: string }

export async function start(raw: unknown, rt: Runtime): Promise<Result> {
  const input = validate(raw);
  const progress = await conduct(flow(input), rt, (ask) => ({
    label: ask.label, phase: ask.phase, agentType: agentTypeOf(parseLabel(ask.label)!), schema: pinned(SCHEMAS[ask.kind as LabelKind], ask.label, input.launch),
  }));
  const ended = progress.wait ? `waits at the ${progress.wait.checkpoint} checkpoint`
    : progress.done ? null
      : progress.next.length ? `${progress.next.join(' ')} gave no answer` : `${progress.read.join(' ')} answered, read from the record by the next start`;
  if (ended) rt.log(`stopped: ${ended}`);
  return { key: input.key, launch: input.launch, asked: progress.asked, done: progress.done, next: progress.next, read: progress.read, ...(progress.wait ? { wait: progress.wait.checkpoint } : {}) };
}
