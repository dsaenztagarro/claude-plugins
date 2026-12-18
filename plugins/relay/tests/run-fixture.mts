// A run on disk for the tests: a real repository as its one worktree, and the
// events a workflow's hooks would have written, appended by hand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { round } from '../scripts/gate.mts';
import { approve, args } from '../scripts/run/lifecycle.mts';
import { CHECK_NODES, PLUGIN, WORKFLOW } from '../scripts/run/model.mts';
import { labelOf, placeOf } from '../scripts/run/labels.mts';
import { contents } from '../scripts/run/content.mts';
import { hooksOf, originOf } from '../scripts/run/git.mts';
import { roundFile, start, type RunRecord, type Start } from '../scripts/run/record.mts';
import { dispatches, notNeeded, triageOf } from '../scripts/run/rules/triage.mts';
import { view } from '../scripts/run/view.mts';

export const folder = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-run-')));

export const git = (dir: string, ...argv: string[]) =>
  execFileSync('git', ['-C', dir, ...argv], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const CONTRACT = { version: 1, steps: { check: 'test ! -f broken' } };

/** A real repository with one commit that holds the files given. */
export function repository(dir: string, files: Record<string, string> = {}): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  for (const [name, value] of Object.entries({ 'user.name': 'dev', 'user.email': 'dev@example.com', 'commit.gpgsign': 'false', 'core.hooksPath': '/dev/null' })) git(dir, 'config', name, value);
  write(dir, { 'a.rb': 'total = 1\n', 'relay.json': JSON.stringify(CONTRACT), ...files });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return dir;
}

export function write(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

/** `straight` is how the test's starts of the workflow run: each start says it, the record keeps no term of it. */
export interface Run { record: RunRecord; worktree: string; base: string; straight: boolean }

/** A bare repository beside the run, as the worktree's origin, and the worktree on the pass's branch, recorded as `worktrees` records a cut. */
function cutAs(record: RunRecord, worktree: string): string {
  const origin = path.join(record.folder, 'origin.api.git');
  git(record.folder, 'init', '-q', '--bare', origin);
  git(worktree, 'remote', 'add', 'origin', origin);
  git(worktree, 'checkout', '-qb', record.branch);
  const base = git(worktree, 'rev-parse', 'HEAD');
  record.append('cloned', { bases: { api: base }, cuts: { api: { origin: originOf(worktree), hooks: hooksOf(worktree) } } });
  return base;
}

/** A started run with one repository, `api`, cut and recorded; `dir` is the folder the session runs in, which a drive's runs share. */
export function run({ straight = false, ...terms }: Partial<Start> & { straight?: boolean } = {}, files: Record<string, string> = {}, key = '12', dir = folder()): Run {
  const record = start(dir, key, { kind: 'story', ...terms });
  const worktree = repository(path.join(record.paths.ws, 'api'), files);
  const base = cutAs(record, worktree);
  if (record.drive !== null) fs.writeFileSync(record.paths.brief, '## Design\n\n**Signed off:** dev, today\n');
  return { record, worktree, base, straight };
}

/** Print what a start is handed and record that the shipped workflow started with it, as the hook does. */
export function launched(r: Run, straight = r.straight): Record<string, any> {
  const printed = args(r.record, '/plugin/scripts', straight);
  r.record.append('workflow-started', { name: `${PLUGIN}:${WORKFLOW}`, args: printed });
  return printed;
}

/** An agent's answer as the hook records it: a check's with the content its worktrees hold as it arrives. */
export function answer(r: Run, launch: Record<string, any>, label: string, agent: string, output: Record<string, unknown> = {}): void {
  const content = label.startsWith('check:') ? { content: contents(r.record.repos()) } : {};
  // A gate agent names the round it ran, as the round's JSON printed it: the latest the record holds.
  if (label.startsWith('gate:') && output.round === undefined) output = { ...output, round: r.record.last('gate-ran')?.round ?? 0 };
  r.record.append('answer', { agentType: `${PLUGIN}:${agent}`, output: { label, launch: launch.launch, ...output }, ...content });
}

export const PLAN = { summary: 'one change', text: 'Add the total in api, its test first.' };

/** The test-author's answer, then the implementer's. */
export function implemented(r: Run, launch: Record<string, any>): void {
  answer(r, launch, labelOf('test'), 'test-author', { summary: 'wrote the test' });
  answer(r, launch, labelOf('implement'), 'implementer', { summary: 'done' });
}

/** The plan answered: a person's run then waits at the plan checkpoint. */
export function planned(r: Run, straight = r.straight): Record<string, any> {
  const launch = launched(r, straight);
  answer(r, launch, labelOf('plan', { attempt: 1 }), 'planner', PLAN);
  return launch;
}

export interface Reported { severity: string; where: string; what: string }

/**
 * The plan approved, then the step done, one gate round on a change to `a.rb`, every needed check answered, and the
 * reviewer's findings upheld by the verifier unless `verdicts` says otherwise.
 */
export function built(r: Run, reported: Reported[] = [], verdicts?: Record<string, unknown>, straight = r.straight): Record<string, any> {
  if (view(r.record).waitingAt === 'plan') approve(r.record);
  const launch = launched(r, straight);
  implemented(r, launch);
  write(r.worktree, { 'a.rb': 'total = 2\n' });
  const gate = round(r.record);
  answer(r, launch, labelOf('gate', { round: 1 }), 'gate', { green: gate.green, moved: gate.moved, fixable: gate.problems.length > 0, notNeeded: notNeeded(triageOf(gate)) });
  for (const node of CHECK_NODES) {
    for (const d of dispatches(node, ['api'])) {
      answer(r, launch, labelOf('check', { node, ...d, pass: 1 }), d.agent, { findings: d.agent === 'reviewer' ? reported : [], notes: [] });
    }
  }
  const places = Object.fromEntries(reported.map((_, index) => [placeOf({ node: 'review', agent: 'reviewer', repo: 'api', index }), {}]));
  if (reported.some((f) => f.severity !== 'low')) answer(r, launch, labelOf('verdict', { pass: 1 }), 'verifier', { verdicts: verdicts ?? places });
  return launch;
}

export const FINDING: Reported = { severity: 'high', where: 'a.rb:1', what: 'the total is wrong' };

/**
 * A finding of the reviewer's on `where`, through the answers a start would have left on a run that may be closed: the
 * plan, its step, a gate round on the content as it stands, and every check.
 */
export function raised(r: Run, where: string, what = 'x'): void {
  if (!r.record.last('launch')) r.record.append('launch', { id: 'L1', nodes: ['review', 'judge', 'prove'], rounds: 2 });
  const launch = { launch: r.record.last('launch')!.id };
  answer(r, launch, labelOf('plan', { attempt: 1 }), 'planner', PLAN);
  implemented(r, launch);
  if (!r.record.last('gate-ran')) {
    fs.mkdirSync(r.record.paths.gate, { recursive: true });
    fs.writeFileSync(roundFile(r.record.folder, 1), JSON.stringify({ round: 1, green: true, problems: [], environment: [], contents: contents(r.record.repos()), moved: true }));
    r.record.append('gate-ran', { round: 1 });
  }
  answer(r, launch, labelOf('gate', { round: 1 }), 'gate', { green: true, moved: true, fixable: false, notNeeded: [] });
  for (const node of CHECK_NODES) {
    for (const d of dispatches(node, ['api'])) answer(r, launch, labelOf('check', { node, ...d, pass: 1 }), d.agent, { findings: d.agent === 'reviewer' ? [{ severity: 'high', where, what }] : [] });
  }
}
