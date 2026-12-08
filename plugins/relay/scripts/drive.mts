#!/usr/bin/env node

// The command line of a drive: a roadmap built ticket after ticket, each in a
// run of its own. The session calls it to read the tracker, to start a
// ticket's run, to merge a ticket into its epic's branch and an epic into the
// default branch, and to stop or end; nothing else writes the drive's record,
// and `next` names the one action that is due.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaults } from './item.mts';
import { folderOf } from './resolver.mts';
import { approve, end, estimate, next, resume, run, signals, status, stop, sync, type Deps } from './run/drive.mts';
import { DRIVE_WORKFLOW } from './run/drive-contract.mts';
import { WRITE, postedWrite, printReplan, probeEpic } from './run/drive-audit.mts';
import { args, decisionsBody, designBody, ingest, posted } from './run/drive-design.mts';
import { epicPr, mergeEpic, mergeTicket } from './run/drive-merge.mts';
import { driveView } from './run/drive-view.mts';
import { gh } from './run/forge-write.mts';
import { GitFailure } from './run/git.mts';
import { Refused } from './run/lifecycle.mts';
import { DEFAULT_MAX_FAILURES, PLUGIN } from './run/model.mts';
import { FormatRefused, findDrive, startDrive } from './run/record.mts';

const USAGE = `usage: drive.mts <command> <roadmap> ...
  start <roadmap> [--merge-epics] [--max-tickets N] [--max-failures N] [--decisions <ticket>]
  sync | estimate | next | status | signals <roadmap>
  run <roadmap> <ticket> | approve <roadmap> <ticket> | merge <roadmap> <ticket>
  epic-pr <roadmap> <epic> | merge-epic <roadmap> <epic>
  args <roadmap> design|clarify|decide|review|audit|navigate [<epic>] | ingest <roadmap>
  probe <roadmap> <epic> | replan <roadmap>
  design-body <roadmap> <ticket> | decisions-body <roadmap> | posted <roadmap> <ticket> | posted <roadmap> <write> [<new ticket>]
  stop <roadmap> <why> | resume <roadmap> [<ticket>...] | end <roadmap> <why>
`;

function option(rest: string[], name: string): string | undefined {
  const at = rest.indexOf(name);
  return at < 0 ? undefined : rest[at + 1];
}

/** Where a repository comes from: the origin of a checkout here, else GitHub. */
export function locator(cwd: string, deps: () => Deps['ports']): Deps['locate'] {
  return (repo) => {
    const checkout = folderOf(cwd, repo, deps().forge) ?? undefined;
    if (!checkout) return { url: `https://github.com/${repo}.git` };
    return { url: execFileSync('git', ['-C', checkout, 'remote', 'get-url', 'origin'], { encoding: 'utf-8' }).trim(), checkout };
  };
}

const scripts = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = { name: `${PLUGIN}:${DRIVE_WORKFLOW}`, file: path.resolve(scripts, '..', 'workflows', `${DRIVE_WORKFLOW}.js`) };

export async function main(argv: string[], cwd = process.cwd(), deps?: Deps, workflow = SHIPPED): Promise<number> {
  const [command, roadmap, ...rest] = argv;
  const out = (text: string) => process.stdout.write(`${text}\n`);
  const fail = (text: string, code = 1) => {
    process.stderr.write(`${text}\n`);
    return code;
  };
  if (!command || !roadmap) return fail(USAGE.trimEnd(), 2);
  try {
    const ports = deps?.ports ?? defaults();
    const using: Deps = deps ?? { ports, gh, env: process.env, locate: locator(cwd, () => ports) };
    if (command === 'start') {
      const id = ports.trackers.map((t) => t.parse(roadmap)).find((parsed) => parsed !== null);
      if (!id) return fail(`${roadmap} names no ticket in full: start the drive with its id, such as owner/repo#9`, 2);
      const number = (name: string, fallback: number | null) => {
        const raw = option(rest, name);
        return raw === undefined ? fallback : /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : NaN;
      };
      const maxTickets = number('--max-tickets', null);
      const maxFailures = number('--max-failures', DEFAULT_MAX_FAILURES);
      if (Number.isNaN(maxTickets) || Number.isNaN(maxFailures)) return fail('--max-tickets and --max-failures are whole numbers above 0', 2);
      const decisions = option(rest, '--decisions');
      const drive = startDrive(cwd, id, { mergeEpics: rest.includes('--merge-epics'), maxTickets, maxFailures: maxFailures!, decisions: decisions ?? null });
      out(`Drive ${drive.roadmap} recorded in ${drive.folder}: \`drive.mts sync\` reads the tracker.`);
      return 0;
    }
    const drive = findDrive(cwd, roadmap);
    if (!drive) return fail(`no drive ${roadmap} here: start it first, from the folder the session runs in`, 2);
    const [subject] = rest;
    const needs = () => fail(USAGE.trimEnd(), 2);
    switch (command) {
      case 'sync': {
        const read = await sync(drive, ports);
        out(`Read ${read.epics} epic(s) and ${read.tickets} ticket(s).\n${next(driveView(drive))}`);
        return 0;
      }
      case 'estimate': {
        const e = estimate(driveView(drive));
        out([`${e.tickets} ticket(s) left; dispatches by role, fewest to most:`, ...Object.entries(e.roles).map(([role, [min, max]]) => `- ${role}: ${min} to ${max}`)].join('\n'));
        return 0;
      }
      case 'next':
        out(next(driveView(drive)));
        return 0;
      case 'status':
        out(status(driveView(drive)));
        return 0;
      case 'signals':
        out(JSON.stringify(signals(drive), null, 2));
        return 0;
      case 'run':
        if (!subject) return needs();
        out(await run(drive, subject, using));
        return 0;
      case 'approve':
        if (!subject) return needs();
        approve(drive, subject);
        out(`The live checks of ${subject} are approved as the drive posted them.`);
        return 0;
      case 'merge': {
        if (!subject) return needs();
        const left = mergeTicket(drive, subject);
        out([`${subject} merged into its epic's branch.`, ...left, next(driveView(drive))].join('\n'));
        return 0;
      }
      case 'epic-pr':
        if (!subject) return needs();
        out(epicPr(drive, subject, using).join('\n'));
        return 0;
      case 'merge-epic':
        if (!subject) return needs();
        out(mergeEpic(drive, subject, using).join('\n'));
        return 0;
      case 'args': {
        if (!subject) return needs();
        out(JSON.stringify(await args(drive, subject, rest[1], scripts, using)));
        return 0;
      }
      case 'ingest': {
        const { took, refused } = ingest(drive, workflow);
        out(`took ${took.length}: ${took.join(' ') || 'none'}`);
        if (refused.length) out(`could not take:\n${refused.map((r) => `- ${r}`).join('\n')}`);
        out(next(driveView(drive)));
        return 0;
      }
      case 'design-body':
        if (!subject) return needs();
        out(await designBody(drive, subject, using));
        return 0;
      case 'decisions-body':
        out(decisionsBody(drive, using));
        return 0;
      case 'probe':
        if (!subject) return needs();
        out((await probeEpic(drive, subject, using)).join('\n'));
        out(next(driveView(drive)));
        return 0;
      case 'replan':
        out(printReplan(drive));
        return 0;
      case 'posted':
        if (!subject) return needs();
        if (WRITE.test(subject)) await postedWrite(drive, subject, rest[1], using);
        else await posted(drive, subject, using);
        out(`${subject}'s design is recorded as posted.\n${next(driveView(drive))}`);
        return 0;
      case 'stop':
        stop(drive, rest.join(' '));
        out(`Drive ${drive.roadmap} stopped; \`drive.mts resume\` goes on.`);
        return 0;
      case 'resume':
        resume(drive, rest);
        out(next(driveView(drive)));
        return 0;
      case 'end':
        end(drive, rest.join(' '));
        out(`Drive ${drive.roadmap} ended.`);
        return 0;
    }
  } catch (error) {
    if (error instanceof Refused || error instanceof FormatRefused || error instanceof GitFailure) return fail(error.message);
    throw error;
  }
  return fail(USAGE.trimEnd(), 2);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err: Error) => {
    process.stderr.write(`drive.mts: ${err.message}\n`);
    process.exit(2);
  });
}
