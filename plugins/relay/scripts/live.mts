#!/usr/bin/env node

// The live seam: it runs one live line of a ticket's design against the target
// its role names, and records its exit codes and output against the content
// of the worktrees it ran in, as the gate records a round. Nothing else makes
// a live run, so a line counts only through here.
//
//   node live.mts run <key> <line>       run a line, record the run, print where it stands
//
// A role is declared in a repository's `relay.json`, read at the run's base so a
// change cannot edit it: whether a check may write to it, and the variable
// that names its target. `relay.local.json`, which is never committed, supplies
// targets only. A write line on a read-only role is refused before anything
// runs, and a line that cannot run at all is red by its environment, which no
// fixer can mend.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONTRACT_FILE, read, type LiveContract, type LiveRole } from './gate/contract.mts';
import { contents } from './run/content.mts';
import { GitFailure, git } from './run/git.mts';
import { Refused } from './run/lifecycle.mts';
import { cutDetached, remove } from './run/workspace.mts';
import { design } from './resolver.mts';
import { FormatRefused, find, liveFile, type Repo, type RunRecord } from './run/record.mts';
import { accessRefusal, lineState, type Fault, type LineState, type LiveLine, type LiveRun } from './run/rules/live.mts';
import { view } from './run/view.mts';

export const LOCAL_FILE = 'relay.local.json';
const TIMEOUT_MINUTES = Number(process.env.RELAY_STEP_TIMEOUT_MINUTES) || 30;

interface LocalProblem { role?: string; text: string }

/** The targets `relay.local.json` supplies, from a source checkout only: a change's own worktree can commit its own copy, so with no source a role has no target. A file that sets anything else, a role's access above all, is refused whole. */
export function readLocal(dir: string | undefined): { targets: Record<string, string>; problems: LocalProblem[] } {
  if (dir === undefined) return { targets: {}, problems: [] };
  const file = path.join(dir, LOCAL_FILE);
  if (!fs.existsSync(file)) return { targets: {}, problems: [] };
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (error: any) {
    return { targets: {}, problems: [{ text: `${LOCAL_FILE} is not JSON: ${error.message}` }] };
  }
  const object = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!object(raw)) return { targets: {}, problems: [{ text: `${LOCAL_FILE} is not an object` }] };
  const sets = (role: string): LocalProblem => ({ role, text: `${LOCAL_FILE} sets ${role}'s access: it supplies targets only, and access is declared in ${CONTRACT_FILE} at the base` });
  const problems: LocalProblem[] = [];
  const targets: Record<string, string> = {};
  for (const key of Object.keys(raw).filter((k) => k !== 'targets')) {
    const roles = key === 'roles' || key === 'live' ? Object.keys(object(raw[key]?.roles) ? raw[key].roles : object(raw[key]) ? raw[key] : {}) : [];
    if (roles.length) problems.push(...roles.map(sets));
    else problems.push({ text: `${LOCAL_FILE} supplies targets only, not ${key}` });
  }
  for (const [role, target] of Object.entries(object(raw.targets) ? raw.targets : {})) {
    if (typeof target === 'string' && target) targets[role] = target;
    else problems.push(object(target) && 'access' in target ? sets(role) : { role, text: `${LOCAL_FILE}: the target of ${role} is not a text` });
  }
  return problems.length ? { targets: {}, problems } : { targets, problems };
}

/** The target a role names on this machine: its variable's value, else the local file's. */
export const targetOf = (role: string, declared: LiveRole, targets: Record<string, string>, env: NodeJS.ProcessEnv): string | undefined =>
  (declared.variable ? env[declared.variable] : undefined) || targets[role];

/** A command's tools: its first word, skipping assignments. A shell finds the rest. */
const toolOf = (command: string): string | undefined => command.trim().split(/\s+/).find((word) => !/^\w+=/.test(word));

const installed = (tool: string): boolean => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', tool]).status === 0;

export interface Executed { command: string; exit: number; stdout: string; stderr: string }

function execute(command: string, cwd: string, env: NodeJS.ProcessEnv): Executed {
  const done = spawnSync(command, { cwd, env, shell: true, encoding: 'utf-8', timeout: TIMEOUT_MINUTES * 60_000, maxBuffer: 64 * 1024 * 1024 });
  return { command, exit: done.status ?? 1, stdout: done.stdout ?? '', stderr: `${done.stderr ?? ''}${done.error ? `\n${done.error.message}` : ''}` };
}

/** The environment a line's commands run in: the machine's, plus the role, target and line they act on. */
const lineEnvironment = (env: NodeJS.ProcessEnv, line: LiveLine, target: string): NodeJS.ProcessEnv =>
  ({ ...env, RELAY_LIVE_ROLE: line.role, RELAY_LIVE_TARGET: target, RELAY_LIVE_LINE: line.id });

/** A repository a line may run in: where its commands run, and where its contract is read at its base. */
export interface Site { name: string; dir: string; base: string; contractFrom: string }

const liveAt = (site: Site): LiveContract | undefined => {
  try {
    return read(git(site.contractFrom, ['show', `${site.base}:${CONTRACT_FILE}`])).contract?.live;
  } catch (error) {
    if (error instanceof GitFailure) return undefined;
    throw error;
  }
};

export interface Made { n: number; line: string; state: LineState; exit: number | null; fault?: Fault }

/** What running a line made: the run, and every command's own output. */
export interface Executing { run: LiveRun; steps: Executed[] }

/**
 * Run a line in the sites given, against the target its role names. `targets` says where a repository's local targets
 * are read from: a run of a drive names none, so its targets come from the roles' variables alone. A run that could
 * not be made comes back as a fault.
 */
export function execution(line: LiveLine, sites: Site[], targets: (repo: string) => string | undefined, env: NodeJS.ProcessEnv): Executing {
  const steps: Executed[] = [];
  let fault: Fault | undefined;
  const fail = (kind: Fault['kind'], detail: string) => void (fault ??= { kind, detail });

  const home = sites.map((site) => ({ site, live: liveAt(site) })).find((r) => r.live?.roles[line.role]);
  if (!home) fail('no-role', `${line.id} names the role ${line.role}, which no repository's ${CONTRACT_FILE} declares at its base`);
  else {
    const declared = home.live!.roles[line.role]!;
    const refusal = accessRefusal(line, declared.access);
    if (refusal) fail('refused', refusal);
    const local = readLocal(targets(home.site.name));
    const target = targetOf(line.role, declared, local.targets, env);
    const missing = line.run.map(toolOf).find((tool) => tool !== undefined && !installed(tool));
    if (!fault && !target) {
      const why = local.problems.find((p) => p.role === line.role || p.role === undefined)?.text;
      fail('no-target', `${line.role} has no target on this machine: set ${declared.variable ?? 'its variable'} or add it under targets in ${LOCAL_FILE}${why ? ` (${why})` : ''}`);
    }
    if (!fault && missing) fail('tool-missing', `${line.id} needs ${missing}, which is not installed`);
    const isolated = line.environment === 'isolated';
    if (!fault && isolated && !home.live!.environment) fail('environment-missing', `${line.id} runs in an isolated environment, and ${CONTRACT_FILE} declares none at its base`);
    if (!fault) {
      const where = lineEnvironment(env, line, target!);
      const cwd = home.site.dir;
      if (isolated) {
        const setup = execute(home.live!.environment!.setup, cwd, where);
        steps.push({ ...setup, command: `setup: ${setup.command}` });
        if (setup.exit !== 0) fail('setup-failed', `the setup of ${line.id}'s environment exited ${setup.exit}`);
      }
      if (!fault) {
        for (const [i, command] of line.run.entries()) {
          steps.push(execute(command, cwd, where));
          if (steps.at(-1)!.exit !== 0 && i < line.run.length - 1) break;
        }
      }
      if (isolated) {
        const teardown = execute(home.live!.environment!.teardown, cwd, where);
        steps.push({ ...teardown, command: `teardown: ${teardown.command}` });
        if (teardown.exit !== 0) fail('teardown-failed', `the teardown of ${line.id}'s environment exited ${teardown.exit}`);
      }
    }
  }

  const ran = steps.filter((s) => !/^(setup|teardown): /.test(s.command));
  return { run: { exits: ran.map((s) => s.exit), stdout: ran.at(-1)?.stdout ?? '', ...(fault ? { fault } : {}) }, steps };
}

/** The sites of a run: its worktrees, each contract read from its own worktree at the run's base. */
const sitesOf = (repos: Repo[]): Site[] => repos.map((repo) => ({ name: repo.name, dir: repo.worktree, base: repo.base, contractFrom: repo.worktree }));

/** Run a line, record the run on the content it ran on, and say where it stands. A run that could not be made is recorded too, as a fault. */
export function runLine(record: RunRecord, id: string, env: NodeJS.ProcessEnv = process.env): Made {
  const v = view(record);
  const line = v.live.lines.find((l) => l.id === id);
  if (!line) throw new Refused(`${record.key} has no live line ${id}: ${v.live.lines.map((l) => l.id).join(', ') || 'its design states none'}`);
  const on = contents(v.repos);
  const n = record.liveRunsEver() + 1;
  const { run, steps } = execution(line, sitesOf(v.repos), (repo) => (record.drive === null ? record.sources[repo] : undefined), env);
  fs.mkdirSync(record.paths.gate, { recursive: true });
  fs.writeFileSync(liveFile(record.folder, n), `${JSON.stringify({ n, line: line.id, contents: on, ...run, steps }, null, 2)}\n`);
  record.append('live-ran', { n, line: line.id, contents: on });
  return { n, line: line.id, state: lineState(line, run, on, on), exit: run.exits.at(-1) ?? null, ...(run.fault ? { fault: run.fault } : {}) };
}

/**
 * What a ticket's live lines need on this machine: each role they name resolves, each environment they use sets up and
 * tears down, each tool is installed, and no line writes to a read-only role. A role the lines do not name that has no
 * target is only said, never a failure.
 */
export function probe(checkouts: string[], lines: LiveLine[], env: NodeJS.ProcessEnv = process.env): { problems: string[]; notices: string[] } {
  const declared = checkouts.flatMap((checkout) => {
    const file = path.join(checkout, CONTRACT_FILE);
    const live = fs.existsSync(file) ? read(fs.readFileSync(file, 'utf-8')).contract?.live : undefined;
    return live ? [{ checkout, live, local: readLocal(checkout) }] : [];
  });
  return probeDeclared(declared, lines, env);
}

/** A repository's live contract and the folder its environment's setup and teardown run in, with the targets its local file supplies. */
interface Declared { checkout: string; live: LiveContract; local: ReturnType<typeof readLocal> }

/** A repository a drive probes: its bare clone, and the commit or ref its `relay.json` is read at. */
export interface ProbeSite { clone: string; ref: string }

/**
 * The same probe, for a drive's lines before any worktree exists: each `relay.json` is read through git from the
 * bare clone at its ref, the targets come from the roles' variables alone, and an isolated line's setup and teardown
 * run in a detached worktree of that ref, made for the probe and taken away after it.
 */
export function probeAt(sites: ProbeSite[], lines: LiveLine[], env: NodeJS.ProcessEnv = process.env): { problems: string[]; notices: string[] } {
  const made: { clone: string; dir: string }[] = [];
  try {
    const declared = sites.flatMap((site) => {
      let live: LiveContract | undefined;
      try {
        live = read(git(site.clone, ['show', `${site.ref}:${CONTRACT_FILE}`])).contract?.live;
      } catch (error) {
        if (!(error instanceof GitFailure)) throw error;
      }
      if (!live) return [];
      let dir = site.clone;
      if (lines.some((l) => l.environment === 'isolated')) {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-probe-'));
        cutDetached(site.clone, dir, site.ref);
        made.push({ clone: site.clone, dir });
      }
      return [{ checkout: dir, live, local: readLocal(undefined) }];
    });
    return probeDeclared(declared, lines, env);
  } finally {
    for (const m of made) remove(m.dir, true);
  }
}

function probeDeclared(declared: Declared[], lines: LiveLine[], env: NodeJS.ProcessEnv): { problems: string[]; notices: string[] } {
  const problems: string[] = [];
  const notices: string[] = [];
  const named = new Set(lines.map((l) => l.role));
  for (const { live, local } of declared) {
    for (const [role, role_] of Object.entries(live.roles)) {
      const own = local.problems.filter((p) => p.role === role).map((p) => p.text);
      const text = [...own, ...(targetOf(role, role_, local.targets, env) ? [] : [`live role ${role} has no target on this machine: set ${role_.variable ?? 'its variable'} or add it under targets in ${LOCAL_FILE}`])];
      (named.has(role) ? problems : notices).push(...text);
    }
    if (lines.length) problems.push(...local.problems.filter((p) => p.role === undefined).map((p) => p.text));
  }
  for (const line of lines) {
    const home = declared.find((d) => d.live.roles[line.role]);
    if (!home) {
      problems.push(`${line.id} names the role ${line.role}, which no relay.json declares`);
      continue;
    }
    const refusal = accessRefusal(line, home.live.roles[line.role]!.access);
    if (refusal) problems.push(refusal);
    for (const tool of line.run.map(toolOf)) if (tool !== undefined && !installed(tool)) problems.push(`${line.id} needs ${tool}, which is not installed`);
  }
  for (const line of lines.filter((l) => l.environment === 'isolated')) {
    const home = declared.find((d) => d.live.roles[line.role]);
    if (!home) continue;
    const environment = home.live.environment;
    if (!environment) {
      problems.push(`${line.id} runs in an isolated environment, and no relay.json declares one`);
      continue;
    }
    const target = targetOf(line.role, home.live.roles[line.role]!, home.local.targets, env);
    if (!target) continue;
    for (const [name, command] of [['setup', environment.setup], ['teardown', environment.teardown]] as const) {
      const done = execute(command, home.checkout, lineEnvironment(env, line, target));
      if (done.exit !== 0) problems.push(`the ${name} of ${line.id}'s live environment exited ${done.exit}`);
    }
  }
  return { problems, notices };
}

const USAGE = 'usage: live.mts run <key> <line> | probe <clone> <ref> <brief>\n';

export function main(argv: string[], cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): number {
  const [command, key, id] = argv;
  if (command === 'probe' && key && id && argv[3]) {
    try {
      const lines = design(fs.readFileSync(path.resolve(cwd, argv[3]), 'utf-8')).live;
      const { problems, notices } = probeAt([{ clone: path.resolve(cwd, key), ref: id }], lines, env);
      process.stdout.write(`${JSON.stringify({ lines: lines.map((l) => l.id), ok: problems.length === 0, problems, notices })}\n`);
      return problems.length ? 1 : 0;
    } catch (error) {
      if (!(error instanceof GitFailure)) throw error;
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
  }
  if (command !== 'run' || !key || !id) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const record = find(cwd, key);
    if (!record) {
      process.stderr.write(`no run ${key} here\n`);
      return 2;
    }
    process.stdout.write(`${JSON.stringify(runLine(record, id, env))}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof Refused) && !(error instanceof GitFailure) && !(error instanceof FormatRefused)) throw error;
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
