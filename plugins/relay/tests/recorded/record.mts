// Records the runs the replay test reads, by running the plugin's own scripts,
// hooks and workflow over a fixture repository: no record here is written by
// hand. Each kind of run is recorded once into tests/recorded/<kind>/, with
// every machine path replaced, and the replay test then holds what each
// derives to its pinned copy. Run it with `npm --prefix dev run record` when a
// change to the record's format makes the recorded runs unreadable, never to
// make a replay pass.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { main as recordMain } from '../../scripts/run-record.mts';
import { approve, note } from '../../scripts/run/lifecycle.mts';
import { stillOpen } from '../../scripts/run/findings.mts';
import { publish, type Gh } from '../../scripts/run/publish.mts';
import { find, findDrive } from '../../scripts/run/record.mts';
import { DESIGNED, ROADMAP, beginDrive, call, fakeGh } from '../drive-fixture.mts';
import { FINDING, run, write, type Run } from '../run-fixture.mts';
import { decide as guard } from '../../scripts/guard.mts';
import { nextStep } from '../../scripts/run/drive.mts';
import { driveView } from '../../scripts/run/drive-view.mts';
import { startDrive } from '../../workflows/src/drive-flow.mts';
import { runtime, startRun, world, type Answerer } from '../workflow-harness.mts';

const here = import.meta.dirname;
const plugin = path.resolve(here, '..', '..');
const KEY = 'acme/api#12';
const SAID = { title: 'feat: total', summary: 'Totals the cart.' };
const reported: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' && label.parts.pass === '1' ? [FINDING] : [], notes: [] });

/** A forge that opens every pull request it is asked for. */
const forge = (): Gh => {
  const opened = new Map<string, string>();
  return (args, cwd) => {
    const branch = args[args.indexOf('--head') + 1]!;
    if (args[1] === 'list') return opened.get(`${cwd} ${branch}`) ?? '';
    if (args[1] !== 'create') return '';
    const url = `https://example.test/pull/${opened.size + 1}`;
    opened.set(`${cwd} ${branch}`, url);
    return url;
  };
};

const silently = <T,>(fn: () => T): T => {
  const [out, err] = [process.stdout.write, process.stderr.write];
  process.stdout.write = process.stderr.write = (() => true) as typeof process.stdout.write;
  try {
    return fn();
  } finally {
    [process.stdout.write, process.stderr.write] = [out, err];
  }
};

/** Publish and close the run through its own verbs, its Still open as the record renders it. */
function published(r: Run, gh: Gh = forge()): void {
  publish(r.record, SAID, gh);
  const still = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-still-')), 'still-open.md');
  fs.writeFileSync(still, stillOpen(r.record));
  if (silently(() => recordMain(['close', r.record.key, still], path.dirname(path.dirname(path.dirname(r.record.folder))))) !== 0) throw new Error(`${r.record.key} did not close`);
}

/** Every file of a run's or a drive's folder the record reads, copied below `into`, each machine path made a placeholder. */
function keep(base: string, into: string): void {
  const places = new Map<string, string>([[plugin, '/plugin']]);
  const placeholder = (text: string) => {
    let out = text;
    for (const found of text.match(/(?:\/private)?\/(?:var|tmp)\/[^"\s]*?relay-[\w-]+?-[A-Za-z0-9]{6}/g) ?? []) {
      const real = found.replace(/^\/private/, '');
      if (!places.has(real)) places.set(real, `/tmp/folder-${places.size}`);
    }
    for (const [from, to] of [...places.entries()].sort((a, b) => b[0].length - a[0].length)) out = out.split(`/private${from}`).join(to).split(from).join(to);
    return out;
  };
  const copy = (from: string, to: string) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const source = path.join(from, entry.name);
      if (entry.isDirectory()) {
        if (['ws', 'repos', 'epics', 'bodies', 'origin.api.git'].includes(entry.name)) continue;
        copy(source, path.join(to, entry.name));
      } else if (entry.name === 'record.jsonl' || entry.name.endsWith('.json')) {
        fs.mkdirSync(to, { recursive: true });
        fs.writeFileSync(path.join(to, entry.name), placeholder(fs.readFileSync(source, 'utf-8')));
      }
    }
  };
  fs.rmSync(into, { recursive: true, force: true });
  for (const kind of ['runs', 'drives']) if (fs.existsSync(path.join(base, '.relay', kind))) copy(path.join(base, '.relay', kind), path.join(into, kind));
}

const baseOf = (r: Run) => path.dirname(path.dirname(path.dirname(r.record.folder)));

test('records a run of each kind', async () => {
  // No setting of this machine's git reaches a recorded run: no hooks path, no signing, no identity but the fixture's.
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@example.com' });
  // A person's run that stops at the plan and at the findings checkpoints, and goes on at each on the person's word.
  const both = run({}, {}, KEY);
  await startRun(both, world(both));
  approve(both.record);
  await startRun(both, world(both, { check: reported }));
  note(both.record, 'keep the rounding as it is', 'developer');
  approve(both.record);
  await startRun(both, world(both, { check: reported }));
  published(both);
  keep(baseOf(both), path.join(here, 'checkpoints'));

  // A straight run whose first gate round is red on the change, mended by the gate's fixer.
  const straight = run({ straight: true }, {}, KEY);
  let broken = false;
  await startRun(straight, world(straight, {
    implement: () => (write(straight.worktree, { 'a.rb': 'total = 2\n', broken: 'x' }), (broken = true), { summary: 'done' }),
    fix: () => (broken && fs.rmSync(path.join(straight.worktree, 'broken')), (broken = false), { summary: 'removed the stray file' }),
  }));
  published(straight);
  keep(baseOf(straight), path.join(here, 'straight'));

  // A run whose judge dies mid-start, started again in a new session, which asks only what has no answer.
  const restarted = run({ straight: true }, {}, KEY);
  await startRun(restarted, world(restarted, { check: (label) => (label.parts.agent === 'judge' ? null : reported(label, '')) }), { session: 'session-a' });
  await startRun(restarted, world(restarted, { check: reported }), { session: 'session-b' });
  published(restarted);
  keep(baseOf(restarted), path.join(here, 'restarted'));

  // A drive of two tickets of one epic, each built in a run of its own and merged into the epic's branch.
  const [E1, A, B] = ['acme/api#2', 'acme/api#4', 'acme/api#5'];
  const d = await beginDrive({ epics: [{ id: E1, tickets: [{ id: A }, { id: B, blockers: [A] }] }] });
  /** The drive's agents due now, through its own workflow: the navigator goes on with the plan as it stands. */
  const agents = async () => {
    const given = JSON.parse((await call(['args', ROADMAP], d.s.session, d.deps)).out);
    guard({ hook_event_name: 'PostToolUse', tool_name: 'Workflow', session_id: 'session-d', cwd: d.s.session, tool_input: { name: 'relay:drive-nodes', args: given }, tool_response: { runId: 'wf_d' } });
    const played = runtime(() => ({ verdict: 'continue', evidence: [], summary: 'the plan still fits the code' }));
    const answering = played.rt.agent;
    played.rt.agent = async (prompt, options) => {
      const answer = await answering(prompt, options);
      guard({ hook_event_name: 'PostToolUse', tool_name: 'StructuredOutput', session_id: 'session-d', cwd: d.s.session, agent_id: 'a-d', agent_type: options.agentType, tool_input: answer });
      return answer;
    };
    await startDrive(given, played.rt);
    if ((await call(['ingest', ROADMAP], d.s.session, d.deps)).code !== 0) throw new Error('the drive took no answer');
  };
  for (const ticket of [A, B]) {
    if (nextStep(driveView(findDrive(d.s.session, ROADMAP)!)).do === 'navigate') await agents();
    const line = (await call(['run', ROADMAP, ticket], d.s.session, d.deps)).out.trim();
    const words = [...line.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]!).slice(1);
    if (silently(() => recordMain(words, d.s.session)) !== 0) throw new Error(`${ticket} did not start: ${line}`);
    if (silently(() => recordMain(['worktrees', ticket], d.s.session)) !== 0) throw new Error(`${ticket} has no worktree`);
    const record = find(d.s.session, ticket)!;
    fs.writeFileSync(record.paths.brief, DESIGNED);
    const r: Run = { record, worktree: path.join(record.paths.ws, 'api'), base: record.repos()[0]!.base, straight: true };
    await startRun(r, world(r, {
      plan: () => ({ summary: 'one step', steps: [{ repo: 'api', agent: 'implementer', step: `build ${ticket}` }] }),
      implement: () => (write(r.worktree, { [`${ticket.split('#')[1]}.rb`]: `ticket = ${ticket.split('#')[1]}\n` }), { summary: 'done' }),
    }));
    published(r, fakeGh().gh);
    const merged = await call(['merge', ROADMAP, ticket], d.s.session, d.deps);
    if (merged.code !== 0) throw new Error(`${ticket} did not merge: ${merged.err}`);
  }
  if (!findDrive(d.s.session, ROADMAP)) throw new Error('no drive recorded');
  keep(d.s.session, path.join(here, 'drive'));
}, 120_000);
