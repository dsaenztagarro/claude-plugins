// A launch's arguments, held to the shape `run-record.mts args` prints before
// any agent starts. An argument missing, unknown or of the wrong kind means
// the launch was not started with what the record printed, and the record
// would refuse its answers at ingest after every agent had run.
import { CHECK_NODES, LEGS, ROUNDS_CAP, type Leg } from '../../scripts/run/model.mts';
import type { PlanStep } from '../../scripts/run/answers.mts';

export interface Repo { name: string; worktree: string; base: string }
export interface Handed { id: string; node: string; agent: string; repo: string; severity: string; where: string; what: string }

export interface Args {
  key: string;
  launch: string;
  leg: Leg;
  nodes: string[];
  kind: string;
  rounds: number;
  folder: string;
  scripts: string;
  repos: Repo[];
  paths: { brief: string; plan: string; gate: string; ws: string };
  plan: { summary: string; steps: PlanStep[]; why?: string } | null;
  findings: Handed[];
  /** What the build leg still owes, as the record computed it. */
  owed: { steps: number[]; gate: boolean; checks: string[]; verify: Handed[] };
  gate: { round: number; green: boolean; fixable: boolean; stalled: boolean } | null;
  counters: { gateRound: number; rounds: Record<string, number>; progressed: Record<string, boolean> };
  notes: { plan: string[]; fix: string[] };
  /** Why the last plan was refused at ingest, for the planner of a plan leg launched after it. */
  refusal: string[];
}

const object = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
const count = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
const handed = (value: unknown) => Array.isArray(value)
  && value.every((f) => object(f) && ['id', 'node', 'agent', 'repo', 'severity', 'where', 'what'].every((k) => typeof f[k] === 'string'));
const texts = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === 'string');

const CHECKS: Record<keyof Args, (value: any, all: Record<string, any>) => boolean> = {
  key: text,
  launch: text,
  leg: (v) => (LEGS as readonly unknown[]).includes(v),
  nodes: texts,
  kind: text,
  rounds: (v) => count(v) && v <= ROUNDS_CAP,
  folder: text,
  scripts: text,
  repos: (v) => Array.isArray(v) && v.length > 0 && v.every((r) => object(r) && text(r.name) && text(r.worktree) && text(r.base)),
  paths: (v) => object(v) && ['brief', 'plan', 'gate', 'ws'].every((k) => text(v[k])),
  plan: (v, all) => (v === null ? all.leg === 'plan' : object(v) && Array.isArray(v.steps)),
  findings: (v) => handed(v),
  owed: (v) => object(v) && Array.isArray(v.steps) && v.steps.every(count) && typeof v.gate === 'boolean' && texts(v.checks) && handed(v.verify),
  gate: (v) => v === null || (object(v) && count(v.round) && typeof v.green === 'boolean' && typeof v.fixable === 'boolean' && typeof v.stalled === 'boolean'),
  counters: (v) => object(v) && count(v.gateRound) && object(v.rounds) && ['verify', ...CHECK_NODES].every((n) => count(v.rounds[n]))
    && object(v.progressed) && CHECK_NODES.every((n) => typeof v.progressed[n] === 'boolean'),
  notes: (v) => object(v) && texts(v.plan) && texts(v.fix),
  refusal: texts,
};

/** The arguments as the record printed them; anything else is refused with what is wrong. */
export function validate(raw: unknown): Args {
  if (!object(raw)) throw new Error('relay:build-nodes is started with the arguments `run-record.mts args <key>` prints, and it was given none');
  const missing = Object.keys(CHECKS).filter((key) => !(key in raw));
  const unknown = Object.keys(raw).filter((key) => !(key in CHECKS));
  const wrong = Object.entries(CHECKS).filter(([key, check]) => key in raw && !check(raw[key], raw)).map(([key]) => key);
  const problems = [
    ...(missing.length ? [`missing ${missing.join(', ')}`] : []),
    ...(unknown.length ? [`unknown ${unknown.join(', ')}`] : []),
    ...(wrong.length ? [`not as the record prints ${wrong.join(', ')}`] : []),
  ];
  if (problems.length) {
    throw new Error(`relay:build-nodes refused its arguments (${problems.join('; ')}): start it with exactly what \`run-record.mts args ${text(raw.key) ? raw.key : '<key>'}\` prints`);
  }
  return raw as Args;
}
