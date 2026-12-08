// What a live check is, and when it counts. A live line is a command run
// against a declared target, with an oracle over what it printed; the
// record holds only the run that was made, and everything else is read here:
//
//   none          no run on what the gate last ran on: the line has not been
//                 checked on this code, whatever anyone says of it
//   green         a run on it whose output matches the oracle
//   red           a run on it whose output does not
//   environment   a run that could not be made: a role with no target, a tool
//                 missing, a setup or teardown failing, a write on a read-only
//                 role. No change can fix it, so no fixer is sent
//
// What a line ran on is, per repository, the content id of a run's worktree,
// or the commit of an epic's head when a drive runs it again there.
//
// A line runs only as a person approved it: the approval is the digest of the
// parsed lines, so a change to any command, its order, its role or its access
// is a line nobody approved.
//
// The workflow reads no file and takes none of this: the record and the
// workflow's hooks ask it. It imports only the hash.
import crypto from 'node:crypto';
import { sameContent } from './proof.mts';

export type Access = 'read' | 'write';

/** One live check of a design, as the `### Live checks` section states it. */
export interface LiveLine {
  /** `L<n>`, by the check's place in the section. */
  id: string;
  title: string;
  role: string;
  environment: 'isolated' | 'shared';
  access: Access;
  /** Commands in order; the oracle judges the last. */
  run: string[];
  expect: { exit: number; stdout: string };
}

const approvable = (line: LiveLine) => ({ id: line.id, role: line.role, environment: line.environment, access: line.access, run: line.run, expect: line.expect });

/** The SHA-256 of the lines' canonical JSON, a title apart: what an approver reads is what a run executes. */
export const liveDigest = (lines: LiveLine[]): string => crypto.createHash('sha256').update(JSON.stringify(lines.map(approvable))).digest('hex');

/** One digest per line, to name the lines that differ from what was approved. */
export const lineDigests = (lines: LiveLine[]): Record<string, string> => Object.fromEntries(lines.map((line) => [line.id, liveDigest([line])]));

/** Why a run could not be made, which no fixer can mend. */
export interface Fault { kind: 'no-role' | 'refused' | 'no-target' | 'tool-missing' | 'environment-missing' | 'setup-failed' | 'teardown-failed'; detail: string }

/** A run as `live.mts` recorded it. `exits` holds one code per command that ran, `stdout` the last command's. */
export interface LiveRun { exits: number[]; stdout: string; fault?: Fault }

export type LineState = 'none' | 'green' | 'red' | 'environment';

/** Whether the run's output is what the line expects: every command before the last exited 0, the last exited as expected, and its stdout matches. */
export function matchesOracle(line: Pick<LiveLine, 'run' | 'expect'>, run: Pick<LiveRun, 'exits' | 'stdout'>): boolean {
  const { exits } = run;
  return exits.length === line.run.length
    && exits.slice(0, -1).every((code) => code === 0)
    && exits.at(-1) === line.expect.exit
    && new RegExp(line.expect.stdout).test(run.stdout);
}

/** Where a line stands: only a run made on `now`, what the gate last ran on, counts, and only its output decides. */
export function lineState(line: Pick<LiveLine, 'run' | 'expect'>, run: LiveRun | null, ranOn: Record<string, string> | null, now: Record<string, string> | null): LineState {
  if (!run || !ranOn || !now || !sameContent(ranOn, now)) return 'none';
  if (run.fault) return 'environment';
  return matchesOracle(line, run) ? 'green' : 'red';
}

/** Why a write line may not run on this role, or null. A role is writable only as its contract at the base says. */
export const accessRefusal = (line: Pick<LiveLine, 'id' | 'role' | 'access'>, roleAccess: Access): string | null =>
  line.access === 'write' && roleAccess === 'read'
    ? `${line.id} writes to ${line.role}, which relay.json declares read-only at the base: nothing was run`
    : null;

/** What a red line says, for the finding a fixer is handed and the pull request publishes: never what the target printed, only where that is kept. */
export function describeRed(line: LiveLine, run: LiveRun, n: number): string {
  const got = run.exits.length === line.run.length ? `exit ${run.exits.at(-1)}` : `exit ${run.exits.at(-1)} before the last command`;
  return `${line.title}: expected exit ${line.expect.exit} with stdout matching /${line.expect.stdout}/, got ${got}; the run is in live.${n}.json`;
}
