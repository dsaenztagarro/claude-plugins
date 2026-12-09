// The record of one run: `record.jsonl` in `.relay/runs/<ticket>/` below the
// folder the session started in, beside the run's worktrees. Lines are only
// ever appended. A `start` opens a pass, and everything after it belongs to
// that pass; a start on a pass that finished nothing carries it on instead.
//
// This module alone spells the names of a run folder's files.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Origin } from './git.mts';
import { DEFAULT_FIX_ROUNDS, DRIVES, RUNS, shellWord, type Kind } from './model.mts';

export const RECORD_FORMAT = 4;

/** The relay version that finishes a pass written in each earlier format. */
const FINISHED_BY: Record<number, string> = { 1: '0.1.0', 2: '0.2.0', 3: '0.3.0' };

export type Event = { at: string; event: string } & Record<string, any>;

export interface Repo { name: string; worktree: string; base: string }

/** What publish needs to hand a repository's work on unchanged, recorded once, when its worktree was cut. */
export interface Cut { origin: Origin; hooks: string }

export interface Layout {
  record: string;
  /** The ticket as it stood when the run read it, its design included. */
  brief: string;
  plan: string;
  handoff: string;
  /** One worktree per repository. */
  ws: string;
  /** The gate's own files: a result per round, and each step's output. */
  gate: string;
}

export const layout = (folder: string): Layout => ({
  record: path.join(folder, 'record.jsonl'),
  brief: path.join(folder, 'brief.md'),
  plan: path.join(folder, 'plan.md'),
  handoff: path.join(folder, 'handoff.md'),
  ws: path.join(folder, 'ws'),
  gate: path.join(folder, 'gate'),
});

/** The description publish renders for a repository's pull request. */
export const descriptionFile = (folder: string, repo: string) => path.join(folder, `pull.${repo}.md`);
export const roundFile = (folder: string, round: number) => path.join(layout(folder).gate, `round.${round}.json`);
export const liveFile = (folder: string, n: number) => path.join(layout(folder).gate, `live.${n}.json`);
export const stepLog = (folder: string, round: number, name: string) => path.join(layout(folder).gate, `round.${round}.${name}.log`);
export const baseWorktree = (folder: string, round: number, repo: string) => path.join(layout(folder).gate, `base.${round}.${repo}`);

/** A record this plugin's version cannot read; its pass is refused, never guessed at. */
export class FormatRefused extends Error {}

/** A repository name is one plain folder name: it is joined under the run's folders, so it may not climb out of them. */
export function checkRepoName(name: string): void {
  if (!/^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(name) || name === '.' || name === '..') {
    throw new FormatRefused(`a repository name is letters, digits, \`.\`, \`_\` and \`-\`, not a path: ${JSON.stringify(name)}`);
  }
}

export interface Start {
  kind: Kind;
  rounds?: number;
  /** Per repository, the checkout its worktree is cut from. */
  sources?: Record<string, string>;
  /** The drive this run is a ticket of; a person's run has none. */
  drive?: string;
  /** Per repository, the branch its pull request opens against; one with none opens against the repository's default branch. */
  baseBranches?: Record<string, string>;
}

export class RunRecord {
  readonly folder: string;
  readonly events: Event[];

  constructor(folder: string) {
    this.folder = folder;
    // A line cut short by a crash is skipped: one bad line must not fail every hook that reads the record.
    this.events = fs.readFileSync(layout(folder).record, 'utf-8').split('\n').filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line) as Event];
      } catch {
        return [];
      }
    });
    const format = this.events.findLast((e) => e.event === 'start')?.format;
    if (format !== RECORD_FORMAT) {
      const by = FINISHED_BY[format];
      throw new FormatRefused(`${this.key}'s record is in format ${format ?? 'unknown'}, and this plugin reads ${RECORD_FORMAT}: `
        + `${by ? `finish the run with relay ${by}` : 'finish the run with the plugin version that started it'}, or abandon it and start again`);
    }
  }

  /** The ticket's id as the run was started with it; the folder's name is only where it lives. */
  get key(): string {
    return this.events.findLast((e) => e.event === 'start')?.key ?? path.basename(this.folder);
  }

  get paths(): Layout {
    return layout(this.folder);
  }

  append(event: string, fields: Record<string, unknown> = {}): Event {
    const entry: Event = { at: new Date().toISOString(), event, ...fields };
    fs.appendFileSync(this.paths.record, `${JSON.stringify(entry)}\n`);
    this.events.push(entry);
    return entry;
  }

  /** The events of the latest pass, its `start` first. */
  pass(): Event[] {
    return this.events.slice(this.events.findLastIndex((e) => e.event === 'start'));
  }

  of(event: string): Event[] {
    return this.pass().filter((e) => e.event === event);
  }

  last(event: string, where: (e: Event) => boolean = () => true): Event | undefined {
    return this.pass().findLast((e) => e.event === event && where(e));
  }

  /** How many passes the record holds. */
  passes(): number {
    return this.events.filter((e) => e.event === 'start').length;
  }

  /**
   * The branch this pass's worktrees are cut on: one per pass, so an earlier pass's branch, kept locally or left on
   * the remote after its pull request merged or closed, never collides with a later one's.
   */
  get branch(): string {
    return `relay/${this.slug}${this.passes() > 1 ? `-${this.passes()}` : ''}`;
  }

  /** The key as one word of a ref's name. */
  get slug(): string {
    return this.key.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
  }

  /**
   * What the whole record holds of a repository's worktree folder, every pass alike: the latest base any pass recorded
   * for it, or null when none did, every commit publish wrote in it, and every work kept from it.
   */
  history(name: string): { base: string | null; wrote: { commit: string; content: string }[]; kept: { ref: string; commit: string; content: string }[] } {
    const base = this.events.findLast((e) => e.event === 'cloned' && typeof e.bases?.[name] === 'string')?.bases[name] ?? null;
    const wrote = this.events.filter((e) => e.event === 'committed' && e.repo === name).map((e) => ({ commit: e.commit as string, content: e.content as string }));
    const kept = this.events.filter((e) => e.event === 'kept' && e.repo === name).map((e) => ({ ref: e.ref as string, commit: e.commit as string, content: e.content as string }));
    return { base, wrote, kept };
  }

  get terms(): { kind: Kind; rounds: number } {
    const start = this.pass().findLast((e) => e.event === 'start' || e.event === 'carried')!;
    return { kind: start.kind, rounds: start.rounds };
  }

  /** Per repository, the checkout its worktree is cut from, as the pass's start recorded it. */
  get sources(): Record<string, string> {
    return this.pass().findLast((e) => e.event === 'start' || e.event === 'carried')?.sources ?? {};
  }

  /** The drive the pass belongs to, as its start recorded it, or null for a person's run. */
  get drive(): string | null {
    return this.pass().findLast((e) => e.event === 'start' || e.event === 'carried')?.drive ?? null;
  }

  /** Per repository, the branch its pull request opens against, as the pass's start recorded it. */
  get baseBranches(): Record<string, string> {
    return this.pass().findLast((e) => e.event === 'start' || e.event === 'carried')?.baseBranches ?? {};
  }

  /** The run's repositories, each with its worktree and the commit the change is measured from, as recorded when it was cut. */
  repos(): Repo[] {
    const bases: Record<string, string> = this.last('cloned')?.bases ?? {};
    return Object.entries(bases).map(([name, base]) => ({ name, base, worktree: path.join(this.paths.ws, name) }));
  }

  /** Per repository, the origin and the hooks its worktree had when it was cut. */
  cuts(): Record<string, Cut> {
    return this.last('cloned')?.cuts ?? {};
  }

  /**
   * How many gate rounds the whole record holds, every pass included. Rounds are numbered over the record so that a
   * later pass never overwrites the result file of an earlier one.
   */
  roundsEver(): number {
    return this.events.filter((e) => e.event === 'gate-ran').length;
  }

  /** How many live runs the whole record holds, every pass included, so a run's file is never overwritten. */
  liveRunsEver(): number {
    return this.events.filter((e) => e.event === 'live-ran').length;
  }

  ended(): 'closed' | 'abandoned' | null {
    const last = this.pass().findLast((e) => e.event === 'closed' || e.event === 'abandoned');
    return last ? last.event as 'closed' | 'abandoned' : null;
  }
}

/** The nearest folder at or above cwd that holds runs, or null. */
export function root(cwd: string): string | null {
  for (let folder = path.resolve(cwd); ; folder = path.dirname(folder)) {
    if (fs.statSync(path.join(folder, RUNS), { throwIfNoEntry: false })?.isDirectory()) return folder;
    if (folder === path.dirname(folder)) return null;
  }
}

function toplevel(cwd: string): string {
  try {
    return execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return path.resolve(cwd);
  }
}

/** The record, or null when another format wrote its latest pass: a new start then opens a pass this version reads. */
function readable(folder: string): RunRecord | null {
  try {
    return new RunRecord(folder);
  } catch (error) {
    if (error instanceof FormatRefused) return null;
    throw error;
  }
}

/** Every run below the nearest folder that holds runs, in a format this version reads. */
export function runs(cwd: string): RunRecord[] {
  const base = root(cwd);
  if (base === null) return [];
  const folder = path.join(base, RUNS);
  return fs.readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(layout(path.join(folder, entry.name)).record))
    .flatMap((entry) => readable(path.join(folder, entry.name)) ?? []);
}

/** The runs below the nearest folder that holds runs that are neither closed nor abandoned: the only ones a guard acts on. */
export const openRuns = (cwd: string): RunRecord[] => runs(cwd).filter((record) => record.ended() === null);

/** Whether a path is one of a run's files that only the plugin's scripts write: the record, and the gate's results. */
export function scriptOwned(file: string): boolean {
  const parts = path.resolve(file).split(path.sep).map((part) => part.toLowerCase());
  const within = (kind: string) => parts.findLastIndex((part, i) => part === '.relay' && parts[i + 1] === kind);
  const at = within('runs');
  if (at >= 0 && parts.length >= at + 4) {
    const inRun = parts.slice(at + 3);
    const own = layout('');
    if ((inRun.length === 1 && inRun[0] === path.basename(own.record)) || inRun[0] === path.basename(own.gate)) return true;
  }
  const drive = within('drives');
  if (drive < 0 || parts.length < drive + 4) return false;
  const inDrive = parts.slice(drive + 3);
  const own = driveLayout('');
  return (inDrive.length === 1 && inDrive[0] === path.basename(own.record)) || inDrive[0] === path.basename(own.results);
}

/** A key names one folder, even when it is an `owner/repo#N` reference. */
const folderOf = (key: string) => key.replace(/[\\/]/g, '-');

// A drive's record: `record.jsonl` in `.relay/drives/<roadmap>/` below the same folder as the runs, facts only and
// appended only, in a format of its own. It also owns the drive's bare clones, the detached worktrees an epic's
// live checks run in, and the results of those runs.
export const DRIVE_FORMAT = 2;

export interface DriveLayout {
  record: string;
  /** One bare clone per repository: `<name>.git`. */
  repos: string;
  /** One detached worktree of the epic's head per repository, for its live checks. */
  epics: string;
  /** Files the drive's scripts write: epic live runs and epic pull request bodies. */
  results: string;
  /** The descriptions the drive prints for the session to write to the tracker: the session reads them, and the tracker is read back at `posted`. */
  bodies: string;
}

export const driveLayout = (folder: string): DriveLayout => ({
  record: path.join(folder, 'record.jsonl'),
  repos: path.join(folder, 'repos'),
  epics: path.join(folder, 'epics'),
  results: path.join(folder, 'results'),
  bodies: path.join(folder, 'bodies'),
});

export const cloneDir = (folder: string, repo: string) => path.join(driveLayout(folder).repos, `${repo}.git`);
export const epicWorktree = (folder: string, repo: string) => path.join(driveLayout(folder).epics, repo);
export const epicLiveFile = (folder: string, n: number) => path.join(driveLayout(folder).results, `epic-live.${n}.json`);
export const epicBodyFile = (folder: string, epic: string, repo: string) => path.join(driveLayout(folder).results, `epic-${folderOf(epic)}.${repo}.md`);

/** A ticket as the tracker showed it when a drive agent was handed it, and the description the drive means to write to it. */
export const briefFile = (folder: string, ticket: string) => path.join(driveLayout(folder).results, `brief-${folderOf(ticket)}.md`);
export const designBodyFile = (folder: string, ticket: string) => path.join(driveLayout(folder).bodies, `design-${folderOf(ticket)}.md`);
export const decisionsBodyFile = (folder: string) => path.join(driveLayout(folder).bodies, 'decisions.md');
/** The description a re-plan's write asks the session to put on a ticket. */
export const replanBodyFile = (folder: string, write: string) => path.join(driveLayout(folder).bodies, `replan-${folderOf(write)}.md`);

export interface DriveStart {
  mergeEpics: boolean;
  /** At most this many tickets started in a stretch, or no cap. */
  maxTickets: number | null;
  maxFailures: number;
  /** The standing ticket that holds the drive's decisions, when one is named. */
  decisions: string | null;
}

export class DriveRecord {
  readonly folder: string;
  readonly events: Event[];

  constructor(folder: string) {
    this.folder = folder;
    const all = fs.readFileSync(driveLayout(folder).record, 'utf-8').split('\n').filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line) as Event];
      } catch {
        return [];
      }
    });
    // A start opens the drive's record again over one an earlier format wrote: only what follows the latest start is read.
    this.events = all.slice(Math.max(0, all.findLastIndex((e) => e.event === 'start')));
    const start = this.events.find((e) => e.event === 'start');
    if (start?.format !== DRIVE_FORMAT) {
      const roadmap = start?.roadmap ?? path.basename(folder);
      throw new FormatRefused(`the drive ${roadmap}'s record is in format ${start?.format ?? 'unknown'}, and this plugin reads ${DRIVE_FORMAT}: `
        + `finish the drive with the plugin version that started it, or start it again with \`drive.mts start ${shellWord(roadmap)}\`, which opens a new record over it`);
    }
  }

  get roadmap(): string {
    return this.events.find((e) => e.event === 'start')?.roadmap ?? path.basename(this.folder);
  }

  get paths(): DriveLayout {
    return driveLayout(this.folder);
  }

  /** The folder the runs and drives sit below. */
  get base(): string {
    return path.dirname(path.dirname(path.dirname(this.folder)));
  }

  append(event: string, fields: Record<string, unknown> = {}): Event {
    const entry: Event = { at: new Date().toISOString(), event, ...fields };
    fs.appendFileSync(this.paths.record, `${JSON.stringify(entry)}\n`);
    this.events.push(entry);
    return entry;
  }

  /** Whether the drive was ended: it guards nothing afterwards. A drive stopped is still open. */
  ended(): boolean {
    return this.events.some((e) => e.event === 'ended');
  }

  /** A run of this drive's folder, by its ticket's key, or null when none was started. */
  run(key: string): RunRecord | null {
    const folder = path.join(this.base, RUNS, folderOf(key));
    return fs.existsSync(layout(folder).record) ? new RunRecord(folder) : null;
  }
}

/** The nearest folder at or above cwd that holds drives, or null. */
function driveRoot(cwd: string): string | null {
  for (let folder = path.resolve(cwd); ; folder = path.dirname(folder)) {
    if (fs.statSync(path.join(folder, DRIVES), { throwIfNoEntry: false })?.isDirectory()) return folder;
    if (folder === path.dirname(folder)) return null;
  }
}

/** Every drive below the nearest folder that holds drives, in a format this version reads. */
export function drives(cwd: string): DriveRecord[] {
  const base = driveRoot(cwd);
  if (base === null) return [];
  const folder = path.join(base, DRIVES);
  return fs.readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(driveLayout(path.join(folder, entry.name)).record))
    .flatMap((entry) => {
      try {
        return [new DriveRecord(path.join(folder, entry.name))];
      } catch (error) {
        if (error instanceof FormatRefused) return [];
        throw error;
      }
    });
}

/** The drives that were not ended, stopped or not: the only ones a guard acts on. */
export const openDrives = (cwd: string): DriveRecord[] => drives(cwd).filter((drive) => !drive.ended());

export function findDrive(cwd: string, roadmap: string): DriveRecord | null {
  const base = driveRoot(cwd);
  if (base === null) return null;
  const folder = path.join(base, DRIVES, folderOf(roadmap));
  return fs.existsSync(driveLayout(folder).record) ? new DriveRecord(folder) : null;
}

/** The drive's record, or null when another format wrote its latest start: a new start then opens a record this version reads. */
function readableDrive(folder: string): DriveRecord | null {
  try {
    return new DriveRecord(folder);
  } catch (error) {
    if (error instanceof FormatRefused) return null;
    throw error;
  }
}

/** Open a drive; a roadmap already started in this format is refused, and one in another format is started again over its record. */
export function startDrive(cwd: string, roadmap: string, terms: DriveStart): DriveRecord {
  const base = driveRoot(cwd) ?? root(cwd) ?? toplevel(cwd);
  const folder = path.join(base, DRIVES, folderOf(roadmap));
  if (fs.existsSync(driveLayout(folder).record) && readableDrive(folder)) throw new FormatRefused(`${roadmap} has a drive here already: \`drive.mts next\` names what is due`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(base, path.dirname(DRIVES), '.gitignore'), '*\n');
  fs.appendFileSync(driveLayout(folder).record, `${JSON.stringify({ at: new Date().toISOString(), event: 'start', format: DRIVE_FORMAT, roadmap, ...terms })}\n`);
  return new DriveRecord(folder);
}

export function find(cwd: string, key: string): RunRecord | null {
  const base = root(cwd);
  if (base === null) return null;
  const folder = path.join(base, RUNS, folderOf(key));
  return fs.existsSync(layout(folder).record) ? new RunRecord(folder) : null;
}

/**
 * Open a pass. A run whose latest pass is still open and has no worktree recorded is carried on, so a start repeated
 * after a failed preflight or a plugin update does not strand its worktrees under a pass nobody can reach.
 */
export function start(cwd: string, key: string, terms: Start): RunRecord {
  [...Object.keys(terms.sources ?? {}), ...Object.keys(terms.baseBranches ?? {})].forEach(checkRepoName);
  const base = root(cwd) ?? toplevel(cwd);
  const folder = path.join(base, RUNS, folderOf(key));
  const stated = { kind: terms.kind, rounds: terms.rounds ?? DEFAULT_FIX_ROUNDS, sources: terms.sources ?? {}, drive: terms.drive ?? null, baseBranches: terms.baseBranches ?? {} };
  const existing = fs.existsSync(layout(folder).record) ? readable(folder) : null;
  if (existing && existing.ended() === null && existing.last('cloned') === undefined) {
    existing.append('carried', stated);
    return existing;
  }
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(base, path.dirname(RUNS), '.gitignore'), '*\n');
  const entry = { at: new Date().toISOString(), event: 'start', format: RECORD_FORMAT, key, ...stated };
  fs.appendFileSync(layout(folder).record, `${JSON.stringify(entry)}\n`);
  return new RunRecord(folder);
}
