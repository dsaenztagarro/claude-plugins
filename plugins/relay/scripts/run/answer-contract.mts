// The answer contract: the shape of each agent's answer, per label kind, as
// JSON Schema. The workflow hands an agent its kind's schema, so the answer
// comes back in that shape, and the record hands the flow only an answer held
// to the same schema. One table serves both ends: an answer shape kept in the
// workflow and again in the record would drift, and an answer the agent was
// allowed to give would be refused, or one it was not, taken.
//
// Each schema is declared once, as a literal, and the type its readers use is
// derived from it by `Infer`, at the type level alone: a field, an enum value
// or whether a field is required changes in the schema, and a reader that no
// longer fits fails the type check. What a schema can state, it states, so the
// structured output refuses a wrong answer to the agent that gave it. A schema
// built at run time narrows one declared here, so its answer keeps the type
// derived from the declared one. No schema holds a union: the API refuses one
// at the top level of a tool's input.
import { MAX_NOTES, SEVERITIES } from './model.mts';
import { type LabelKind } from './labels.mts';
import type { Event } from './record.mts';
import { OUTCOMES } from './rules/miss.mts';

/** The part of JSON Schema the contract uses, and all that `conforms` checks. */
export type Schema =
  | ObjectSchema
  | { readonly type: 'array'; readonly description?: string; readonly items: Schema; readonly minItems?: number; readonly maxItems?: number }
  | { readonly type: 'string'; readonly description?: string; readonly enum?: readonly string[]; readonly maxLength?: number }
  | { readonly type: 'boolean' | 'integer'; readonly description?: string };

export interface ObjectSchema {
  readonly type: 'object';
  readonly description?: string;
  readonly properties?: { readonly [name: string]: Schema };
  readonly required?: readonly string[];
}

/** The value a schema admits, derived from its literal type. */
export type Infer<S> =
  S extends { type: 'object'; properties: infer P } ? Fields<P, S extends { required: readonly (infer R)[] } ? R : never>
    : S extends { type: 'array'; items: infer I } ? Infer<I>[]
      : S extends { type: 'string'; enum: readonly (infer E)[] } ? E
        : S extends { type: 'string' } ? string
          : S extends { type: 'integer' } ? number
            : S extends { type: 'boolean' } ? boolean
              : never;

type Fields<P, R> = Flat<{ -readonly [K in keyof P as K extends R ? K : never]: Infer<P[K]> } & { -readonly [K in keyof P as K extends R ? never : K]?: Infer<P[K]> }>;
type Flat<T> = { [K in keyof T]: T[K] };

/** The longest sentence a person reads in an answer: a summary, a finding, a question, a reason. */
export const SENTENCE = 400;

export const text = (description: string) => ({ type: 'string', description }) as const;
const sentence = (description: string) => ({ type: 'string', description, maxLength: SENTENCE }) as const;
const summary = sentence('What was done, in a sentence or two.');

/** Every answer carries the label it answers and the launch it belongs to; the record takes no other. */
export const answer = <const P extends { readonly [name: string]: Schema }, const R extends readonly (keyof P & string)[]>(properties: P, required: R) => ({
  type: 'object',
  properties: { label: text('The label this answer was asked for, verbatim.'), launch: text('The launch id this answer was asked for, verbatim.'), ...properties },
  required: ['label', 'launch', ...required],
}) as const;

const reported = <const P extends { readonly [name: string]: Schema }, const R extends readonly (keyof P & string)[]>(properties: P, required: R) => ({
  type: 'object',
  properties: { where: text('The file and line, as path:line.'), what: sentence('What is wrong, and what a user meets because of it.'), ...properties },
  required: ['where', 'what', ...required],
}) as const;

const plan = answer({
  summary: sentence('The plan in a sentence or two, for the developer at the plan checkpoint.'),
  text: text('The plan the test-author and then the implementer read, as Markdown: what each writes, in which repositories and modules.'),
  why: sentence('What changed since the last plan, when this replans.'),
}, ['summary', 'text']);

/** A recheck answers each finding it was handed, by an id of `id`'s. */
const recheck = <const I extends Schema>(id: I) => answer({
  answers: {
    type: 'array',
    items: { type: 'object', properties: { id, status: { type: 'string', enum: ['fixed', 'open'] } }, required: ['id', 'status'] },
  },
}, ['answers']);

export const SCHEMAS = {
  plan,
  test: answer({ summary }, []),
  implement: answer({ summary }, []),
  gate: answer({
    summary,
    round: { type: 'integer', description: 'The round the gate printed: the record reads its result from the gate\'s own file.' },
    green: { type: 'boolean', description: 'Whether the round the gate printed is green.' },
    moved: { type: 'boolean', description: 'Whether the round the gate printed moved any worktree\'s content.' },
    fixable: { type: 'boolean', description: 'Whether a step of the round is red on the change and green on its base: one a fixer can mend.' },
    notNeeded: { type: 'array', items: { type: 'string' }, description: 'The checking agents the round printed as not needed for the change.' },
  }, ['round', 'green', 'moved', 'fixable', 'notNeeded']),
  fix: answer({ summary }, []),
  check: answer({
    outcome: { type: 'string', enum: OUTCOMES, description: 'ran: the check ran, and findings and notes are what it found; not-needed: the change gives it nothing to check; not-run: it could not run.' },
    why: sentence('Why the check was not needed, or did not run; given with either.'),
    findings: {
      type: 'array',
      description: 'What the change breaks; a high or medium finding blocks, a low one is a note.',
      items: reported({
        severity: { type: 'string', enum: SEVERITIES },
        question: sentence('Only when no fix can answer the finding without changing a decision of the design: the question that decision settles.'),
      }, ['severity']),
    },
    notes: { type: 'array', maxItems: MAX_NOTES, description: 'What a reader of the pull request should know, blocking nothing.', items: reported({}, []) },
  }, ['outcome']),
  recheck: recheck(text('The finding\'s id.')),
} as const satisfies Record<LabelKind, Schema>;

/** The schema a recheck is asked in: its ids are the findings it was handed, and no other. */
export const recheckFor = (ids: readonly string[]) => recheck({ type: 'string', enum: ids, description: 'The id of a finding you were handed.' });

/** An answer of a kind, as its agent gives it. */
export type Answer<K extends LabelKind> = Infer<(typeof SCHEMAS)[K]>;
/** An answer of a kind without the label and launch it echoes. */
export type Body<K extends LabelKind> = Unstamped<Answer<K>>;

const NAMES = { object: 'an object', array: 'a list', string: 'a text', boolean: 'true or false', integer: 'a whole number' } as const;

const kindOf = (value: unknown): string =>
  Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value;

const either = (values: readonly string[]) => values.join(', ').replace(/, (?=[^,]*$)/, ' or ');

/** Where a value breaks the schema, in words, or null when it conforms. */
export function conforms(schema: Schema, value: unknown, at = 'the answer'): string | null {
  if (kindOf(value) !== schema.type) return `${at} is not ${NAMES[schema.type]}`;
  const child = (key: string | number) => (typeof key === 'number' ? `${at}[${key}]` : at === 'the answer' ? key : `${at}.${key}`);
  switch (schema.type) {
    case 'string': {
      const string = String(value);
      if (schema.enum && !schema.enum.includes(string)) return `${at} is ${either(schema.enum)}, not ${string}`;
      return schema.maxLength !== undefined && string.length > schema.maxLength ? `${at} is longer than ${schema.maxLength} characters` : null;
    }
    case 'array': {
      const list = Array.isArray(value) ? value : [];
      if (list.length < (schema.minItems ?? 0)) return `${at} is empty`;
      if (schema.maxItems !== undefined && list.length > schema.maxItems) return `${at} holds more than ${schema.maxItems}`;
      for (const [index, item] of list.entries()) {
        const wrong = conforms(schema.items, item, child(index));
        if (wrong) return wrong;
      }
      return null;
    }
    case 'object': {
      const object = new Map(Object.entries(value ?? {}));
      const missing = (schema.required ?? []).find((key) => object.get(key) === undefined);
      if (missing) return `${child(missing)} is missing`;
      for (const [key, item] of object) {
        const rule = schema.properties?.[key];
        const wrong = rule && item !== undefined ? conforms(rule, item, child(key)) : null;
        if (wrong) return wrong;
      }
      return null;
    }
    default:
      return null;
  }
}

/** An answer without the label and launch it echoes, each kind's apart when `T` is a union of kinds. */
export type Unstamped<T> = T extends unknown ? Omit<T, 'label' | 'launch'> : never;

/** The label and launch an answer event's output names, read before its label says which schema holds it. */
export function stamped(event: Event): { label: string; launch: string } | null {
  const given: unknown = event.output;
  const output = new Map(Object.entries(given ?? {}));
  const label = output.get('label');
  const launch = output.get('launch');
  return typeof launch === 'string' ? { label: typeof label === 'string' ? label : '', launch } : null;
}

/** An answer event's output held to `schema`, without the label and launch it echoes. */
export function answerIn<S extends ObjectSchema>(event: Event, schema: S): { value: Unstamped<Infer<S>> } | { wrong: string } {
  const given: unknown = event.output;
  const wrong = conforms(schema, given);
  if (wrong !== null) return { wrong };
  const echoed = new Set(['label', 'launch']);
  return { value: Object.fromEntries(Object.entries(given ?? {}).filter(([key]) => !echoed.has(key))) as Unstamped<Infer<S>> };
}
