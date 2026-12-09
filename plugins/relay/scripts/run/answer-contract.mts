// The answer contract: the shape of each agent's answer, per label kind, as
// JSON Schema. The workflow hands an agent its kind's schema, so the answer
// comes back in that shape, and the record hands the flow only an answer held
// to the same schema. One table serves both ends: an answer shape kept in the
// workflow and again in the record would drift, and an answer the agent was
// allowed to give would be refused, or one it was not, taken.
import { SEVERITIES } from './model.mts';
import { type LabelKind } from './labels.mts';

/** The part of JSON Schema the contract uses, and all that `conforms` checks. */
export type Schema =
  | { type: 'object'; description?: string; properties?: Record<string, Schema>; required?: readonly string[]; additionalProperties?: Schema }
  | { type: 'array'; description?: string; items: Schema; minItems?: number }
  | { type: 'string'; description?: string; enum?: readonly string[] }
  | { type: 'boolean' | 'integer'; description?: string };

export const text = (description: string): Schema => ({ type: 'string', description });
const summary = text('What was done, in a sentence or two.');

/** Every answer carries the label it answers and the launch it belongs to; the record takes no other. */
export const answer = (properties: Record<string, Schema> = {}, required: readonly string[] = []): Schema => ({
  type: 'object',
  properties: { label: text('The label this answer was asked for, verbatim.'), launch: text('The launch id this answer was asked for, verbatim.'), ...properties },
  required: ['label', 'launch', ...required],
});

const reported = (properties: Record<string, Schema>, required: readonly string[]): Schema => ({
  type: 'object',
  properties: { where: text('The file and line, as path:line.'), what: text('What is wrong, and what a user meets because of it.'), ...properties },
  required: ['where', 'what', ...required],
});

const plan = answer({
  summary: text('The plan in a sentence or two, for the developer at the plan checkpoint.'),
  why: text('What changed since the last plan, when this replans.'),
  steps: {
    type: 'array',
    minItems: 1,
    description: 'The steps in the order they land: per repository and module, the tests first.',
    items: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['test-author', 'implementer'], description: 'The agent that takes the step.' },
        repo: text('The repository the step changes.'),
        module: text('The module within it.'),
        step: text('What the step does.'),
      },
      required: ['agent', 'repo', 'step'],
    },
  },
}, ['summary', 'steps']);

export const SCHEMAS: Record<LabelKind, Schema> = {
  plan,
  implement: answer({ summary }),
  gate: answer({
    summary,
    round: { type: 'integer', description: 'The round the gate printed: the record reads its result from the gate\'s own file.' },
    green: { type: 'boolean', description: 'Whether the round the gate printed is green.' },
    moved: { type: 'boolean', description: 'Whether the round the gate printed moved any worktree\'s content.' },
    fixable: { type: 'boolean', description: 'Whether a step of the round is red on the change and green on its base: one a fixer can mend.' },
    notNeeded: { type: 'array', items: { type: 'string' }, description: 'The checking agents the round printed as not needed for the change.' },
  }, ['round', 'green', 'moved', 'fixable', 'notNeeded']),
  fix: answer({ summary }),
  check: answer({
    findings: {
      type: 'array',
      description: 'What the change breaks; a high or medium finding blocks, a low one is a note.',
      items: reported({ severity: { type: 'string', enum: SEVERITIES } }, ['severity']),
    },
    notes: { type: 'array', description: 'What a reader of the pull request should know, blocking nothing.', items: reported({}, []) },
    notRun: text('Why the check did not apply to this change, when it did not.'),
  }),
  verdict: answer({
    verdicts: {
      type: 'object',
      description: 'Per finding, by its id or its place: empty when it holds.',
      additionalProperties: {
        type: 'object',
        properties: {
          refutedBy: text('The path:line of the code that makes the finding false.'),
          needsDesign: text('The question only the developer can answer.'),
        },
      },
    },
  }, ['verdicts']),
  recheck: answer({
    answers: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: text('The finding\'s id.'), status: { type: 'string', enum: ['fixed', 'open'] } },
        required: ['id', 'status'],
      },
    },
  }, ['answers']),
};

export interface PlanStep { agent: string; repo: string; module?: string; step: string }

/**
 * Where a plan breaks the run's rules, beyond its shape: every step changes one of the run's repositories, and
 * within a repository's module the tests land before the code they test. Empty when it keeps them.
 */
export function planProblems(steps: readonly PlanStep[], repos: readonly string[]): string[] {
  const problems: string[] = [];
  const coded = new Set<string>();
  steps.forEach((s, i) => {
    if (!repos.includes(s.repo)) problems.push(`step ${i} changes ${s.repo}, which is not one of the run's repositories (${repos.join(', ')})`);
    const where = `${s.repo}/${s.module ?? ''}`;
    if (s.agent === 'implementer') coded.add(where);
    else if (coded.has(where)) problems.push(`step ${i} writes tests for ${where} after code for it already landed: the tests come first`);
  });
  return problems;
}

const NAMES = { object: 'an object', array: 'a list', string: 'a text', boolean: 'true or false', integer: 'a whole number' } as const;

const kindOf = (value: unknown): string =>
  Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value;

const either = (values: readonly string[]) => values.join(', ').replace(/, (?=[^,]*$)/, ' or ');

/** Where a value breaks the schema, in words, or null when it conforms. */
export function conforms(schema: Schema, value: unknown, at = 'the answer'): string | null {
  if (kindOf(value) !== schema.type) return `${at} is not ${NAMES[schema.type]}`;
  const child = (key: string | number) => (typeof key === 'number' ? `${at}[${key}]` : at === 'the answer' ? key : `${at}.${key}`);
  switch (schema.type) {
    case 'string':
      return schema.enum && !schema.enum.includes(value as string) ? `${at} is ${either(schema.enum)}, not ${value}` : null;
    case 'array': {
      const list = value as unknown[];
      if (list.length < (schema.minItems ?? 0)) return `${at} is empty`;
      for (const [index, item] of list.entries()) {
        const wrong = conforms(schema.items, item, child(index));
        if (wrong) return wrong;
      }
      return null;
    }
    case 'object': {
      const object = value as Record<string, unknown>;
      const missing = (schema.required ?? []).find((key) => object[key] === undefined);
      if (missing) return `${child(missing)} is missing`;
      for (const [key, item] of Object.entries(object)) {
        const rule = schema.properties?.[key] ?? schema.additionalProperties;
        const wrong = rule && item !== undefined ? conforms(rule, item, child(key)) : null;
        if (wrong) return wrong;
      }
      return null;
    }
    default:
      return null;
  }
}
