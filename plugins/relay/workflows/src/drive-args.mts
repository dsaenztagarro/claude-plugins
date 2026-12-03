// A drive-nodes launch's arguments, held to the shape `drive.mts args` prints
// before any agent starts. An argument missing, unknown or of the wrong kind
// means the launch was not started with what the record printed, and ingest
// would refuse its answers after every agent had run.
import { DRIVE_KINDS, type DriveKind } from '../../scripts/run/drive-contract.mts';

export interface Briefed { id: string; brief: string }
export interface Raw { id: string; ticket: string; source: string; what: string; paths: string[] }
export interface Point { id: string; question: string; tickets: string[]; paths: string[]; theme: string }
export interface EpicArgs { id: string; title: string; heads: Record<string, string>; repos: { name: string; clone: string; branch: string }[]; tickets: Briefed[] }

export interface DriveArgs {
  launch: string;
  leg: DriveKind;
  roadmap: string;
  folder: string;
  scripts: string;
  tickets: Briefed[];
  raw: Raw[];
  known: string[];
  points: Point[];
  epic: EpicArgs | null;
}

const object = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length > 0;
const texts = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === 'string');
const each = (value: unknown, ok: (item: Record<string, any>) => boolean) => Array.isArray(value) && value.every((item) => object(item) && ok(item));

const CHECKS: Record<keyof DriveArgs, (value: any, all: Record<string, any>) => boolean> = {
  launch: text,
  leg: (v) => (DRIVE_KINDS as readonly unknown[]).includes(v),
  roadmap: text,
  folder: text,
  scripts: text,
  tickets: (v, all) => each(v, (t) => text(t.id) && text(t.brief)) && (all.leg !== 'design' || v.length > 0),
  raw: (v, all) => each(v, (r) => text(r.id) && text(r.ticket) && text(r.source) && text(r.what) && texts(r.paths)) && (all.leg !== 'clarify' || v.length > 0),
  known: texts,
  points: (v, all) => each(v, (p) => text(p.id) && text(p.question) && texts(p.tickets) && texts(p.paths) && text(p.theme)) && (all.leg !== 'decide' || v.length > 0),
  epic: (v, all) => (v === null ? all.leg !== 'review' : object(v) && text(v.id) && object(v.heads) && each(v.repos, (r) => text(r.name) && text(r.clone) && text(r.branch)) && each(v.tickets, (t) => text(t.id) && typeof t.brief === 'string')),
};

/** The arguments as the record printed them; anything else is refused with what is wrong. */
export function validate(raw: unknown): DriveArgs {
  if (!object(raw)) throw new Error('relay:drive-nodes is started with the arguments `drive.mts args <roadmap> <leg>` prints, and it was given none');
  const missing = Object.keys(CHECKS).filter((key) => !(key in raw));
  const unknown = Object.keys(raw).filter((key) => !(key in CHECKS));
  const wrong = Object.entries(CHECKS).filter(([key, check]) => key in raw && !check(raw[key], raw)).map(([key]) => key);
  const problems = [
    ...(missing.length ? [`missing ${missing.join(', ')}`] : []),
    ...(unknown.length ? [`unknown ${unknown.join(', ')}`] : []),
    ...(wrong.length ? [`not as the record prints ${wrong.join(', ')}`] : []),
  ];
  if (problems.length) throw new Error(`relay:drive-nodes refused its arguments (${problems.join('; ')}): start it with exactly what \`drive.mts args\` prints`);
  return raw as DriveArgs;
}
