#!/usr/bin/env node

// The command line of a run's record. The session calls it to start a pass,
// to print a launch's arguments, to take a launch's answers, to stop at a
// checkpoint and to close; nothing else writes the record.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlanStep } from './run/answer-contract.mts';
import { notes, stillOpen } from './run/findings.mts';
import { GitFailure, defaultBranch, fetch, head } from './run/git.mts';
import { ingest, type Workflow } from './run/ingest.mts';
import { Refused, approveLive, args, checkpoint, closeProblems, decide, dismiss, next, note, state } from './run/lifecycle.mts';
import { KINDS, PLUGIN, ROUNDS_CAP, WORKFLOW, shellWord, type Kind } from './run/model.mts';
import { publish } from './run/publish.mts';
import { FormatRefused, checkRepoName, find, start, type RunRecord } from './run/record.mts';
import { seal } from './run/seal.mts';
import { status } from './run/status.mts';
import { view } from './run/view.mts';
import { cut } from './run/workspace.mts';

const USAGE = `usage: run-record.mts <command> <key> ...
  start <key> --kind story|bug [--rounds N] [--straight] [--drive <name>]
        [--source <repo>=<checkout>]... [--base <repo>=<branch>]...
  worktrees <key> [--force]
  cloned <key> <repo>=<base commit>...
  args <key> | ingest <key> | seal <key>
  checkpoint <key> plan|findings | note <key> <text> | dismiss <key> <id> <why>
  decide <key> <id> <decision> | approve-live <key> <digest>
  next <key> | state <key> | plan <key> | still-open <key> | notes <key> | status <key>
  publish <key> --title <title> <repo>=<body file>...
  close <key> [<still-open-file>] | abandon <key> <why>
`;

const scripts = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED: Workflow = { name: `${PLUGIN}:${WORKFLOW}`, file: path.resolve(scripts, '..', 'workflows', `${WORKFLOW}.js`) };

function option(rest: string[], name: string): string | undefined {
  const at = rest.indexOf(name);
  return at < 0 ? undefined : rest[at + 1];
}

/** Each `<flag> <left>=<right>` pair of a command's words, or the flag's usage when one is malformed. */
function pairs(rest: string[], flag: string, cwd?: string): Record<string, string> | string {
  const found: Record<string, string> = {};
  for (const [i, word] of rest.entries()) {
    if (word !== flag) continue;
    const pair = /^([^=]+)=(.+)$/.exec(rest[i + 1] ?? '');
    if (!pair) return `${flag} is <repo>=<${flag === '--source' ? 'checkout' : 'branch'}>`;
    found[pair[1]!] = cwd ? path.resolve(cwd, pair[2]!) : pair[2]!;
  }
  return found;
}

const heads = (record: RunRecord) => Object.fromEntries(record.repos().map((repo) => [repo.name, head(repo.worktree)]));

export function main(argv: string[], cwd = process.cwd(), workflow = SHIPPED): number {
  const [command, key, ...rest] = argv;
  const out = (text: string) => process.stdout.write(`${text}\n`);
  const fail = (text: string, code = 1) => {
    process.stderr.write(`${text}\n`);
    return code;
  };
  if (!command || !key) return fail(USAGE.trimEnd(), 2);
  try {
    if (command === 'start') {
      // A reference relative to the folder names another ticket from elsewhere, and its `#` starts a shell comment.
      if (/^#?\d+$|^[^/#\s]+#\d+$/.test(key)) {
        return fail(`${key} names its ticket relative to this folder: start the run with the ticket's id, as \`item.mts resolve\` prints it, such as owner/repo#12`, 2);
      }
      const kind = option(rest, '--kind');
      const rounds = option(rest, '--rounds');
      if (!kind || !(KINDS as readonly string[]).includes(kind)) return fail(`--kind is ${KINDS.join(' or ')}`, 2);
      if (rounds !== undefined && !(Number.isInteger(Number(rounds)) && Number(rounds) >= 0 && Number(rounds) <= ROUNDS_CAP)) {
        return fail(`--rounds is a whole number from 0 to ${ROUNDS_CAP}`, 2);
      }
      const sources = pairs(rest, '--source', cwd);
      const baseBranches = pairs(rest, '--base');
      if (typeof sources === 'string') return fail(sources, 2);
      if (typeof baseBranches === 'string') return fail(baseBranches, 2);
      const drive = option(rest, '--drive');
      if (rest.includes('--drive') && !drive) return fail('--drive is the name of the drive', 2);
      const record = start(cwd, key, { kind: kind as Kind, straight: rest.includes('--straight'), sources, baseBranches, ...(drive ? { drive } : {}), ...(rounds === undefined ? {} : { rounds: Number(rounds) }) });
      out(`Run ${record.key} recorded in ${record.folder}; its worktrees are cut on branch ${record.branch}`);
      return 0;
    }
    // The command line is a person's: a drive's decider is recorded by the drive's ingest alone.
    if (['note', 'dismiss', 'decide', 'approve-live'].includes(command) && rest.some((word) => word === '--by' || word.startsWith('--by='))) {
      return fail('run-record.mts takes no --by: an answer from the command line is the developer\'s', 2);
    }
    const record = find(cwd, key);
    if (!record) return fail(`no run ${key} here: start it first, from the folder the session runs in`, 2);
    switch (command) {
      case 'cloned': {
        const bases = Object.fromEntries(rest.map((pair) => pair.split('=')));
        if (!rest.length || Object.entries(bases).some(([name, base]) => !name || !base)) break;
        Object.keys(bases).forEach(checkRepoName);
        record.append('cloned', { bases });
        out(`${Object.keys(bases).join(', ')} recorded.`);
        return 0;
      }
      case 'worktrees': {
        const sources = Object.entries(record.sources);
        if (!sources.length) return fail(`${record.key} recorded no source: start it with --source <repo>=<checkout> for each repository`, 2);
        if (view(record).repos.length) return fail(`${record.key} has its worktrees already: \`run-record.mts next ${shellWord(record.key)}\` names what is due`);
        const bases: Record<string, string> = {};
        for (const [name, source] of sources) {
          fetch(source);
          const cutAt = cut(source, record.branch, `origin/${record.baseBranches[name] ?? defaultBranch(source)}`, path.join(record.paths.ws, name), rest.includes('--force'));
          bases[name] = cutAt.head;
          out(`${name}: ${cutAt.adopted ? 'adopted' : 'cut'} ${path.join(record.paths.ws, name)} at ${cutAt.head}`);
        }
        record.append('cloned', { bases });
        return 0;
      }
      case 'args':
        out(JSON.stringify(args(record, scripts)));
        return 0;
      case 'ingest': {
        const { took, refused, unfinished } = ingest(record, workflow);
        out(`took ${took.length}: ${took.join(' ') || 'none'}`);
        if (refused.length) out(`could not take:\n${refused.map((r) => `- ${r}`).join('\n')}`);
        if (unfinished.length) out(`not finished: ${unfinished.join(' ')}`);
        out(next(record));
        return 0;
      }
      case 'seal':
        out(JSON.stringify(seal(record)));
        return 0;
      case 'checkpoint':
        if (rest[0] !== 'plan' && rest[0] !== 'findings') break;
        checkpoint(record, rest[0]);
        out(next(record));
        return 0;
      case 'note':
        if (!rest.length) break;
        note(record, rest.join(' '), 'developer');
        out('Noted.');
        return 0;
      case 'dismiss': {
        const [id, ...why] = rest;
        if (!id || !why.length) break;
        dismiss(record, id.toUpperCase(), why.join(' '), 'developer');
        out(`${id.toUpperCase()} dismissed; it stays under Still open.`);
        return 0;
      }
      case 'decide': {
        const [id, ...decision] = rest;
        if (!id || !decision.length) break;
        decide(record, id.toUpperCase(), decision.join(' '), 'developer');
        out(`${id.toUpperCase()} decided; it is the fixer's to fix if a round is left, and stays under Still open until fixed.`);
        return 0;
      }
      case 'approve-live': {
        if (!/^[0-9a-f]{64}$/.test(rest[0] ?? '')) break;
        approveLive(record, rest[0]!);
        out(`The live checks of ${record.key} are approved as they stand: ${rest[0]}.`);
        return 0;
      }
      case 'next':
        out(next(record));
        return 0;
      case 'state':
        out(state(record));
        return 0;
      case 'still-open':
        out(stillOpen(record));
        return 0;
      case 'plan': {
        const plan = view(record).plan;
        if (!plan) return fail(`${record.key} has no plan yet: ${next(record)}`);
        out([plan.summary, ...(plan.why ? [`Why it changed: ${plan.why}`] : []), '', ...(plan.steps as PlanStep[]).map((s, i) => `${i}. ${s.agent} in ${s.repo}${s.module ? `/${s.module}` : ''}: ${s.step}`)].join('\n'));
        return 0;
      }
      case 'status':
        out(status(record));
        return 0;
      case 'publish': {
        const title = option(rest, '--title');
        const at = rest.indexOf('--title');
        const pairs = rest.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
        if (title === undefined || !pairs.length || pairs.some((pair) => !/^[^=]+=.+$/.test(pair))) break;
        const bodies = Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), path.resolve(cwd, pair.slice(pair.indexOf('=') + 1))]));
        for (const p of publish(record, { title, bodies })) out(`${p.repo}: ${p.branch} pushed; ${p.opened ? 'opened' : 'already open'} ${p.url}`);
        return 0;
      }
      case 'notes':
        out(notes(record).join('\n') || 'No notes.');
        return 0;
      case 'close': {
        if (rest[0] && !fs.existsSync(rest[0])) return fail(`${rest[0]} is not a file: pass the pull request's Still open text`);
        const problems = closeProblems(record, rest[0] ? fs.readFileSync(rest[0], 'utf-8') : '', heads(record));
        if (problems.length) return fail(`${record.key} cannot close:\n${problems.map((p) => `- ${p}`).join('\n')}`);
        record.append('closed');
        out(`Run ${record.key} closed.`);
        return 0;
      }
      case 'abandon':
        if (!rest.join(' ').trim()) return fail('abandon needs the reason, or the blocker', 2);
        record.append('abandoned', { why: rest.join(' ') });
        out(`Run ${record.key} abandoned.`);
        return 0;
    }
  } catch (error) {
    if (error instanceof Refused || error instanceof FormatRefused || error instanceof GitFailure) return fail(error.message);
    throw error;
  }
  return fail(USAGE.trimEnd(), 2);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
