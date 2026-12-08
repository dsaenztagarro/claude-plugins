#!/usr/bin/env node

// The command line of a run's record. The session calls it to start a pass,
// to print a launch's arguments, to take a launch's answers, to stop at a
// checkpoint and to close; nothing else writes the record.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlanStep } from './run/answer-contract.mts';
import { notes, stillOpen } from './run/findings.mts';
import { contents, diffOf } from './run/content.mts';
import { GitFailure, defaultBranch, fetch, hooksOf, originOf } from './run/git.mts';
import { ingest, type Workflow } from './run/ingest.mts';
import { Refused, approveLive, args, checkpoint, closeProblems, decide, dismiss, next, note, state } from './run/lifecycle.mts';
import { KINDS, PLUGIN, ROUNDS_CAP, WORKFLOW, shellWord, type Kind } from './run/model.mts';
import { publish } from './run/publish.mts';
import { FormatRefused, find, start, type Cut } from './run/record.mts';
import { status } from './run/status.mts';
import { view } from './run/view.mts';
import { cut, keepWork, restoreCommand } from './run/workspace.mts';

const USAGE = `usage: run-record.mts <command> <key> ...
  start <key> --kind story|bug [--rounds N] [--straight] [--drive <name>]
        [--source <repo>=<checkout>]... [--base <repo>=<branch>]...
  worktrees <key> [--force]
  args <key> | ingest <key>
  checkpoint <key> plan|findings | note <key> <text> | dismiss <key> <id> <why>
  decide <key> <id> <decision> | approve-live <key> <digest>
  next <key> | state <key> | plan <key> | still-open <key> | notes <key> | status <key>
  diff <key> [<repo>] [--name-only]
  publish <key> --title <title> --summary <summary>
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
      case 'worktrees': {
        const sources = Object.entries(record.sources);
        if (!sources.length) return fail(`${record.key} recorded no source: start it with --source <repo>=<checkout> for each repository`, 2);
        if (view(record).repos.length) return fail(`${record.key} has its worktrees already: \`run-record.mts next ${shellWord(record.key)}\` names what is due`);
        const bases: Record<string, string> = {};
        const cuts: Record<string, Cut> = {};
        for (const [name, source] of sources) {
          fetch(source);
          const worktree = path.join(record.paths.ws, name);
          const earlier = record.earlierPass();
          const base = earlier.findLast((e) => e.event === 'cloned')?.bases?.[name];
          const wrote = earlier.filter((e) => e.event === 'committed' && e.repo === name).map((e) => ({ commit: e.commit as string, content: e.content as string }));
          const kept = base ? keepWork(source, worktree, record.branch, base, wrote, `refs/relay/kept/${record.slug}/pass-${record.passes() - 1}/${name}`, `relay: what pass ${record.passes() - 1} of ${record.key} left in ${name}`) : null;
          if (kept) record.append('kept', { repo: name, ...kept, worktree, source });
          const cutAt = cut(source, record.branch, `origin/${record.baseBranches[name] ?? defaultBranch(source)}`, worktree, rest.includes('--force'), kept);
          if (kept) out(`${name}: the earlier pass's work is kept under ${kept.ref}; \`${restoreCommand(source, kept.ref)}\` restores its files`);
          bases[name] = cutAt.head;
          cuts[name] = { origin: originOf(worktree), hooks: hooksOf(worktree) };
          out(`${name}: ${cutAt.adopted ? 'adopted' : 'cut'} ${worktree} at ${cutAt.head}`);
        }
        record.append('cloned', { bases, cuts });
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
        const summary = option(rest, '--summary');
        if (title === undefined || summary === undefined || rest.length !== 4) break;
        for (const p of publish(record, { title, summary })) out(`${p.repo}: ${p.commit} pushed to ${p.branch}; ${p.opened ? 'opened' : 'already open'} ${p.url}`);
        return 0;
      }
      case 'diff': {
        const nameOnly = rest.includes('--name-only');
        const named = rest.filter((word) => word !== '--name-only');
        const repos = record.repos().filter((repo) => !named.length || named.includes(repo.name));
        if (named.length > 1 || (named.length && !repos.length)) break;
        for (const repo of repos) out(`${repos.length > 1 ? `# ${repo.name}\n` : ''}${diffOf(repo.worktree, repo.base, contents([repo])[repo.name]!, nameOnly)}`);
        return 0;
      }
      case 'notes':
        out(notes(record).join('\n') || 'No notes.');
        return 0;
      case 'close': {
        if (rest[0] && !fs.existsSync(rest[0])) return fail(`${rest[0]} is not a file: pass the pull request's Still open text`);
        const problems = closeProblems(record, rest[0] ? fs.readFileSync(rest[0], 'utf-8') : '', contents(record.repos()));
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
