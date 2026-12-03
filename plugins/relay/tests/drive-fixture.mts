// A drive on disk for the tests: a fake tracker holding a roadmap, a fake
// forge command line, real git repositories for the clones, and runs whose
// outcome is written as the facts a real run would have left.
import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import { main } from '../scripts/drive.mts';
import type { Forge, Tracker } from '../scripts/ports.mts';
import type { Deps } from '../scripts/run/drive.mts';
import { type Gh } from '../scripts/run/forge-write.mts';
import { roundFile, startDrive, type DriveRecord, type DriveStart } from '../scripts/run/record.mts';
import { folder, git, repository, run, type Run } from './run-fixture.mts';

export const ROADMAP = 'acme/api#1';
export const DESIGNED = '## Design\n\n**Signed off:** dev, today\n';

export interface SpecTicket { id: string; blockers?: string[]; state?: 'open' | 'closed'; body?: string }
export interface Spec { epics: { id: string; tickets: SpecTicket[] }[] }

export function tracker(spec: Spec): Tracker {
  const tickets = spec.epics.flatMap((e) => e.tickets);
  const state = (id: string) => tickets.find((t) => t.id === id)?.state ?? 'open';
  const child = (id: string, body = '') => ({ id, title: id, body, state: state(id), labels: [] as string[] });
  return {
    name: 'GitHub', forms: [],
    parse: (arg) => (/^[\w.-]+\/[\w.-]+#\d+$/.test(arg) ? arg : null),
    inBranch: () => [],
    place: (id) => ({ repo: 'acme/api', number: Number(id.split('#')[1]) }),
    project: () => null,
    lookup: async (id) => ({ kind: 'issue', state: state(id), body: tickets.find((t) => t.id === id)?.body ?? DESIGNED }),
    children: async (id) => (id === ROADMAP ? spec.epics.map((e) => child(e.id)) : spec.epics.find((e) => e.id === id)?.tickets.map((t) => child(t.id, t.body ?? DESIGNED)) ?? []),
    blockedBy: async (id) => (tickets.find((t) => t.id === id)?.blockers ?? []).map((b) => ({ id: b, title: b, state: state(b) })),
  };
}

export const forge: Forge = { name: 'GitHub', repoOf: () => 'acme/api', closes: async () => [], pullRequests: async () => [] };

export interface Pull { state: 'OPEN' | 'MERGED' | 'CLOSED'; cwd: string; clean: boolean; checks: boolean; base: string }

/** The forge's command line as a script: pull requests are opened and read back from `pulls`, and a merge lands unless `queue` is set. */
export function fakeGh(options: { queue?: boolean; head?: (clone: string, pull: string) => string } = {}) {
  const calls: string[][] = [];
  const pulls = new Map<string, Pull>();
  const gh: Gh = (args, cwd) => {
    calls.push(args);
    const [a, b] = args;
    if (a === 'pr' && b === 'list') return '';
    if (a === 'pr' && b === 'create') {
      const url = `https://example.test/${path.basename(cwd)}/pull/${pulls.size + 1}`;
      pulls.set(url, { state: 'OPEN', cwd, clean: true, checks: true, base: args[args.indexOf('--base') + 1] ?? '' });
      return url;
    }
    const pull = pulls.get(args[2]!)!;
    if (a === 'pr' && b === 'view') {
      return JSON.stringify({ state: pull.state, headRefOid: options.head?.(pull.cwd, args[2]!) ?? '', mergeStateStatus: pull.clean ? 'CLEAN' : 'BLOCKED', baseRefName: pull.base, isCrossRepository: false, statusCheckRollup: [{ status: 'COMPLETED', conclusion: pull.checks ? 'SUCCESS' : 'FAILURE' }] });
    }
    if (a === 'pr' && b === 'merge') {
      if (!options.queue) pull.state = 'MERGED';
      return '';
    }
    throw new Error(`unscripted gh ${args.join(' ')}`);
  };
  return { gh, calls, pulls };
}

export const call = async (argv: string[], cwd: string, deps: Deps) => {
  const out: string[] = [];
  const err: string[] = [];
  const o = vi.spyOn(process.stdout, 'write').mockImplementation((text) => (out.push(String(text)), true));
  const e = vi.spyOn(process.stderr, 'write').mockImplementation((text) => (err.push(String(text)), true));
  try {
    const code = await main(argv, cwd, deps);
    return { code, out: out.join(''), err: err.join('') };
  } finally {
    o.mockRestore();
    e.mockRestore();
  }
};

/** A drive over a roadmap of `spec`, read from the fake tracker, in a folder of its own. */
export function drive(spec: Spec, terms: Partial<DriveStart> = {}): { dir: string; record: DriveRecord } {
  const dir = folder();
  const record = startDrive(dir, ROADMAP, { mergeEpics: false, maxTickets: null, maxFailures: 2, decisions: null, ...terms });
  record.append('synced', {
    epics: spec.epics.map((e) => ({
      id: e.id, title: e.id, state: 'open',
      tickets: e.tickets.map((t) => ({ id: t.id, title: t.id, state: t.state ?? 'open', labels: [], blockers: (t.blockers ?? []).map((b) => ({ id: b, title: b, state: spec.epics.flatMap((x) => x.tickets).find((x) => x.id === b)?.state ?? 'open' })) })),
    })),
  });
  return { dir, record };
}

export type Settled = 'building' | 'published' | 'draft' | 'abandoned' | 'unrun';

/** Start a ticket's run in the drive's folder and leave it as `how` says: the facts its outcome is read from. */
export function ticketRun(d: { dir: string; record: DriveRecord }, ticket: string, epic: string, how: Settled): Run | null {
  d.record.append('run-started', { ticket, key: ticket, epic, repos: ['api'] });
  if (how === 'unrun') return null;
  const r = run({ drive: ROADMAP, straight: true }, {}, ticket, d.dir);
  if (how === 'building') return r;
  if (how === 'abandoned') {
    r.record.append('abandoned', { why: 'x' });
    return r;
  }
  publishedAt(r, how === 'draft');
  return r;
}

/** The run closed, its gate green on its worktree's HEAD, and each repository published. */
export function publishedAt(r: Run, draft = false): string {
  const head = git(r.worktree, 'rev-parse', 'HEAD');
  const record = r.record;
  fs.mkdirSync(record.paths.gate, { recursive: true });
  record.append('gate-ran', { round: 1 });
  fs.writeFileSync(roundFile(record.folder, 1), JSON.stringify({ round: 1, green: true, problems: [], environment: [], heads: { api: head }, moved: true, left: [] }));
  record.append('published', { repo: 'api', branch: record.branch, url: 'https://example.test/pr', head, ...(draft ? { draft: true } : {}) });
  record.append('closed');
  return head;
}

/** An origin repository, a checkout of it to borrow objects from, and the folder a session runs in. */
export function scene(files: Record<string, string> = {}) {
  const home = folder();
  const origin = repository(path.join(home, 'origin'), files);
  git(home, 'clone', '-q', origin, path.join(home, 'checkout'));
  const session = folder();
  const deps = (gh: Gh, spec: Spec, env: NodeJS.ProcessEnv = process.env): Deps => ({
    ports: { trackers: [tracker(spec)], forge }, gh, env,
    locate: () => ({ url: origin, checkout: path.join(home, 'checkout') }),
  });
  return { home, origin, checkout: path.join(home, 'checkout'), session, deps, branch: git(origin, 'symbolic-ref', '--short', 'HEAD') };
}

export { git };
