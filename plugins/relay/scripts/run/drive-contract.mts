// The drive-nodes workflow's vocabulary: the label each agent's answer
// carries, the agent that answers it, and the shape of the answer. The
// workflow builds labels and hands agents these schemas; `drive.mts ingest`
// reads the labels back and holds every answer to the same schema. Bundled
// into the workflow, so it imports only the run's vocabulary.
//
//   design:<ticket>     the designer, for one ticket
//   clarify             the clarifier, over the raw points
//   decide:<point>      the decider, for one point
//   review:<epic>       the epic-reviewer, for one epic's head
import { answer, text, type Schema } from './answer-contract.mts';
import { PLUGIN } from './model.mts';

export const DRIVE_WORKFLOW = 'drive-nodes';

export const DRIVE_LABEL_PARTS = { design: ['ticket'], clarify: [], decide: ['point'], review: ['epic'] } as const;
export type DriveKind = keyof typeof DRIVE_LABEL_PARTS;
export const DRIVE_KINDS = Object.keys(DRIVE_LABEL_PARTS) as DriveKind[];

/** The agent that answers each kind of label. */
export const DRIVE_AGENT: Record<DriveKind, string> = { design: 'designer', clarify: 'clarifier', decide: 'decider', review: 'epic-reviewer' };

export interface DriveLabel { kind: DriveKind; parts: Record<string, string> }

export const driveLabel = (kind: DriveKind, parts: Record<string, string> = {}): string =>
  [kind, ...DRIVE_LABEL_PARTS[kind].map((part) => parts[part]!)].join(':');

export function parseDriveLabel(label: string): DriveLabel | null {
  const [kind, ...values] = label.split(':');
  if (!kind || !(kind in DRIVE_LABEL_PARTS)) return null;
  const names = DRIVE_LABEL_PARTS[kind as DriveKind];
  if (values.length !== names.length || values.some((v) => !v)) return null;
  return { kind: kind as DriveKind, parts: Object.fromEntries(names.map((n, i) => [n, values[i]!])) };
}

export const driveAgentOf = (label: DriveLabel): string => `${PLUGIN}:${DRIVE_AGENT[label.kind]}`;

const list = (description: string): Schema => ({ type: 'array', description, items: { type: 'string' } });
const point = (extra: Record<string, Schema> = {}, required: readonly string[] = []): Schema => ({
  type: 'object',
  properties: {
    question: text('The question only a decision can settle.'),
    paths: list('The code it touches, each as path:line.'),
    theme: text('The file name of one of the project\'s decision records, or none.'),
    ...extra,
  },
  required: ['question', 'paths', 'theme', ...required],
});

const live: Schema = {
  type: 'object',
  properties: {
    title: text('What the check shows.'),
    role: text('The target\'s role, as relay.json declares it.'),
    environment: { type: 'string', enum: ['isolated', 'shared'] },
    access: { type: 'string', enum: ['read', 'write'] },
    run: list('The commands that drive the check, in order.'),
    exit: { type: 'integer', description: 'The exit code the last command is expected to give.' },
    stdout: text('A regular expression the last command\'s stdout must match.'),
  },
  required: ['title', 'role', 'environment', 'access', 'run', 'exit', 'stdout'],
};

export const DRIVE_SCHEMAS: Record<DriveKind, Schema> = {
  design: answer({
    kind: { type: 'string', enum: ['story', 'bug'] },
    decisions: list('One line per decision, and why.'),
    repositories: list('owner/repo, one per line, the ticket\'s own included.'),
    acceptance: { type: 'array', minItems: 1, description: 'One line per behaviour the change must show, each provable by a test or a command.', items: { type: 'string' } },
    cause: text('A bug\'s cause and the failing test, by file and name; empty for a story.'),
    live: { type: 'array', description: 'Checks a command can run against a declared target; a check with no oracle is an open point instead.', items: live },
    open: { type: 'array', description: 'What the ticket leaves open that only a decision settles.', items: point() },
  }, ['kind', 'decisions', 'repositories', 'acceptance', 'live', 'open']),
  clarify: answer({
    points: {
      type: 'array',
      description: 'The raw points merged: duplicates become one point that names every ticket it affects.',
      items: point({ from: list('The ids of the raw points it covers.'), tickets: list('Every ticket it affects.') }, ['from', 'tickets']),
    },
  }, ['points']),
  decide: answer({
    decision: text('The decision, in a sentence or two.'),
    rationale: text('Why, from the code, the decision records and the research.'),
    sources: list('A path:line, a decision-record path or an https:// URL each.'),
    dismiss: { type: 'boolean', description: 'True when the decision is to leave a finding as it is.' },
  }, ['decision', 'rationale', 'sources']),
  review: answer({
    approved: { type: 'boolean', description: 'Whether the epic\'s diff meets every ticket\'s design.' },
    summary: text('What was checked, and what is missing when not approved.'),
    diffed: {
      type: 'array',
      description: 'One entry per repository: the commit you diffed against the default branch, exactly as the brief names it.',
      items: { type: 'object', properties: { repository: text('The repository, as the brief names it.'), head: text('The full commit SHA you diffed.') }, required: ['repository', 'head'] },
    },
  }, ['approved', 'summary', 'diffed']),
};
