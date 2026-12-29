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
//   audit:<epic>        the verification-auditor, for one epic's live lines
//   navigate:<epic>     the navigator, across one epic
import { answer, text, type Infer, type Schema } from './answer-contract.mts';
import { PLUGIN } from './model.mts';

export const DRIVE_WORKFLOW = 'drive-nodes';

export const DRIVE_LABEL_PARTS = { design: ['ticket'], clarify: [], decide: ['point'], review: ['epic'], audit: ['epic'], navigate: ['epic'] } as const;
export type DriveKind = keyof typeof DRIVE_LABEL_PARTS;
export const DRIVE_KINDS = Object.keys(DRIVE_LABEL_PARTS) as DriveKind[];

/** The agent that answers each kind of label. */
export const DRIVE_AGENT: Record<DriveKind, string> = { design: 'designer', clarify: 'clarifier', decide: 'decider', review: 'epic-reviewer', audit: 'verification-auditor', navigate: 'navigator' };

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

const list = (description: string) => ({ type: 'array', description, items: { type: 'string' } }) as const;
const point = <const P extends { readonly [name: string]: Schema }, const R extends readonly (keyof P & string)[]>(extra: P, required: R) => ({
  type: 'object',
  properties: {
    question: text('The question only a decision can settle.'),
    paths: list('The code it touches, each as path:line.'),
    theme: text('The file name of one of the project\'s decision records, or none.'),
    ...extra,
  },
  required: ['question', 'paths', 'theme', ...required],
}) as const;

const replan = {
  type: 'object',
  description: 'The changes to the tracker this answer asks for; every ticket it creates, closes or amends is made by the session, and a ticket a person signed off is never touched.',
  properties: {
    create: {
      type: 'array', description: 'Tickets to create under the epic.',
      items: { type: 'object', properties: { title: text('The new ticket\'s title.'), body: text('Its description.'), blockedBy: list('Tickets that must merge before it.'), blocks: list('Tickets that wait for it: it is placed first.') }, required: ['title', 'body', 'blockedBy', 'blocks'] },
    },
    supersede: {
      type: 'array', description: 'Tickets to close as not planned, each linking its replacement.',
      items: { type: 'object', properties: { ticket: text('The ticket to close.'), replacement: text('A ticket of this drive, or create:<n> for the n-th ticket of this answer (from 0).') }, required: ['ticket', 'replacement'] },
    },
    amend: {
      type: 'array', description: 'Tickets whose description is replaced.',
      items: { type: 'object', properties: { ticket: text('The ticket to amend.'), body: text('Its whole new description.') }, required: ['ticket', 'body'] },
    },
  },
} as const;

const live = {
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
} as const;

export const DRIVE_SCHEMAS = {
  design: answer({
    kind: { type: 'string', enum: ['story', 'bug'] },
    decisions: list('One line per decision, and why.'),
    repositories: list('owner/repo, one per line, the ticket\'s own included.'),
    acceptance: { type: 'array', minItems: 1, description: 'One line per behaviour the change must show, each provable by a test or a command.', items: { type: 'string' } },
    cause: text('A bug\'s cause and the failing test, by file and name; empty for a story.'),
    live: { type: 'array', description: 'Checks a command can run against a declared target; a check with no oracle is an open point instead.', items: live },
    open: { type: 'array', description: 'What the ticket leaves open that only a decision settles.', items: point({}, []) },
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
    replan,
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
  audit: answer({
    lines: {
      type: 'array',
      description: 'One entry per live line the brief lists with a probe: whether a command alone can run it.',
      items: { type: 'object', properties: { ticket: text('The ticket, as the brief names it.'), line: text('The line, as the brief names it.'), autonomous: { type: 'boolean', description: 'Whether the line needs nobody to look or act.' }, why: text('Why, from the line and the probe recorded beside it.') }, required: ['ticket', 'line', 'autonomous', 'why'] },
    },
    coverage: {
      type: 'array',
      description: 'One entry per line of the epic\'s done-when, as the brief gives it: the live lines that prove it, which may be none.',
      items: { type: 'object', properties: { done: text('The done-when line, verbatim.'), covered: { type: 'array', items: { type: 'object', properties: { ticket: text('The ticket.'), line: text('Its live line.') }, required: ['ticket', 'line'] } } }, required: ['done', 'covered'] },
    },
    summary: text('What was checked.'),
  }, ['lines', 'coverage', 'summary']),
  navigate: answer({
    verdict: { type: 'string', enum: ['continue', 'amend', 'insert', 'redirect'], description: 'Whether the epic goes on as planned, or its plan changes.' },
    evidence: list('Each a path:line, a ticket id or a signal the verdict rests on; none means continue.'),
    summary: text('What was seen across the epic.'),
    replan,
  }, ['verdict', 'evidence', 'summary']),
} as const satisfies Record<DriveKind, Schema>;

/** A drive agent's answer of a kind, without the label and launch it echoes. */
export type DriveBody<K extends DriveKind> = Omit<Infer<(typeof DRIVE_SCHEMAS)[K]>, 'label' | 'launch'>;
