// A run on disk for the tests: a real repository as its one worktree, and the
// events a workflow's hooks would have written, appended by hand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { round } from '../scripts/gate.mts';
import { ingest, type Ingested, type Workflow } from '../scripts/run/ingest.mts';
import { args } from '../scripts/run/lifecycle.mts';
import { CHECK_NODES, PLUGIN, WORKFLOW } from '../scripts/run/model.mts';
import { labelOf, placeOf } from '../scripts/run/labels.mts';
import { contents } from '../scripts/run/content.mts';
import { hooksOf, originOf } from '../scripts/run/git.mts';
import { start, type RunRecord, type Start } from '../scripts/run/record.mts';
import { dispatches, notNeeded, triageOf } from '../scripts/run/rules/triage.mts';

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

export interface Run { record: RunRecord; worktree: string; base: string; shipped: string; workflow: Workflow }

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
export function run(terms: Partial<Start> = {}, files: Record<string, string> = {}, key = '12', dir = folder()): Run {
  const record = start(dir, key, { kind: 'story', ...terms });
  const worktree = repository(path.join(record.paths.ws, 'api'), files);
  const base = cutAs(record, worktree);
  const shipped = path.join(record.folder, '..', `${WORKFLOW}.js`);
  fs.writeFileSync(shipped, 'export const meta = {}\n');
  if (record.drive !== null) fs.writeFileSync(record.paths.brief, '## Design\n\n**Signed off:** dev, today\n');
  return { record, worktree, base, shipped, workflow: { name: `${PLUGIN}:${WORKFLOW}`, file: shipped } };
}

/** Print the next launch's arguments and record that the shipped workflow started with them. */
export function launched(r: Run): Record<string, any> {
  const printed = args(r.record, '/plugin/scripts');
  r.record.append('workflow-started', { name: `${PLUGIN}:${WORKFLOW}`, args: printed });
  return printed;
}

/** An agent's answer as the hook records it: a check's with the content its worktrees hold as it arrives. */
export function answer(r: Run, launch: Record<string, any>, label: string, agent: string, output: Record<string, unknown> = {}): void {
  const content = label.startsWith('check:') ? { content: contents(r.record.repos()) } : {};
  r.record.append('answer', { agentType: `${PLUGIN}:${agent}`, output: { label, launch: launch.launch, ...output }, ...content });
}

export const take = (r: Run): Ingested => ingest(r.record, r.workflow);

export const STEP = { repo: 'api', module: 'core', agent: 'implementer', step: 'add the total' };

export function planLeg(r: Run): Ingested {
  const launch = launched(r);
  answer(r, launch, 'plan', 'planner', { summary: 'one step', steps: [STEP] });
  return take(r);
}

export interface Reported { severity: string; where: string; what: string }

/**
 * The build leg, whole: the step done, one gate round on a change to `a.rb`, every needed check answered, and the
 * reviewer's findings upheld by the verifier unless `verdicts` says otherwise.
 */
export function buildLeg(r: Run, reported: Reported[] = [], verdicts?: Record<string, unknown>): Ingested {
  const launch = launched(r);
  answer(r, launch, labelOf('implement', { step: 0, agent: 'implementer', repo: 'api' }), 'implementer', { summary: 'done' });
  write(r.worktree, { 'a.rb': 'total = 2\n' });
  const gate = round(r.record);
  answer(r, launch, labelOf('gate', { round: gate.round }), 'gate', { green: gate.green, moved: gate.moved, fixable: gate.problems.length > 0, notNeeded: notNeeded(triageOf(gate)) });
  for (const node of CHECK_NODES) {
    for (const d of dispatches(node, ['api'])) {
      answer(r, launch, labelOf('check', { node, ...d }), d.agent, { findings: d.agent === 'reviewer' ? reported : [], notes: [] });
    }
  }
  const ids = Object.fromEntries(reported.map((_, index) => [placeOf({ node: 'review', agent: 'reviewer', repo: 'api', index }), {}]));
  if (reported.length) answer(r, launch, labelOf('verdict', { pass: 1 }), 'verifier', { verdicts: verdicts ?? ids });
  return take(r);
}

export const FINDING: Reported = { severity: 'high', where: 'a.rb:1', what: 'the total is wrong' };
