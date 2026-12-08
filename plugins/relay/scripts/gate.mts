#!/usr/bin/env node

// The gate: it runs what each repository's contract declares, at the blast
// radius of the change, and writes the result of every round against the
// content it ran on. A step that is red is run again on the base: red there
// too, it is the environment's problem, and no fixer is sent after it. A
// round on the content a green round before it ran on runs nothing again: it
// is that round's result, which moved nothing. A red one runs again, since
// its environment may have been mended.
//
// The round's content is taken again after its steps: a file a step wrote
// that the repository does not ignore moved it, and is a problem naming that
// file, on the content the round leaves, so a proof taken after the round
// holds for it.
//
// The contract is read at the base, so a change cannot edit its own gate.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONTRACT_FILE, STARTER, matches, plan, read, type Contract, type Planned } from './gate/contract.mts';
import { probe } from './live.mts';
import { design } from './resolver.mts';
import { GitFailure, git } from './run/git.mts';
import { changedFiles, contentAt, contents as contentsOf, diffOf } from './run/content.mts';
import { FormatRefused, baseWorktree, find, roundFile, stepLog, type Repo, type RunRecord } from './run/record.mts';
import { holds } from './run/rules/proof.mts';
import { byConvention, notNeeded, triageOf } from './run/rules/triage.mts';
import { sideOf } from './run/rules/fault.mts';
import { gateResult } from './run/view.mts';
import { cutDetached, remove } from './run/workspace.mts';

export interface StepResult { repo: string; step: string; subsystem?: string; command: string; exit: number; seconds: number; log: string }
export interface Round {
  round: number;
  /** Per repository, the content id the round ran on. */
  contents: Record<string, string>;
  /** No step is red, on the change or on its base. */
  green: boolean;
  /** Red on the change and green on the base: the change's to fix. */
  problems: StepResult[];
  /** Red on the base too: nothing a fixer of this change can mend. */
  environment: StepResult[];
  steps: StepResult[];
  /** Whether any worktree's content differs from the round before's, or from its base before the first round. */
  moved: boolean;
  /** The earlier round whose run this one is, when it found the content that round ran on. */
  same?: number;
  /** Per repository, the files the change touches, which decide the checks needed. */
  changed: Record<string, string[]>;
  /** Per repository, the changed files that are tests: those its contract's subsystems name, else by their name. */
  tests: Record<string, string[]>;
}

const TIMEOUT_MINUTES = Number(process.env.RELAY_STEP_TIMEOUT_MINUTES) || 30;

function run(cwd: string, planned: Planned, repo: string, log: string): StepResult {
  const started = Date.now();
  const done = spawnSync(planned.command, { cwd, shell: true, encoding: 'utf-8', timeout: TIMEOUT_MINUTES * 60_000, maxBuffer: 64 * 1024 * 1024 });
  const why = done.error ? `\n${done.error.message}` : '';
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, `$ ${planned.command}\n${done.stdout ?? ''}${done.stderr ?? ''}${why}\n`);
  return {
    repo, step: planned.step, ...(planned.subsystem ? { subsystem: planned.subsystem } : {}), command: planned.command,
    exit: done.status ?? 1, seconds: Math.round((Date.now() - started) / 1000), log,
  };
}

/** The steps up to the first red one, in order: a step after a red one would report the same failure twice. */
function runUntilRed(cwd: string, steps: Planned[], repo: string, logOf: (planned: Planned, i: number) => string): StepResult[] {
  const results: StepResult[] = [];
  for (const [i, planned] of steps.entries()) {
    results.push(run(cwd, planned, repo, logOf(planned, i)));
    if (results.at(-1)!.exit !== 0) break;
  }
  return results;
}

/** Whether the base is red by the same step, or before it: the steps run again in a worktree of the base. */
function redOnBase(record: RunRecord, round: number, repo: Repo, steps: Planned[]): boolean {
  const worktree = baseWorktree(record.folder, round, repo.name);
  cutDetached(repo.worktree, worktree, repo.base);
  try {
    return runUntilRed(worktree, steps, repo.name, (planned, i) => stepLog(record.folder, round, `${repo.name}.base.${i}-${planned.step}`)).at(-1)!.exit !== 0;
  } finally {
    remove(worktree, true);
  }
}

function contractAt(repo: Repo): ReturnType<typeof read> {
  try {
    return read(git(repo.worktree, ['show', `${repo.base}:${CONTRACT_FILE}`]));
  } catch (error) {
    if (!(error instanceof GitFailure)) throw error;
    return { contract: null, problems: [`${repo.name} has no ${CONTRACT_FILE} at its base`] };
  }
}

/** The changed files that are tests: those the contract's subsystems name, or, when it names none, by convention. */
function testsOf(contract: Contract | null, changed: string[]): string[] {
  const globs = contract?.subsystems.flatMap((s) => s.tests ?? []) ?? [];
  return changed.filter((file) => (globs.length ? globs.some((glob) => matches(glob, file)) : byConvention(file)));
}

/** The result of a round, written where the record reads it, and the fact that it ran. */
function written(record: RunRecord, result: Round): Round {
  fs.mkdirSync(record.paths.gate, { recursive: true });
  fs.writeFileSync(roundFile(record.folder, result.round), `${JSON.stringify(result, null, 2)}\n`);
  record.append('gate-ran', { round: result.round, green: result.green, contents: result.contents });
  return result;
}

/** One gate round over every repository of the run, on each worktree's content as it stands: run, classify, and write the result. */
export function round(record: RunRecord): Round {
  const number = record.roundsEver() + 1;
  const contents = contentsOf(record.repos());
  const before = record.last('gate-ran');
  const ran = before && gateResult(record, before.round);
  if (ran?.green && holds(ran.contents, contents)) {
    return written(record, { ...(ran as Round), round: number, moved: false, same: ran.same ?? ran.round });
  }
  const moved = !holds(ran?.contents ?? Object.fromEntries(record.repos().map((repo) => [repo.name, contentAt(repo.worktree, repo.base)])), contents);
  const result: Round = { round: number, contents, green: true, problems: [], environment: [], steps: [], moved, changed: {}, tests: {} };
  for (const repo of record.repos()) {
    const { contract, problems } = contractAt(repo);
    const changed = changedFiles(repo.worktree, repo.base, contents[repo.name]!);
    result.changed[repo.name] = changed;
    result.tests[repo.name] = testsOf(contract, changed);
    if (!contract) {
      result[sideOf({ contract: false })].push({ repo: repo.name, step: 'contract', command: CONTRACT_FILE, exit: 1, seconds: 0, log: problems.join('; ') });
      continue;
    }
    const steps = plan(contract, changed);
    const ran = runUntilRed(repo.worktree, steps, repo.name, (planned, i) => stepLog(record.folder, number, `${repo.name}.${i}-${planned.step}`));
    result.steps.push(...ran);
    const red = ran.at(-1);
    if (!red || red.exit === 0) continue;
    result[sideOf({ contract: true, onBase: () => redOnBase(record, number, repo, steps.slice(0, ran.length)) })].push(red);
  }
  result.contents = contentsOf(record.repos());
  for (const repo of record.repos()) {
    if (holds({ [repo.name]: contents[repo.name]! }, { [repo.name]: result.contents[repo.name]! })) continue;
    const files = diffOf(repo.worktree, contents[repo.name]!, result.contents[repo.name]!, true).split('\n').filter(Boolean);
    const log = stepLog(record.folder, number, `${repo.name}.wrote`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, `The gate's steps wrote files ${repo.name} does not ignore, so its content moved under the round:\n${files.map((f) => `- ${f}`).join('\n')}\n`
      + 'Ignore each in the repository\'s .gitignore, or make it part of the change, then run the round again.\n');
    result[sideOf({ wrote: true })].push({ repo: repo.name, step: 'wrote', command: files.join(' '), exit: 1, seconds: 0, log });
  }
  result.green = !result.problems.length && !result.environment.length;
  return written(record, result);
}

/** Every problem of each checkout's contract, as it stands in the checkout. */
export function preflight(checkouts: string[]): { checkout: string; problems: string[]; starter: boolean }[] {
  return checkouts.map((checkout) => {
    const file = path.join(checkout, CONTRACT_FILE);
    if (!fs.existsSync(file)) return { checkout, problems: [`no ${CONTRACT_FILE}: the gate has nothing to run`], starter: true };
    return { checkout, problems: read(fs.readFileSync(file, 'utf-8')).problems, starter: false };
  });
}

const USAGE = 'usage: gate.mts preflight [--brief <file>] <checkout>... | round <key> | starter\n';

export function main(argv: string[], cwd = process.cwd()): number {
  const [command, ...rest] = argv;
  const out = (text: string) => process.stdout.write(`${text}\n`);
  if (command === 'starter') {
    process.stdout.write(STARTER);
    return 0;
  }
  if (command === 'preflight' && rest.length) {
    const at = rest.indexOf('--brief');
    const brief = at < 0 ? undefined : rest.splice(at, 2)[1];
    if ((at >= 0 && !brief) || !rest.length) {
      process.stderr.write(USAGE);
      return 2;
    }
    const checkouts = rest.map((checkout) => path.resolve(cwd, checkout));
    const results = preflight(checkouts);
    const lines = brief ? design(fs.readFileSync(path.resolve(cwd, brief), 'utf-8')).live : [];
    const live = probe(checkouts, lines);
    const failed = results.filter((r) => r.problems.length);
    for (const r of failed) out(`${r.checkout}:\n${r.problems.map((p) => `- ${p}`).join('\n')}`);
    if (live.problems.length) out(`live checks:\n${live.problems.map((p) => `- ${p}`).join('\n')}`);
    if (live.notices.length) out(`not needed by this ticket:\n${live.notices.map((p) => `- ${p}`).join('\n')}`);
    if (failed.some((r) => r.starter)) out(`\nA ${CONTRACT_FILE} to start from, for the repository's root:\n${STARTER}`);
    if (!failed.length && !live.problems.length) out('Every contract can be run.');
    return failed.length || live.problems.length ? 1 : 0;
  }
  if (command === 'round' && rest[0]) {
    try {
      const record = find(cwd, rest[0]);
      if (!record) {
        process.stderr.write(`no run ${rest[0]} here\n`);
        return 2;
      }
      const result = round(record);
      const { round: number, green, problems, environment, moved } = result;
      out(JSON.stringify({ round: number, green, moved, notNeeded: notNeeded(triageOf(result)), problems: problems.map(brief), environment: environment.map(brief) }));
      return 0;
    } catch (error) {
      if (!(error instanceof GitFailure) && !(error instanceof FormatRefused)) throw error;
      process.stderr.write(`the round cannot run: ${error.message}\n`);
      return 1;
    }
  }
  process.stderr.write(USAGE);
  return 2;
}

const brief = (s: StepResult) => ({ repo: s.repo, step: s.step, ...(s.subsystem ? { subsystem: s.subsystem } : {}), exit: s.exit, log: s.log });

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
