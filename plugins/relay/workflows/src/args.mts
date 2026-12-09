// What a start of the flow is handed: the run's terms, fixed by its first
// launch, whether this start stops for a person, and the answers the run
// holds, in the order the record holds them. The record prints it with
// `run-record.mts args`, and its own reading of the run builds the same
// shape. An argument missing or of the wrong kind would leave the flow
// nothing to run on, so the workflow refuses it before any agent starts.
import type { Checkpoint } from '../../scripts/run/model.mts';
import { ROUNDS_CAP } from '../../scripts/run/model.mts';
import type { LiveLine } from '../../scripts/run/rules/live.mts';

export interface Repo { name: string; worktree: string; base: string }

/** What a person, or a drive's decider, answered where the flow waits. */
export type Person =
  | { person: 'approved'; checkpoint: Checkpoint }
  | { person: 'note'; checkpoint: Checkpoint; text: string }
  | { person: 'dismissed'; id: string; why: string }
  | { person: 'decided'; id: string; decision: string };

/** A gate round's result as the record reads it from the gate's own file, by the round's number. */
export interface GateResult { round: number; green: boolean; moved: boolean; fixable: boolean; notNeeded: string[]; contents: Record<string, string> }

/** An agent's answer under its label, or a person's: the flow reads them in this order. */
export type Handed = { label: string; answer: Record<string, any> } | Person;

export interface Input {
  key: string;
  launch: string;
  kind: string;
  rounds: number;
  /** The checking nodes the run has: `live` only when its design has live checks. */
  nodes: string[];
  /** This start runs without stopping for a person. */
  straight: boolean;
  /** The run is a drive's ticket: it waits for the decider, never for a person. */
  drive: boolean;
  folder: string;
  scripts: string;
  repos: Repo[];
  paths: { brief: string; plan: string; gate: string; ws: string };
  /** The design's live checks, which the live node runs. */
  live: LiveLine[];
  handed: Handed[];
  /** Every gate round the record holds, whoever ran it, in the order they ran: the gate's word on a content is the latest on it. */
  gate: GateResult[];
}

const object = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
const texts = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === 'string');
const flag = (value: unknown) => typeof value === 'boolean';
const PEOPLE = ['approved', 'note', 'dismissed', 'decided'];
const result = (v: unknown) => object(v) && Number.isInteger(v.round) && flag(v.green) && flag(v.moved) && flag(v.fixable) && texts(v.notNeeded) && object(v.contents);
const handed = (value: unknown) => Array.isArray(value)
  && value.every((h) => object(h) && ((text(h.label) && object(h.answer)) || PEOPLE.includes(h.person)));

const CHECKS: Record<keyof Input, (value: any) => boolean> = {
  key: text,
  launch: text,
  kind: text,
  rounds: (v) => Number.isInteger(v) && v >= 0 && v <= ROUNDS_CAP,
  nodes: texts,
  straight: flag,
  drive: flag,
  folder: text,
  scripts: text,
  repos: (v) => Array.isArray(v) && v.length > 0 && v.every((r) => object(r) && text(r.name) && text(r.worktree) && text(r.base)),
  paths: (v) => object(v) && ['brief', 'plan', 'gate', 'ws'].every((k) => text(v[k])),
  live: (v) => Array.isArray(v) && v.every((l) => object(l) && text(l.id) && text(l.title) && Array.isArray(l.run)),
  handed,
  gate: (v) => Array.isArray(v) && v.every(result),
};

/** The arguments as the record prints them; one missing or malformed is refused with what is wrong. */
export function validate(raw: unknown): Input {
  if (!object(raw)) throw new Error('relay:build-nodes is started with the arguments `run-record.mts args <key>` prints, and it was given none');
  const missing = Object.keys(CHECKS).filter((key) => !(key in raw));
  const wrong = Object.entries(CHECKS).filter(([key, check]) => key in raw && !check(raw[key])).map(([key]) => key);
  const problems = [...(missing.length ? [`missing ${missing.join(', ')}`] : []), ...(wrong.length ? [`not as the record prints ${wrong.join(', ')}`] : [])];
  if (problems.length) {
    throw new Error(`relay:build-nodes refused its arguments (${problems.join('; ')}): start it with what \`run-record.mts args ${text(raw.key) ? raw.key : '<key>'}\` prints`);
  }
  return raw as Input;
}
