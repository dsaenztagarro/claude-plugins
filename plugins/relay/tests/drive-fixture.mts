// A drive on disk for the tests: a fake tracker holding a roadmap, a fake
// forge command line, real git repositories for the clones, and runs whose
// outcome is written as the facts a real run would have left.
import fs from 'node:fs';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { decide as hook } from '../scripts/guard.mts';
import { main } from '../scripts/drive.mts';
import { design } from '../scripts/resolver.mts';
import { driveView } from '../scripts/run/drive-view.mts';
import type { Actor, Forge, Tracker } from '../scripts/ports.mts';
import type { Deps } from '../scripts/run/drive.mts';
import { type Gh } from '../scripts/run/forge-write.mts';
import { liveDigest } from '../scripts/run/rules/live.mts';
import { findDrive, roundFile, startDrive, type DriveRecord, type DriveStart } from '../scripts/run/record.mts';
import { CONTRACT, folder, git, repository, run, type Run } from './run-fixture.mts';

export const ROADMAP = 'acme/api#1';
export const DESIGNED = '## Design\n\n**Signed off:** dev, today\n';

export const LIVE_CONTRACT = JSON.stringify({ ...CONTRACT, live: { roles: { staging: { access: 'read', variable: 'STAGING' } } } });
export const liveBody = (command: string, role = 'staging') => `${DESIGNED}\n### Live checks\n- the total\n  - role: ${role}\n  - access: read\n  - run: ${command}\n  - expect: exit 0, stdout /ok/\n`;
/** A signed-off design whose live step names no command and no oracle: a person would have to look. */
export const MANUAL = `${DESIGNED}\n### Live checks\n- look at the total on the staging page\n  - role: staging\n  - access: read\n`;
export const ENV = { ...process.env, STAGING: 'https://staging.example.test' };

export interface SpecTicket { id: string; title?: string; blockers?: string[]; state?: 'open' | 'closed'; body?: string }
/**
 * `people` names who wrote a ticket or an epic's body (default: one user, `dev`); `writers` says whether an actor may
 * write (default: yes), and an actor named in `refused` makes the tracker refuse the permission read. Read live, so a
 * test edits them after the drive synced.
 */
export interface Spec {
  epics: { id: string; doneWhen?: string[]; body?: string; tickets: SpecTicket[] }[];
  people?: Record<string, Actor[]>;
  /** An actor's access: everywhere, nowhere, or on the repositories listed. */
  writers?: Record<string, boolean | string[]>;
  refused?: string[];
  /** Every permission read, as the repositories it asked about. */
  asked?: string[][];
}

const doneWhenBody = (lines: string[] = []) => (lines.length ? `## Done when\n\n${lines.map((l) => `- [ ] ${l}`).join('\n')}\n` : '');

export function tracker(spec: Spec): Tracker {
  const tickets = () => spec.epics.flatMap((e) => e.tickets);
  const state = (id: string) => tickets().find((t) => t.id === id)?.state ?? 'open';
  const child = (id: string, body = '') => ({ id, title: tickets().find((t) => t.id === id)?.title ?? id, body, state: state(id), labels: [] as string[] });
  return {
    name: 'GitHub', forms: [],
    parse: (arg) => (/^[\w.-]+\/[\w.-]+#\d+$/.test(arg) ? arg : null),
    inBranch: () => [],
    place: (id) => ({ repo: 'acme/api', number: Number(id.split('#')[1]) }),
    project: () => null,
    lookup: async (id) => {
      const ticket = tickets().find((t) => t.id === id);
      const epic = spec.epics.find((e) => e.id === id);
      return { kind: 'issue', state: state(id), body: ticket ? ticket.body ?? DESIGNED : epic ? epic.body ?? doneWhenBody(epic.doneWhen) : DESIGNED };
    },
    children: async (id) => (id === ROADMAP ? spec.epics.map((e) => child(e.id, e.body ?? doneWhenBody(e.doneWhen))) : spec.epics.find((e) => e.id === id)?.tickets.map((t) => child(t.id, t.body ?? DESIGNED)) ?? []),
    actors: async (id) => spec.people?.[id] ?? [{ id: 'dev', kind: 'user' }],
    mayWrite: async (_id, actor, repos) => {
      spec.asked?.push(repos);
      if (spec.refused?.includes(actor)) throw new Error('HTTP 403: Resource not accessible by personal access token');
      const access = spec.writers?.[actor] ?? true;
      return typeof access === 'boolean' ? access : repos.every((repo) => access.includes(repo));
    },
    blockedBy: async (id) => (tickets().find((t) => t.id === id)?.blockers ?? []).map((b) => ({ id: b, title: b, state: state(b) })),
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
      id: e.id, title: e.id, state: 'open', doneWhen: e.doneWhen ?? [],
      tickets: e.tickets.map((t) => {
        const read = design(t.body ?? DESIGNED);
        return {
          id: t.id, title: t.id, state: t.state ?? 'open', labels: [], designed: read.signedOff !== null, live: read.live, incomplete: read.openPoints, home: 'acme/api', repos: ['acme/api'],
          blockers: (t.blockers ?? []).map((b) => ({ id: b, title: b, state: spec.epics.flatMap((x) => x.tickets).find((x) => x.id === b)?.state ?? 'open' })),
        };
      }),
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

/** The run closed, its gate green on its worktree's content, and each repository published at the commit that holds it. */
export function publishedAt(r: Run, draft = false): string {
  const commit = git(r.worktree, 'rev-parse', 'HEAD');
  const content = git(r.worktree, 'rev-parse', 'HEAD^{tree}');
  const record = r.record;
  fs.mkdirSync(record.paths.gate, { recursive: true });
  record.append('gate-ran', { round: 1 });
  fs.writeFileSync(roundFile(record.folder, 1), JSON.stringify({ round: 1, green: true, problems: [], environment: [], contents: { api: content }, moved: true }));
  record.append('published', { repo: 'api', branch: record.branch, url: 'https://example.test/pr', commit, content, ...(draft ? { draft: true } : {}) });
  record.append('closed');
  return commit;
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


/**
 * Leave an epic audited as a drive would: every live line of a ticket still to build probed green by the drive and
 * judged autonomous, and each done-when line mapped to the first line there is.
 */
export function audited(record: DriveRecord, epicId: string): void {
  const { facts } = driveView(record).epics.find((e) => e.id === epicId)!.audit;
  for (const l of facts.remaining) record.append('probed', { epic: epicId, ticket: l.ticket, line: l.line, digest: l.digest, ok: true, problems: [], notices: [], ref: {} });
  record.append('audited', {
    epic: epicId, launch: 'fixture', summary: 'every line is autonomous',
    judged: facts.remaining.map((l) => ({ ticket: l.ticket, line: l.line, digest: l.digest, autonomous: true, why: 'a command drives it' })),
    coverage: facts.doneWhen.map((done) => ({ done, covered: facts.lines.slice(0, 1) })),
  });
}

export const SESSION = 'session-d';

/** A begun drive over a fake tracker, and the hooks and ingest a drive-nodes launch goes through. */
export async function beginDrive(spec: Spec, flags: string[] = [], over: { files?: Record<string, string>; env?: NodeJS.ProcessEnv } = {}) {
  const s = scene(over.files);
  const fake = fakeGh();
  const deps = s.deps(fake.gh, spec, over.env);
  expect((await call(['start', ROADMAP, ...flags], s.session, deps)).code).toBe(0);
  expect((await call(['sync', ROADMAP], s.session, deps)).code).toBe(0);
  const record = () => findDrive(s.session, ROADMAP)!;
  /** Print what the drive's agents are handed for `stage`, start the workflow through the hook, let each agent answer through the hook, and ingest. */
  async function launch(stage: string, subject: string | undefined, answers: (printed: any) => { label: string; agent: string; output: Record<string, unknown> }[]) {
    const printed = await call(['args', ROADMAP], s.session, deps);
    expect(printed.code, printed.err).toBe(0);
    const given = JSON.parse(printed.out);
    expect(findDrive(s.session, ROADMAP)!.events.findLast((e) => e.event === 'launch')).toMatchObject({ id: given.launch, stage });
    hook({ hook_event_name: 'PostToolUse', tool_name: 'Workflow', session_id: SESSION, cwd: s.session, tool_input: { name: 'relay:drive-nodes', args: given, script: 'x' }, tool_response: { runId: 'wf' } });
    answers(given).forEach((a, i) => hook({
      hook_event_name: 'PostToolUse', tool_name: 'StructuredOutput', session_id: SESSION, cwd: s.session, agent_id: `a${i}`, agent_type: `relay:${a.agent}`,
      tool_input: { label: a.label, launch: given.launch, ...a.output },
    }));
    const ingested = await call(['ingest', ROADMAP], s.session, deps);
    expect(ingested.err, 'ingest').toBe('');
    return { given, ingested };
  }
  return { s, deps, spec, record, launch, fake };
}

export { liveDigest };
