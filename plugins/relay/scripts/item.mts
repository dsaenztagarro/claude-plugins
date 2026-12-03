#!/usr/bin/env node

// What a skill takes from the user, checked before anything starts. An item
// is what the user names: an issue or a pull request, by key, reference or
// URL. Only a ticket resolves, and from there on the run calls it one; a pull
// request is refused with the tickets it closes.
//
//   node item.mts resolve --for build|design|drive <arg> [--brief <file>] [--drive <roadmap>]
//   node item.mts check <owner/repo>...
//   node item.mts from-branch <branch>
//   node item.mts live --brief <file>
//
// Every command runs from the session's folder. Prints the result, or the
// reason on stderr and exit 2. The logic is resolver.mts; this file only wires
// the adapters a session uses by default.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { github } from './github.mts';
import { fromEnv, jira } from './jira.mts';
import { check, design, forms, fromBranch, resolve, type Ports, type Purpose, type UnderDrive } from './resolver.mts';
import { liveBody } from './run/drive.mts';
import { driveView } from './run/drive-view.mts';
import { findDrive, type DriveRecord } from './run/record.mts';
import { liveDigest } from './run/rules/live.mts';

export function defaults(): Ports {
  const forge = github();
  return { trackers: [forge, jira(fromEnv())], forge };
}

const USAGE = 'usage: item.mts resolve --for build|design|drive <arg> [--brief <file>] [--drive <roadmap>] | check <owner/repo>... | from-branch <branch> | live --brief <file>\n';

/** The drive a build was told it runs under, as the record shows it; one that is not here is no drive. */
function driveOf(cwd: string, roadmap: string): UnderDrive & { record: DriveRecord } {
  const found = findDrive(cwd, roadmap);
  if (!found) throw new Error(`no drive ${roadmap} here: a drive's ticket is built from the folder the drive runs in`);
  const v = driveView(found);
  return {
    record: found, roadmap, open: v.ended === null, building: v.tickets.filter((t) => t.state === 'building').map((t) => t.id) };
}

export async function main(argv: string[], cwd = process.cwd(), ports: Ports = defaults()): Promise<number> {
  const [command, ...args] = argv;
  const out = (value: unknown) => process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
  const usage = (more = '') => {
    process.stderr.write(`${USAGE}${more}`);
    return 2;
  };
  if (command === 'resolve') {
    const purpose = args[0] === '--for' ? args.splice(0, 2)[1] : undefined;
    const at = args.indexOf('--brief');
    const brief = at < 0 ? undefined : args.splice(at, 2)[1];
    const under = args.indexOf('--drive');
    const roadmap = under < 0 ? undefined : args.splice(under, 2)[1];
    if (!args[0] || !['build', 'design', 'drive'].includes(purpose ?? '') || (at >= 0 && !brief) || (under >= 0 && !roadmap)) return usage(`${forms(ports)}\n`);
    const beneath = roadmap === undefined ? undefined : driveOf(cwd, roadmap);
    const { body, ...item } = await resolve(args[0], { cwd, ...ports, for: purpose as Purpose, drive: beneath });
    if (beneath && await liveBody(beneath.record, item.id, { ports }) !== body) throw new Error(`${item.id} changed while it was read: nothing is built from a body that was not judged`);
    if (brief) fs.writeFileSync(brief, body);
    out(item);
  } else if (command === 'check' && args.length) check(cwd, args, ports.forge);
  else if (command === 'live' && args[0] === '--brief' && args[1]) {
    const { live } = design(fs.readFileSync(args[1], 'utf-8'));
    for (const line of live) {
      out(`${line.id} ${line.title}: role ${line.role}, ${line.environment}, access ${line.access}`);
      line.run.forEach((command) => out(`  run: ${command}`));
    }
    out(live.length ? `digest: ${liveDigest(live)}` : 'no live checks: nothing to approve');
  } else if (command === 'from-branch' && args[0]) out(fromBranch(args[0], ports.trackers));
  else return usage();
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err: Error) => {
    process.stderr.write(`item.mts: ${err.message}\n`);
    process.exit(2);
  });
}
