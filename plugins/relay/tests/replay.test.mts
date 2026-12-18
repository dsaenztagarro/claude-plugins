// Recorded runs, replayed. Each folder under tests/recorded/ holds the record
// of a run, or of a drive and its runs, as the plugin's own scripts, hooks and
// workflow left it (tests/recorded/record.mts made them, with every machine
// path replaced). The record says where a run stands by running the
// workflow's flow over the answers it holds, so a change to the flow's order,
// to a rule it asks or to how an answer stands changes what an old record
// derives. Contract: what each record derives — its nodes, findings, rounds,
// next step, status and pull request description — is its pinned copy, which
// changes only through `npm --prefix dev run test:update`. Without it, a
// change to the order would pass every test written for the new order and
// strand every run recorded under the old one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { status as driveStatus, next as driveNext } from '../scripts/run/drive.mts';
import { driveView } from '../scripts/run/drive-view.mts';
import { next } from '../scripts/run/lifecycle.mts';
import { description } from '../scripts/run/publish.mts';
import { RunRecord, findDrive } from '../scripts/run/record.mts';
import { status } from '../scripts/run/status.mts';
import { view } from '../scripts/run/view.mts';

const recorded = path.join(import.meta.dirname, 'recorded');
const kinds = fs.readdirSync(recorded, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();

/** A recorded folder laid out again below a folder of its own, as a session's folder holds runs and drives. */
function laidOut(kind: string): string {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-replay-')));
  for (const sub of ['runs', 'drives']) {
    const from = path.join(recorded, kind, sub);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(base, '.relay', sub), { recursive: true });
  }
  return base;
}

/** What a run's record derives, read through the record's own readers. */
function derived(record: RunRecord) {
  const v = view(record);
  return {
    nodes: v.wallClock.map((n) => n.node),
    progress: { done: v.progress.done, next: v.progress.next, wait: v.progress.wait },
    findings: v.findings,
    notes: v.noteFindings,
    rounds: v.progress.rounds,
    next: next(record),
    status: status(record),
    description: description(record, v.repos[0]!.name, 'The recorded change.'),
  };
}

test('every recorded run derives the same nodes, findings, next step, status and description', async () => {
  expect(kinds).toEqual(['checkpoints', 'drive', 'restarted', 'straight']);
  for (const kind of kinds) {
    const base = laidOut(kind);
    const runs = Object.fromEntries(fs.readdirSync(path.join(base, '.relay', 'runs')).sort().map((folder) => {
      const record = new RunRecord(path.join(base, '.relay', 'runs', folder));
      return [record.key, derived(record)];
    }));
    const drive = fs.existsSync(path.join(base, '.relay', 'drives')) ? findDrive(base, 'acme/api#1') : null;
    const pinned = { runs, ...(drive ? { drive: { next: driveNext(driveView(drive)), status: driveStatus(driveView(drive)) } } : {}) };
    await expect(`${JSON.stringify(pinned, null, 2)}\n`).toMatchFileSnapshot(path.join(recorded, kind, 'derived.json'));
  }
});
