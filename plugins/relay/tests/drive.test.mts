// A drive: a roadmap built ticket after ticket, each in a run of its own.
// Contract: the drive's record holds facts and one view reads them, so a
// session that died or compacted resumes from `next`; a ticket reaches its
// epic's branch only through the merge rule, which pushes the commit the gate
// ran on and nothing else; an epic reaches the default branch only on the
// reviewer's approval of its head; and the drive stops, rather than guess,
// when work is unverified. Without these a drive would merge on an agent's
// say-so, or build on past a ticket nobody could verify.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, test, vi } from 'vitest';
import { main as recordMain } from '../scripts/run-record.mts';
import { runLine } from '../scripts/live.mts';
import { design } from '../scripts/resolver.mts';
import { estimate, next, nextStep, run as runTicket, signals } from '../scripts/run/drive.mts';
import { driveView } from '../scripts/run/drive-view.mts';
import { findEpicPull, pullState, type Gh } from '../scripts/run/forge-write.mts';
import { GitFailure, pushTo, remoteTip } from '../scripts/run/git.mts';
import { args, next as runNext } from '../scripts/run/lifecycle.mts';
import { shellWord } from '../scripts/run/model.mts';
import { FormatRefused, drives, find, findDrive, roundFile } from '../scripts/run/record.mts';
import { liveDigest } from '../scripts/run/rules/live.mts';
import { ticketMerge, epicMerge, type RepoFacts, type TicketFacts, type EpicFacts } from '../scripts/run/rules/merge.mts';
import { readiness } from '../scripts/run/rules/queue.mts';
import { consecutiveFailures, outcomeOf, type RunFacts } from '../scripts/run/rules/stop.mts';
import { view, view as runView } from '../scripts/run/view.mts';
import { FINDING, built as buildLeg, folder, planned as planLeg, raised, repository, write } from './run-fixture.mts';
import { DESIGNED, ENV, LIVE_CONTRACT, ROADMAP, audited, call, drive, fakeGh, forge, git, liveBody, publishedAt, scene, ticketRun, tracker, type Spec } from './drive-fixture.mts';

const [E1, E2, A, B, C, D] = ['acme/api#2', 'acme/api#3', 'acme/api#4', 'acme/api#5', 'acme/api#6', 'acme/api#7'];
const at = shellWord(ROADMAP);
const commands = (text: string) => text.match(/`[^`]+`/g) ?? [];

process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'dev';
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'dev@example.com';
process.env.GIT_CONFIG_COUNT = '1';
process.env.GIT_CONFIG_KEY_0 = 'commit.gpgsign';
process.env.GIT_CONFIG_VALUE_0 = 'false';

describe('the queue', () => {
  test('the queue follows sub-issue order and blocking links', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B, blockers: [A] }, { id: C }] }] };
    const s = scene();
    const deps = s.deps(fakeGh().gh, spec);
    expect((await call(['start', ROADMAP], s.session, deps)).code).toBe(0);
    const read = await call(['sync', ROADMAP], s.session, deps);
    expect(read.out).toMatch(/Read 1 epic\(s\) and 3 ticket\(s\)/);
    const record = findDrive(s.session, ROADMAP)!;

    const before = driveView(record);
    expect(before.tickets.map((t) => [t.id, t.ready])).toEqual([[A, true], [B, false], [C, true]]);
    expect(before.tickets[1]!.waitingOn).toEqual([A]);
    expect(next(before)).toContain(`drive.mts run ${at} ${shellWord(A)}`);

    record.append('merged', { ticket: A, epic: E1, heads: {} });
    const after = driveView(record);
    expect(after.tickets.map((t) => [t.id, t.ready])).toEqual([[A, false], [B, true], [C, true]]);
    expect(next(after)).toContain(`drive.mts run ${at} ${shellWord(B)}`);
  });

  test('a blocker in a later epic stops the drive', async () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A, blockers: [D] }] }, { id: E2, tickets: [{ id: D }] }] });
    const v = driveView(d.record);
    expect(readiness([{ id: A, epic: 0, state: 'open', blockers: [{ id: D, state: 'open' }] }, { id: D, epic: 1, state: 'open', blockers: [] }], new Set())[A]!.conflict).toMatch(/later epic/);
    expect(nextStep(v)).toMatchObject({ do: 'stop', why: expect.stringMatching(/order conflict.*later epic/) });
    expect(next(v)).toContain('drive.mts stop');
    const deps = { ports: { trackers: [tracker({ epics: [] })], forge }, gh: fakeGh().gh, env: {}, locate: () => { throw new Error('no clone'); } };
    await expect(runTicket(d.record, A, deps)).rejects.toThrow(/may not start: an order conflict/);
  });
});

describe('what is next', () => {
  test('resume names one action for every state', () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B }] }] };
    const states: [string, (d: ReturnType<typeof drive>) => void, RegExp][] = [
      ['ready', () => {}, /drive\.mts run/],
      ['building without a run', (d) => ticketRun(d, A, E1, 'unrun'), /drive\.mts run/],
      ['building', (d) => ticketRun(d, A, E1, 'building'), /run-record\.mts next/],
      ['published', (d) => ticketRun(d, A, E1, 'published'), /drive\.mts merge/],
      ['complete', (d) => ['a', 'b'].forEach((x, i) => d.record.append('merged', { ticket: [A, B][i], epic: E1, heads: {} }) && x), /drive\.mts epic-pr/],
      ['stopped', (d) => d.record.append('stopped', { why: 'a person decides' }), /drive\.mts resume/],
      ['stopped by the limit', (d) => ['x', 'y'].forEach((_, i) => ticketRun(d, [A, B][i]!, E1, 'abandoned')), /drive\.mts stop/],
    ];
    for (const [name, arrange, wanted] of states) {
      const d = drive(spec);
      arrange(d);
      const text = next(driveView(d.record));
      expect(commands(text), name).toHaveLength(1);
      expect(text, name).toMatch(wanted);
    }
    const empty = drive(spec);
    const unsynced = { ...empty };
    fs.writeFileSync(empty.record.paths.record, `${JSON.stringify({ event: 'start', format: 2, roadmap: ROADMAP, mergeEpics: false, maxTickets: null, maxFailures: 2, decisions: null })}\n`);
    expect(commands(next(driveView(findDrive(unsynced.dir, ROADMAP)!)))).toEqual([expect.stringContaining('drive.mts sync')]);
    const done = drive({ epics: [{ id: E1, tickets: [{ id: A, state: 'closed' }] }] });
    expect(next(driveView(done.record))).toMatch(/finished: `drive\.mts end/);
    done.record.append('ended', { why: 'finished' });
    expect(next(driveView(done.record))).toMatch(/is ended/);
  });

  test('a drive record in another format is refused', () => {
    const d = drive({ epics: [] });
    fs.writeFileSync(d.record.paths.record, `${JSON.stringify({ event: 'start', format: 99, roadmap: ROADMAP })}\n`);
    expect(() => findDrive(d.dir, ROADMAP)).toThrow(FormatRefused);
    expect(drives(d.dir)).toEqual([]);
  });

  test('a drive begun in another format is started again over its record, as its refusal names', async () => {
    const d = drive(one);
    const deps = scene().deps(fakeGh().gh, one);
    // The record of a drive begun by the version before this format: its start, and a leg of its workflow launched.
    fs.writeFileSync(d.record.paths.record, [
      { at: 'then', event: 'start', format: 1, roadmap: ROADMAP, mergeEpics: false, maxTickets: null, maxFailures: 2, decisions: null },
      { at: 'then', event: 'launch', id: 'L1', leg: 'design', args: { launch: 'L1', leg: 'design' } },
    ].map((e) => JSON.stringify(e)).join('\n') + '\n');
    const refused = await call(['next', ROADMAP], d.dir, deps);
    const remedy = /`(drive\.mts start [^`]+)`/.exec(refused.err)?.[1];
    expect(remedy).toBe(`drive.mts start ${shellWord(ROADMAP)}`);
    expect((await call(['start', ROADMAP], d.dir, deps)).code).toBe(0);
    expect((await call(['next', ROADMAP], d.dir, deps)).out).toMatch(/drive\.mts sync/);
    expect((await call(['end', ROADMAP, 'replaced'], d.dir, deps)).code).toBe(0);
  });
});

const pull = (name = 'api'): EpicFacts['pulls'][number] => ({ repo: name, head: 'h1', clean: true, checksGreen: true, crossRepository: false, base: 'main', defaultBranch: 'main' });
const green = (name = 'api'): RepoFacts => ({ name, noChange: false, published: 'p1', content: 'c1', draft: false, gate: 'c1', gateGreen: true, base: 'b0', tip: 'b0', placed: true });
const ready = (over: Partial<TicketFacts> = {}): TicketFacts => ({ closed: true, driven: true, started: ['api'], roadmap: ROADMAP, posted: null, approval: null, repos: [green()], liveGreen: true, blocking: [], ...over });

describe('the merge rule', () => {
  test('a ticket merges only with its gate and live checks green, no blocking finding, not a draft, and the epic tip at its base', () => {
    expect(ticketMerge(ready())).toEqual({ verdict: 'merge', push: ['api'], merged: [] });
    const refused = (over: Partial<TicketFacts>) => ticketMerge(ready(over));
    expect(refused({ closed: false })).toMatchObject({ verdict: 'refuse' });
    expect(refused({ repos: [{ ...green(), published: null }] })).toMatchObject({ verdict: 'refuse' });
    expect(refused({ repos: [{ ...green(), draft: true }] })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/draft/)] });
    expect(refused({ repos: [{ ...green(), gate: 'c0' }] })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/gate/)] });
    expect(refused({ repos: [{ ...green(), gateGreen: false }] })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/gate/)] });
    expect(refused({ driven: false })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/not a run of this drive/)] });
    expect(refused({ started: ['api', 'web'] })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/repositories/)] });
    expect(refused({ repos: [{ ...green(), placed: false }] })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/api.*epic branch and clone/)] });
    const posted = { posted: 'd1' };
    expect(ticketMerge(ready({ ...posted, approval: { digest: 'd1', by: `relay:drive ${ROADMAP}` } }))).toMatchObject({ verdict: 'merge' });
    expect(refused(posted)).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/approved/)] });
    expect(refused({ ...posted, approval: { digest: 'd2', by: `relay:drive ${ROADMAP}` } })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/approved/)] });
    expect(refused({ ...posted, approval: { digest: 'd1', by: 'developer' } })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/approved/)] });
    expect(refused({ liveGreen: false })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/live/)] });
    expect(refused({ blocking: ['F2'] })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/F2/)] });
    expect(refused({ repos: [{ ...green(), tip: 'elsewhere' }] })).toMatchObject({ verdict: 'conflict', reasons: [expect.stringMatching(/api: the epic branch is at elsewhere/)] });
    expect(refused({ repos: [{ ...green(), tip: null }] })).toMatchObject({ verdict: 'conflict' });
  });

  test('a drive merges a pull request only at the commit publish wrote from the proven content', () => {
    const at = (over: Partial<RepoFacts>) => ticketMerge(ready({ repos: [{ ...green(), ...over }] }));
    expect(at({})).toEqual({ verdict: 'merge', push: ['api'], merged: [] });
    expect(at({ tip: 'p1' })).toEqual({ verdict: 'merge', push: [], merged: ['api'] });
    expect(at({ gate: 'c2' })).toEqual({ verdict: 'refuse', reasons: ['the gate did not prove green the content of the commit api published'] });
    expect(at({ content: null })).toMatchObject({ verdict: 'refuse', reasons: [expect.stringMatching(/did not prove/)] });
    expect(at({ published: null, content: null })).toEqual({ verdict: 'refuse', reasons: ['api was never published'] });
  });

  test('an epic merges only on an approval of its current head, clean, with checks and live checks green', async () => {
    const ok = (): EpicFacts => ({
      mergeEpics: true, tickets: [{ id: A, merged: true }], heads: { api: 'h1' }, live: { expected: 2, green: 2 },
      review: { approved: true, heads: { api: 'h1' } }, pulls: [pull()],
    });
    expect(epicMerge(ok())).toEqual({ merge: true, reasons: [] });
    const no = (over: Partial<EpicFacts>) => epicMerge({ ...ok(), ...over });
    expect(no({ mergeEpics: false }).merge).toBe(false);
    expect(no({ tickets: [{ id: A, merged: false }] }).merge).toBe(false);
    expect(no({ live: { expected: 2, green: 1 } }).reasons).toEqual([expect.stringMatching(/live/)]);
    expect(no({ review: null }).merge).toBe(false);
    expect(no({ review: { approved: false, heads: { api: 'h1' } } }).merge).toBe(false);
    expect(no({ review: { approved: true, heads: { api: 'old' } } }).reasons).toEqual([expect.stringMatching(/current head/)]);
    expect(no({ pulls: [{ ...pull(), clean: false }] }).reasons).toEqual([expect.stringMatching(/not clean/)]);
    expect(no({ pulls: [{ ...pull(), checksGreen: false }] }).reasons).toEqual([expect.stringMatching(/checks/)]);
    expect(no({ pulls: [{ ...pull(), head: 'h2' }] }).merge).toBe(false);
    expect(no({ pulls: [{ ...pull(), crossRepository: true }] }).reasons).toEqual([expect.stringMatching(/another repository/)]);
    expect(no({ pulls: [{ ...pull(), base: 'release' }] }).reasons).toEqual([expect.stringMatching(/into release, not main/)]);
  });
});

describe('finding an epic\'s pull request', () => {
  const listed = (rows: object[]): Gh => () => JSON.stringify(rows);
  const row = (url: string, over: object = {}) => ({ url, baseRefName: 'main', isCrossRepository: false, ...over });

  test('only a pull request of this repository into the default branch is the epic\'s, whatever its branch is called', () => {
    expect(findEpicPull(listed([row('fork', { isCrossRepository: true }), row('other', { baseRefName: 'release' }), row('mine')]), '/x', 'relay-epic/e', 'main')).toBe('mine');
    expect(findEpicPull(listed([row('fork', { isCrossRepository: true })]), '/x', 'relay-epic/e', 'main')).toBe('');
    expect(findEpicPull(() => '', '/x', 'relay-epic/e', 'main')).toBe('');
  });

  test('a pull request read back says whether it came from a fork and where it merges', () => {
    const view = (over: object): Gh => () => JSON.stringify({ state: 'OPEN', headRefOid: 'h', mergeStateStatus: 'CLEAN', statusCheckRollup: [], baseRefName: 'main', isCrossRepository: false, ...over });
    expect(pullState(view({}), '/x', 'u')).toMatchObject({ base: 'main', crossRepository: false });
    expect(pullState(view({ isCrossRepository: true, baseRefName: 'dev' }), '/x', 'u')).toMatchObject({ base: 'dev', crossRepository: true });
  });
});

describe('stopping', () => {
  const facts = (over: Partial<RunFacts>): RunFacts => ({ abandoned: false, closed: true, published: true, draft: false, redOnChange: false, blocking: 0, ...over });

  test('a run ends failed, unverified or published by what it left', () => {
    expect(outcomeOf(facts({ closed: false }))).toBe('building');
    expect(outcomeOf(facts({ abandoned: true, closed: false }))).toBe('failed');
    expect(outcomeOf(facts({ draft: true, redOnChange: true }))).toBe('failed');
    expect(outcomeOf(facts({ blocking: 1 }))).toBe('failed');
    expect(outcomeOf(facts({ published: false }))).toBe('failed');
    expect(outcomeOf(facts({ draft: true }))).toBe('unverified');
    expect(outcomeOf(facts({}))).toBe('published');
  });

  test('the drive starts no ticket of the next epic while the current one has an unverified ticket', async () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A }, { id: B }] }, { id: E2, tickets: [{ id: C }] }] });
    ticketRun(d, A, E1, 'draft');
    d.record.append('merged', { ticket: B, epic: E1, heads: {} });
    d.record.append('navigated', { epic: E1, reason: 'midpoint', crossed: [], heads: {}, verdict: 'continue', evidence: [], summary: 'x', launch: 'L1' });
    const v = driveView(d.record);
    expect(v.tickets.find((t) => t.id === A)!.state).toBe('unverified');
    expect(v.tickets.find((t) => t.id === C)!.ready).toBe(true);
    expect(nextStep(v)).toMatchObject({ do: 'stop', why: expect.stringContaining(`${E1} has an unverified ticket: ${A}`) });
    const deps = { ports: { trackers: [tracker({ epics: [] })], forge }, gh: fakeGh().gh, env: {}, locate: () => { throw new Error('no clone'); } };
    await expect(runTicket(d.record, C, deps)).rejects.toThrow(/may not start: .*unverified ticket/);
  });

  test('the drive stops after the consecutive-failure limit', () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B }, { id: C }] }] };
    const d = drive(spec);
    ticketRun(d, A, E1, 'abandoned');
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'run' });
    ticketRun(d, B, E1, 'abandoned');
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'stop', why: expect.stringMatching(/2 tickets in a row.*limit is 2/) });
    d.record.append('resumed', { unblock: 'all' });
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'run' });
    const wider = drive(spec, { maxFailures: 3 });
    ticketRun(wider, A, E1, 'abandoned');
    ticketRun(wider, B, E1, 'abandoned');
    expect(nextStep(driveView(wider.record))).toMatchObject({ do: 'run' });
    const capped = drive(spec, { maxTickets: 1 });
    ticketRun(capped, A, E1, 'published');
    capped.record.append('merged', { ticket: A, epic: E1, heads: {} });
    expect(nextStep(driveView(capped.record))).toMatchObject({ do: 'stop', why: expect.stringMatching(/cap is 1/) });
  });

  test('an unverified ticket counts toward the failure limit and a blocked one does not', () => {
    expect(consecutiveFailures(['unverified', 'failed'])).toBe(2);
    expect(consecutiveFailures(['failed', 'merged', 'unverified'])).toBe(1);
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B }, { id: C }, { id: D }] }] };
    const blocked = drive(spec);
    ticketRun(blocked, A, E1, 'draft');
    blocked.record.append('blocked', { ticket: B, why: 'no design' });
    expect(driveView(blocked.record).tickets.find((t) => t.id === B)!.state).toBe('blocked');
    expect(driveView(blocked.record).settled).toEqual(['unverified']);
    expect(nextStep(driveView(blocked.record))).toMatchObject({ do: 'run', ticket: expect.objectContaining({ id: C }) });
    ticketRun(blocked, D, E1, 'abandoned');
    expect(nextStep(driveView(blocked.record))).toMatchObject({ do: 'stop', why: expect.stringContaining('in a row') });
    const merged = drive(spec);
    ticketRun(merged, A, E1, 'draft');
    ticketRun(merged, B, E1, 'published');
    merged.record.append('merged', { ticket: B, epic: E1, heads: {} });
    ticketRun(merged, D, E1, 'abandoned');
    expect(driveView(merged.record).settled).toEqual(['unverified', 'merged', 'failed']);
    expect(nextStep(driveView(merged.record))).toMatchObject({ do: 'run' });
  });
});

const parse = (line: string) => execFileSync('sh', ['-c', `printf '%s\\n' ${line.replace(/^run-record\.mts /, '')}`], { encoding: 'utf-8' }).split('\n').slice(0, -1);
const quiet = <T,>(fn: () => T): T => {
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    return fn();
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
};

/** A drive started and synced in a scene over `spec`. */
async function begin(spec: Spec, over: { env?: NodeJS.ProcessEnv; flags?: string[]; gh?: Parameters<typeof fakeGh>[0]; files?: Record<string, string> } = {}) {
  const s = scene(over.files);
  const fake = fakeGh(over.gh);
  const deps = s.deps(fake.gh, spec, over.env);
  expect((await call(['start', ROADMAP, ...(over.flags ?? [])], s.session, deps)).code).toBe(0);
  expect((await call(['sync', ROADMAP], s.session, deps)).code).toBe(0);
  return { s, fake, deps, record: findDrive(s.session, ROADMAP)! };
}

/** The ticket's run started from the line the drive printed, and its worktrees cut. */
async function startTicket(b: Awaited<ReturnType<typeof begin>>, ticket: string, edit: (line: string) => string = (line) => line) {
  const printed = await call(['run', ROADMAP, ticket], b.s.session, b.deps);
  expect(printed.code, printed.err).toBe(0);
  printed.out = edit(printed.out.trim());
  expect(quiet(() => recordMain(parse(printed.out), b.s.session))).toBe(0);
  expect(quiet(() => recordMain(['worktrees', ticket], b.s.session))).toBe(0);
  const record = find(b.s.session, ticket)!;
  return { record, worktree: path.join(record.paths.ws, 'api'), clone: record.sources.api!, line: printed.out.trim() };
}

const commit = (dir: string, file: string) => {
  write(dir, { [file]: `${file}\n` });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', file);
  return git(dir, 'rev-parse', 'HEAD');
};

const one: Spec = { epics: [{ id: E1, tickets: [{ id: A }] }] };

describe('a ticket\'s run', () => {
  test('a drive\'s run with no brief is refused its first launch, and its next names the brief and the approval', () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A }] }] });
    const r = ticketRun(d, A, E1, 'building')!;
    fs.rmSync(r.record.paths.brief);
    const named = [`item.mts resolve --for build --drive ${at} ${shellWord(A)} --brief ${shellWord(r.record.paths.brief)}`, `drive.mts approve ${at} ${shellWord(A)}`];
    for (const text of [runNext(r.record), (() => { try { args(r.record, '/plugin/scripts'); return ''; } catch (e) { return (e as Error).message; } })()]) {
      for (const line of named) expect(text).toContain(line);
    }
    fs.writeFileSync(r.record.paths.brief, DESIGNED);
    expect(args(r.record, '/plugin/scripts')).toMatchObject({ key: A, drive: true });
  });

  test('a drive\'s run at a checkpoint sends the session to the drive, never to a person', () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A }] }] });
    const r = ticketRun(d, A, E1, 'building')!;
    planLeg(r);
    buildLeg(r, [FINDING], { F1: { needsDesign: 'should an empty cart total zero?' } });
    expect(() => args(r.record, '/plugin/scripts')).toThrow(new RegExp(`drive\\.mts next ${at}`));
    expect(() => args(r.record, '/plugin/scripts')).not.toThrow(/developer/);
    const waiting = runNext(r.record);
    expect(waiting).not.toMatch(/developer/);
    expect(waiting).toContain(`drive.mts next ${at}`);
    expect(waiting).not.toMatch(/`(?:run-record\.mts )?(?:note|dismiss|decide)\b/);
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'clarify' });
  });

  test('a drive cuts each ticket\'s worktree from its own bare clone and never writes to the person\'s checkout', async () => {
    const b = await begin(one);
    const before = git(b.s.checkout, 'for-each-ref');
    const t = await startTicket(b, A);

    expect(t.clone).toBe(path.join(b.record.folder, 'repos', 'api.git'));
    expect(path.resolve(t.worktree, git(t.worktree, 'rev-parse', '--git-common-dir'))).toBe(fs.realpathSync(t.clone));
    expect(t.record.drive).toBe(ROADMAP);
    const epicBranch = t.record.baseBranches.api!;
    expect(epicBranch).toMatch(/^relay-epic\//);
    expect(remoteTip(t.clone, epicBranch)).toBe(git(b.s.origin, 'rev-parse', b.s.branch));
    expect(git(t.worktree, 'rev-parse', 'HEAD')).toBe(git(b.s.origin, 'rev-parse', epicBranch));

    expect(git(b.s.checkout, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(git(b.s.checkout, 'status', '--porcelain')).toBe('');
    expect(git(b.s.checkout, 'for-each-ref')).toBe(before);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets[0]!.state).toBe('building');
    expect((await call(['run', ROADMAP, A], b.s.session, b.deps)).err).toMatch(/is not what the drive is at/);
  });

  test('a ticket with live lines no drive designer posted is blocked and prints no start, and one with no design waits for the designer', async () => {
    const live = `${DESIGNED}\n### Live checks\n- the total\n  - role: staging\n  - access: read\n  - run: echo ok\n  - expect: exit 0, stdout /ok/\n`;
    const b = await begin({ epics: [{ id: E1, tickets: [{ id: B, body: live }, { id: C }] }] });
    audited(b.record, E1);
    const r = await call(['run', ROADMAP, B], b.s.session, b.deps);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/is blocked/);
    const v = driveView(findDrive(b.s.session, ROADMAP)!);
    expect(v.tickets.map((t) => t.state)).toEqual(['blocked', 'planned']);
    expect(v.tickets[0]!.why).toMatch(/live lines/);
    expect(nextStep(v)).toMatchObject({ do: 'run', ticket: expect.objectContaining({ id: C }) });

    const bare = await begin({ epics: [{ id: E1, tickets: [{ id: A, body: 'no design here' }] }] });
    const waiting = driveView(findDrive(bare.s.session, ROADMAP)!);
    expect(waiting.tickets[0]!.state).toBe('designing');
    expect(nextStep(waiting)).toMatchObject({ do: 'design' });
    const refused = await call(['run', ROADMAP, A], bare.s.session, bare.deps);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/have no design/);
  });

  test('a push of a given commit to a branch is a plain fast-forward that sets no upstream', () => {
    const origin = repository(path.join(folder(), 'origin'));
    const clone = path.join(folder(), 'api');
    git(path.dirname(clone), 'clone', '-q', origin, clone);
    git(clone, 'config', 'user.name', 'dev');
    git(clone, 'config', 'user.email', 'dev@example.com');
    const base = git(clone, 'rev-parse', 'HEAD');
    git(origin, 'branch', 'epic', base);
    const first = commit(clone, 'one.txt');
    pushTo(clone, first, 'epic');
    expect(git(origin, 'rev-parse', 'epic')).toBe(first);
    expect(git(clone, 'config', '--list')).not.toContain('branch.epic');
    git(clone, 'checkout', '-q', base);
    const other = commit(clone, 'two.txt');
    expect(() => pushTo(clone, other, 'epic')).toThrow(GitFailure);
    expect(git(origin, 'rev-parse', 'epic')).toBe(first);
  });
});

/** A ticket's run at its published commit, ready for the merge rule. */
async function published(b: Awaited<ReturnType<typeof begin>>, ticket: string) {
  const t = await startTicket(b, ticket);
  commit(t.worktree, `${path.basename(ticket)}.txt`);
  const head = publishedAt({ record: t.record, worktree: t.worktree } as any);
  return { ...t, head, branch: t.record.baseBranches.api! };
}

describe('merging a ticket', () => {
  test('a ticket\'s worktree is removed once it merges into the epic branch', async () => {
    const b = await begin(one);
    const t = await published(b, A);
    const merged = await call(['merge', ROADMAP, A], b.s.session, b.deps);
    expect(merged.code, merged.err).toBe(0);
    expect(git(b.s.origin, 'rev-parse', t.branch)).toBe(t.head);
    expect(fs.existsSync(t.worktree)).toBe(false);
    expect(git(t.clone, 'worktree', 'list')).not.toContain(t.worktree);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets[0]!.state).toBe('merged');
    expect(merged.out).toMatch(/epic-pr/);
  });

  /** A ticket on api and web, its run cut by the drive; each round of `rounds` is written as the gate and publish would leave it. */
  async function onTwo(rounds: { api: boolean; web: boolean }[]) {
    const b = await begin({ epics: [{ id: E1, tickets: [{ id: A, body: `${DESIGNED}\n### Repositories\n- acme/api\n- acme/web\n` }] }] });
    const webOrigin = repository(path.join(folder(), 'web'));
    const locate = b.deps.locate;
    b.deps.locate = (repo) => (repo.endsWith('/web') ? { url: webOrigin } : locate(repo));
    const t = await startTicket(b, A);
    const heads: Record<string, string> = {};
    rounds.forEach((changed, i) => {
      const contents: Record<string, string> = {};
      for (const repo of t.record.repos()) {
        const changes = changed[repo.name as 'api' | 'web'];
        git(repo.worktree, 'reset', '-q', '--hard', repo.base);
        if (changes) heads[repo.name] = commit(repo.worktree, `${repo.name}-${i}.txt`);
        contents[repo.name] = git(repo.worktree, 'rev-parse', 'HEAD^{tree}');
      }
      fs.mkdirSync(t.record.paths.gate, { recursive: true });
      t.record.append('gate-ran', { round: i + 1 });
      fs.writeFileSync(roundFile(t.record.folder, i + 1), JSON.stringify({ round: i + 1, green: true, problems: [], environment: [], contents, moved: true, changed: { api: changed.api ? ['x'] : [], web: changed.web ? ['x'] : [] }, tests: { api: [], web: [] } }));
      for (const repo of t.record.repos()) {
        if (changed[repo.name as 'api' | 'web']) t.record.append('published', { repo: repo.name, branch: t.record.branch, url: `https://example.test/${repo.name}`, commit: heads[repo.name], content: contents[repo.name] });
        else t.record.append('unchanged', { repo: repo.name });
      }
    });
    t.record.append('closed');
    return { b, t, heads, origins: { api: b.s.origin, web: webOrigin } };
  }

  test('a repository unchanged at one publish and changed at the next merges its commit with the others', async () => {
    const { b, t, heads, origins } = await onTwo([{ api: true, web: false }, { api: true, web: true }]);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets[0]!.state).toBe('published');
    const merged = await call(['merge', ROADMAP, A], b.s.session, b.deps);
    expect(merged.code, merged.err).toBe(0);
    expect(git(origins.api, 'rev-parse', t.record.baseBranches.api!)).toBe(heads.api);
    expect(git(origins.web, 'rev-parse', t.record.baseBranches.web!)).toBe(heads.web);
  });

  test('a repository published and then back to its base is not counted as published content', async () => {
    const { b, t, heads, origins } = await onTwo([{ api: true, web: true }, { api: true, web: false }]);
    const view = runView(find(b.s.session, A)!);
    expect(view.published.map((p) => p.repo)).toEqual(['api']);
    expect(view.noChange).toEqual(['web']);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets[0]!.state).toBe('published');
    const tip = git(origins.web, 'rev-parse', t.record.baseBranches.web!);
    expect((await call(['merge', ROADMAP, A], b.s.session, b.deps)).code).toBe(0);
    expect(git(origins.api, 'rev-parse', t.record.baseBranches.api!)).toBe(heads.api);
    expect(git(origins.web, 'rev-parse', t.record.baseBranches.web!)).toBe(tip);
  });

  test('a ticket whose run leaves a repository unchanged is published, and merges on the repositories it changed', async () => {
    const b = await begin({ epics: [{ id: E1, tickets: [{ id: A, body: `${DESIGNED}\n### Repositories\n- acme/api\n- acme/web\n` }] }] });
    const t = await startTicket(b, A);
    expect(t.record.repos().map((r) => r.name)).toEqual(['api', 'web']);
    const web = t.record.repos().find((r) => r.name === 'web')!;
    const head = commit(t.worktree, 'a.txt');
    const contents = { api: git(t.worktree, 'rev-parse', 'HEAD^{tree}'), web: git(web.worktree, 'rev-parse', `${web.base}^{tree}`) };
    fs.mkdirSync(t.record.paths.gate, { recursive: true });
    t.record.append('gate-ran', { round: 1 });
    fs.writeFileSync(roundFile(t.record.folder, 1), JSON.stringify({ round: 1, green: true, problems: [], environment: [], contents, moved: true, changed: { api: ['a.txt'], web: [] }, tests: { api: [], web: [] } }));
    t.record.append('published', { repo: 'api', branch: t.record.branch, url: 'https://example.test/pr', commit: head, content: contents.api });
    t.record.append('unchanged', { repo: 'web' });
    t.record.append('closed');
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets[0]!.state).toBe('published');

    const merged = await call(['merge', ROADMAP, A], b.s.session, b.deps);
    expect(merged.code, merged.err).toBe(0);
    expect(git(b.s.origin, 'rev-parse', t.record.baseBranches.api!)).toBe(head);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets[0]!.state).toBe('merged');
  });

  test('a merged ticket\'s worktree holding more than its published content is left in place', async () => {
    const more = await begin(one);
    const m = await published(more, A);
    write(m.worktree, { 'later.rb': 'x\n' });
    const merged = await call(['merge', ROADMAP, A], more.s.session, more.deps);
    expect(merged.code).toBe(0);
    expect(merged.out).toMatch(/is left in place/);
    expect(fs.existsSync(path.join(m.worktree, 'later.rb'))).toBe(true);
  });

  test('a drive reads the commit publish wrote and the content under it, and merges nothing whose content the gate\'s latest round did not prove', async () => {
    const b = await begin(one);
    const t = await published(b, A);
    const record = find(b.s.session, A)!;
    const tip = git(b.s.origin, 'rev-parse', t.branch);
    record.append('gate-ran', { round: 2 });
    fs.writeFileSync(roundFile(record.folder, 2), JSON.stringify({ round: 2, green: true, problems: [], environment: [], contents: { api: git(t.worktree, 'rev-parse', `${record.repos()[0]!.base}^{tree}`) }, moved: true }));
    const refused = await call(['merge', ROADMAP, A], b.s.session, b.deps);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/the gate did not prove green the content of the commit api published/);
    expect(git(b.s.origin, 'rev-parse', t.branch)).toBe(tip);
  });

  test('a merge that finds its own head at the epic tip finishes, and any other tip stops the drive', async () => {
    const finishing = await begin(one);
    const f = await published(finishing, A);
    pushTo(f.clone, f.head, f.branch);
    const done = await call(['merge', ROADMAP, A], finishing.s.session, finishing.deps);
    expect(done.code, done.err).toBe(0);
    expect(driveView(findDrive(finishing.s.session, ROADMAP)!).tickets[0]!.state).toBe('merged');
    expect(fs.existsSync(f.worktree)).toBe(false);

    const moved = await begin(one);
    const m = await published(moved, A);
    git(moved.s.origin, 'checkout', '-q', m.branch);
    const person = commit(moved.s.origin, 'person.txt');
    git(moved.s.origin, 'checkout', '-q', moved.s.branch);
    const refused = await call(['merge', ROADMAP, A], moved.s.session, moved.deps);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/api: the epic branch is at/);
    expect(git(moved.s.origin, 'rev-parse', m.branch)).toBe(person);
    const v = driveView(findDrive(moved.s.session, ROADMAP)!);
    expect(v.tickets[0]!.state).toBe('blocked');
    expect(v.stopped).toMatch(/order conflict.*api/);
    expect(fs.existsSync(m.worktree)).toBe(true);
  });

  test('a run started on other terms than the drive printed is never merged, and nothing reaches the default branch', async () => {
    const tampered: [string, (line: string) => string][] = [
      ['a base branch of its own', (line) => line.replace(/relay-epic\/[^\s']+/, 'MAIN')],
      ['no drive', (line) => line.replace(/--drive \S+/, '')],
    ];
    for (const [, edit] of tampered) {
      const b = await begin(one);
      const line = (l: string) => edit(l).replace('MAIN', b.s.branch);
      const t = await startTicket(b, A, line);
      commit(t.worktree, 'x.txt');
      publishedAt({ record: t.record, worktree: t.worktree } as any);
      const main = git(b.s.origin, 'rev-parse', b.s.branch);
      const refused = await call(['merge', ROADMAP, A], b.s.session, b.deps);
      expect(refused.code).toBe(1);
      expect(refused.err).toMatch(/not a run of this drive|epic branch and clone/);
      expect(git(b.s.origin, 'rev-parse', b.s.branch)).toBe(main);
    }
  });

  test('a draft or an unfinished run never merges', async () => {
    const b = await begin(one);
    const t = await startTicket(b, A);
    expect((await call(['merge', ROADMAP, A], b.s.session, b.deps)).err).toMatch(/is building/);
    commit(t.worktree, 'x.txt');
    publishedAt({ record: t.record, worktree: t.worktree } as any, true);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets[0]!.state).toBe('unverified');
    expect((await call(['merge', ROADMAP, A], b.s.session, b.deps)).code).toBe(1);
    expect(git(b.s.origin, 'rev-parse', t.record.baseBranches.api!)).not.toBe(git(t.worktree, 'rev-parse', 'HEAD'));
  });
});

describe('a drive\'s live checks', () => {
  /** A ticket whose design the drive posted, run, approved, published green on its live line and merged. */
  async function merged(command: string, flags: string[] = [], merge = true, more: Spec['epics'][number]['tickets'] = []) {
    const body = liveBody(command);
    const b = await begin({ epics: [{ id: E1, tickets: [{ id: A, body }, ...more] }] }, { env: ENV, files: { 'relay.json': LIVE_CONTRACT }, flags });
    const lines = design(body).live;
    b.record.append('posted', { ticket: A, digest: liveDigest(lines), lines: {} });
    audited(b.record, E1);
    const t = await startTicket(b, A);
    fs.writeFileSync(t.record.paths.brief, body);
    expect((await call(['approve', ROADMAP, A], b.s.session, b.deps)).code).toBe(0);
    t.record.append('live-lines', { lines, open: [] });
    commit(t.worktree, 'a.txt');
    publishedAt({ record: t.record, worktree: t.worktree } as any);
    expect(runLine(t.record, 'L1', ENV)).toMatchObject({ state: 'green' });
    if (!merge) return { b, t, body };
    const done = await call(['merge', ROADMAP, A], b.s.session, b.deps);
    expect(done.code, done.err).toBe(0);
    return { b, t, body };
  }

  test('a drive approves a run\'s live checks only from what it posted', async () => {
    const body = liveBody('echo ok');
    const lines = design(body).live;
    const b = await begin({ epics: [{ id: E1, tickets: [{ id: A, body }] }] }, { env: ENV, files: { 'relay.json': LIVE_CONTRACT } });
    audited(b.record, E1);
    expect((await call(['run', ROADMAP, A], b.s.session, b.deps)).err).toMatch(/live lines that no drive designer wrote/);

    b.record.append('posted', { ticket: A, digest: liveDigest(lines), lines: {} });
    expect((await call(['resume', ROADMAP, A], b.s.session, b.deps)).code).toBe(0);
    const t = await startTicket(b, A);
    fs.writeFileSync(t.record.paths.brief, liveBody('echo another'));
    const wrong = await call(['approve', ROADMAP, A], b.s.session, b.deps);
    expect(wrong.code).toBe(1);
    expect(wrong.err).toMatch(/is not the digest/);
    expect(view(find(b.s.session, A)!).live.approval).toBeNull();
    fs.writeFileSync(t.record.paths.brief, body);
    expect((await call(['resume', ROADMAP, A], b.s.session, b.deps)).code).toBe(0);
    expect((await call(['approve', ROADMAP, A], b.s.session, b.deps)).code).toBe(0);
    expect(view(find(b.s.session, A)!).live.approval).toMatchObject({ digest: liveDigest(lines), by: `relay:drive ${ROADMAP}` });
  });

  test('a drive\'s run names drive.mts approve for its live checks, never approve-live', async () => {
    const body = liveBody('echo ok');
    const lines = design(body).live;
    const b = await begin({ epics: [{ id: E1, tickets: [{ id: A, body }] }] }, { env: ENV, files: { 'relay.json': LIVE_CONTRACT } });
    b.record.append('posted', { ticket: A, digest: liveDigest(lines), lines: {} });
    audited(b.record, E1);
    const t = await startTicket(b, A);
    fs.writeFileSync(t.record.paths.brief, body);
    let refusal = '';
    try {
      args(t.record, '/plugin/scripts');
    } catch (error) {
      refusal = (error as Error).message;
    }
    expect(refusal).toContain(`drive.mts approve ${at} ${shellWord(A)}`);
    expect(refusal).not.toContain('approve-live');
    expect((await call(['approve', ROADMAP, A], b.s.session, b.deps)).code).toBe(0);
    expect(() => args(find(b.s.session, A)!, '/plugin/scripts')).not.toThrow();
  });

  test('a live line that runs red on the published head after publishing holds the ticket off its epic branch', async () => {
    const flag = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-red-')), 'red');
    const { b, t } = await merged(`test ! -e ${flag} && echo ok`, [], false);
    const tip = git(b.s.origin, 'rev-parse', t.record.baseBranches.api!);
    fs.writeFileSync(flag, '');
    expect(runLine(t.record, 'L1', ENV)).toMatchObject({ state: 'red' });
    const refused = await call(['merge', ROADMAP, A], b.s.session, b.deps);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/live/);
    expect(git(b.s.origin, 'rev-parse', t.record.baseBranches.api!)).toBe(tip);
  });

  test('a ticket the drive posted live lines for merges only once its run holds the drive\'s approval of them', async () => {
    const body = liveBody('echo ok');
    const b = await begin({ epics: [{ id: E1, tickets: [{ id: A, body }] }] }, { env: ENV, files: { 'relay.json': LIVE_CONTRACT } });
    b.record.append('posted', { ticket: A, digest: liveDigest(design(body).live), lines: {} });
    audited(b.record, E1);
    const t = await startTicket(b, A);
    commit(t.worktree, 'a.txt');
    publishedAt({ record: t.record, worktree: t.worktree } as any);
    const tip = git(b.s.origin, 'rev-parse', t.record.baseBranches.api!);
    const refused = await call(['merge', ROADMAP, A], b.s.session, b.deps);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/live lines.*approved/);
    expect(git(b.s.origin, 'rev-parse', t.record.baseBranches.api!)).toBe(tip);
  });

  test('an epic\'s live checks run again on its head, each as its ticket\'s run approved them', async () => {
    const { b, t } = await merged('pwd >> ../where.txt; echo ok');
    const epicHead = git(b.s.origin, 'rev-parse', t.record.baseBranches.api!);
    const out = await call(['epic-pr', ROADMAP, E1], b.s.session, b.deps);
    expect(out.code, out.err).toBe(0);

    const v = driveView(findDrive(b.s.session, ROADMAP)!);
    const epic = v.epics[0]!;
    expect(epic.lines).toEqual([{ ticket: A, line: expect.objectContaining({ id: 'L1', run: ['pwd >> ../where.txt; echo ok'] }) }]);
    expect(epic.liveGreen({ api: epicHead })).toBe(1);
    const fact = findDrive(b.s.session, ROADMAP)!.events.find((e) => e.event === 'epic-live')!;
    expect(fact).toMatchObject({ epic: E1, ticket: A, line: 'L1', heads: { api: epicHead } });
    const result = JSON.parse(fs.readFileSync(path.join(b.record.folder, 'results', `epic-live.${fact.n}.json`), 'utf-8'));
    expect(result).toMatchObject({ exits: [0], heads: { api: epicHead } });
    expect(fs.readFileSync(path.join(b.record.folder, 'epics', 'where.txt'), 'utf-8')).toContain(path.join('epics', 'api'));
    expect(git(path.join(b.record.folder, 'epics', 'api'), 'rev-parse', 'HEAD')).toBe(epicHead);
    const body = fs.readFileSync(path.join(b.record.folder, 'results', `epic-${E1.replace(/[\\/]/g, '-')}.api.md`), 'utf-8');
    expect(body).toMatch(/^## Sequence/);
    expect(body).toContain(`Closes ${A}`);
  });

  test('a live line red on the epic head holds the epic and stops the drive', async () => {
    const { b } = await merged('case "$PWD" in *epics*) exit 1;; esac; echo ok');
    const out = await call(['epic-pr', ROADMAP, E1], b.s.session, b.deps);
    expect(out.code).toBe(1);
    expect(out.err).toMatch(/live line is red on its head: acme\/api#4 L1/);
    const v = driveView(findDrive(b.s.session, ROADMAP)!);
    expect(v.stopped).toMatch(/red on its head/);
    expect(v.epics[0]!.redLive).toEqual([`${A} L1`]);
    expect(b.fake.calls.some((c) => c[1] === 'merge')).toBe(false);
  });

  test('an epic whose heads moved after its review is reviewed again, not stopped on', async () => {
    let tip = '';
    const { b, t } = await merged('echo ok', ['--merge-epics']);
    tip = git(b.s.origin, 'rev-parse', t.record.baseBranches.api!);
    const deps = b.s.deps(fakeGh({ head: () => tip }).gh, one, ENV);
    expect((await call(['epic-pr', ROADMAP, E1], b.s.session, deps)).code).toBe(0);
    const step = () => nextStep(driveView(findDrive(b.s.session, ROADMAP)!));
    expect(step()).toMatchObject({ do: 'navigate', reason: 'before-merge' });
    b.record.append('navigated', { epic: E1, reason: 'before-merge', crossed: [], heads: { api: tip }, verdict: 'continue', evidence: [], summary: 'x', launch: 'L1' });
    expect(step()).toMatchObject({ do: 'review' });
    b.record.append('epic-review', { epic: E1, approved: true, heads: { api: 'an-older-head' } });
    expect(step()).toMatchObject({ do: 'review' });
    b.record.append('epic-review', { epic: E1, approved: true, heads: { api: tip } });
    expect(step()).toMatchObject({ do: 'merge-epic' });
  });

  test('an epic merges into the default branch through a merge commit on the reviewer\'s approval of its head', async () => {
    let tip = '';
    const { b, t } = await merged('echo ok', ['--merge-epics']);
    b.fake.calls.length = 0;
    tip = git(b.s.origin, 'rev-parse', t.record.baseBranches.api!);
    const gh = fakeGh({ head: () => tip });
    const deps = b.s.deps(gh.gh, one, ENV);
    expect((await call(['epic-pr', ROADMAP, E1], b.s.session, deps)).code).toBe(0);
    const merge = () => call(['merge-epic', ROADMAP, E1], b.s.session, deps);

    expect((await merge()).err).toMatch(/reviewer has not approved/);
    b.record.append('epic-review', { epic: E1, approved: true, heads: { api: 'an-older-head' } });
    expect((await merge()).err).toMatch(/current head/);
    b.record.append('epic-review', { epic: E1, approved: true, heads: { api: tip } });
    const [url] = [...gh.pulls.keys()];
    gh.pulls.get(url!)!.clean = false;
    expect((await merge()).err).toMatch(/not clean/);
    gh.pulls.get(url!)!.clean = true;
    gh.pulls.get(url!)!.checks = false;
    expect((await merge()).err).toMatch(/checks are not green/);
    gh.pulls.get(url!)!.checks = true;
    expect(gh.calls.some((c) => c[1] === 'merge')).toBe(false);

    const done = await merge();
    expect(done.code, done.err).toBe(0);
    expect(gh.calls.filter((c) => c[1] === 'merge')).toEqual([['pr', 'merge', url, '--merge', '--match-head-commit', tip]]);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).epics[0]!.merged).toBe(true);
  });

  test('a ticket the drive closed as superseded is never counted as done: the epic opens and merges without it', async () => {
    let tip = '';
    const { b, t } = await merged('echo ok', ['--merge-epics'], true, [{ id: B }]);
    tip = git(b.s.origin, 'rev-parse', t.record.baseBranches.api!);
    const gh = fakeGh({ head: () => tip });
    const deps = b.s.deps(gh.gh, one, ENV);
    const before = await call(['epic-pr', ROADMAP, E1], b.s.session, deps);
    expect(before.err).toMatch(/is not complete: acme\/api#5 is planned/);

    b.record.append('replan', { id: 'R1', epic: E1, source: 'navigate', launch: 'L1', writes: [{ id: 'R1.1', kind: 'supersede', ticket: B, replacement: A }] });
    b.record.append('replan-posted', { write: 'R1.1', kind: 'supersede', ticket: B });
    expect(driveView(findDrive(b.s.session, ROADMAP)!).tickets.find((x) => x.id === B)!.state).toBe('superseded');
    expect((await call(['epic-pr', ROADMAP, E1], b.s.session, deps)).code).toBe(0);
    b.record.append('epic-review', { epic: E1, approved: true, heads: { api: tip } });
    const done = await call(['merge-epic', ROADMAP, E1], b.s.session, deps);
    expect(done.code, done.err).toBe(0);
    expect(driveView(findDrive(b.s.session, ROADMAP)!).epics[0]!.merged).toBe(true);
  });

  test('an epic pull request the forge leaves unmerged stops the drive at the epic boundary', async () => {
    let tip = '';
    const { b, t } = await merged('echo ok', ['--merge-epics']);
    tip = git(b.s.origin, 'rev-parse', t.record.baseBranches.api!);
    const gh = fakeGh({ queue: true, head: () => tip });
    const deps = b.s.deps(gh.gh, one, ENV);
    expect((await call(['epic-pr', ROADMAP, E1], b.s.session, deps)).code).toBe(0);
    b.record.append('epic-review', { epic: E1, approved: true, heads: { api: tip } });
    const out = await call(['merge-epic', ROADMAP, E1], b.s.session, deps);
    expect(out.code).toBe(1);
    expect(out.err).toMatch(/left .* unmerged/);
    const v = driveView(findDrive(b.s.session, ROADMAP)!);
    expect(v.stopped).toMatch(/unmerged/);
    expect(v.epics[0]!.merged).toBe(false);
    expect(next(v)).toMatch(/drive\.mts resume/);
  });

  test('a drive\'s run takes live targets from variables alone', async () => {
    const body = liveBody('echo ok');
    const targets = folder();
    write(targets, { 'relay.local.json': JSON.stringify({ targets: { staging: 'https://local.example.test' } }) });
    const lines = design(body).live;
    for (const [terms, state] of [[{ drive: ROADMAP }, 'environment'], [{}, 'green']] as const) {
      const r = (await import('./run-fixture.mts')).run({ straight: true, sources: { api: targets }, ...terms }, { 'relay.json': LIVE_CONTRACT });
      r.record.append('live-lines', { lines, open: [] });
      const made = runLine(r.record, 'L1', {});
      expect(made.state, JSON.stringify(terms)).toBe(state);
      if (state === 'environment') expect(made.fault).toMatchObject({ kind: 'no-target' });
    }
  });
});

describe('reading a drive', () => {
  test('estimate prints the dispatches left by role, fewest to most, and signals the runs\' rounds and files', () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A }, { id: B, state: 'closed' }, { id: C }] }] });
    const e = estimate(driveView(d.record));
    expect(e.tickets).toBe(2);
    expect(e.roles.planner).toEqual([2, 4]);
    expect(Object.keys(e.roles)).toEqual(expect.arrayContaining(['implementer', 'gate', 'reviewer', 'live-checker', 'verifier', 'fixer']));
    const r = ticketRun(d, A, E1, 'building')!;
    raised(r, 'a.rb:1');
    expect(signals(d.record).runs).toEqual([expect.objectContaining({ ticket: A, epic: E1, files: { 'a.rb': 1 } })]);
    expect(signals(d.record).files).toEqual({ 'a.rb': [A] });
  });

  test('a drive ends only by an ended fact, and a stop is lifted by resume', async () => {
    const d = drive(one);
    const deps = scene().deps(fakeGh().gh, one);
    expect((await call(['resume', ROADMAP], d.dir, deps)).err).toMatch(/is not stopped/);
    expect((await call(['stop', ROADMAP, 'a', 'person', 'decides'], d.dir, deps)).code).toBe(0);
    expect(driveView(findDrive(d.dir, ROADMAP)!).stopped).toBe('a person decides');
    expect((await call(['resume', ROADMAP], d.dir, deps)).code).toBe(0);
    expect(driveView(findDrive(d.dir, ROADMAP)!).stopped).toBeNull();
    expect((await call(['end', ROADMAP, ''], d.dir, deps)).code).toBe(1);
    expect((await call(['end', ROADMAP, 'abandoned by a person'], d.dir, deps)).code).toBe(0);
    expect(driveView(findDrive(d.dir, ROADMAP)!).ended).toBe('abandoned by a person');
  });
});
