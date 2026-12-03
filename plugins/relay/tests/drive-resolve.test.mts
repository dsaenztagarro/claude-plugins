// What `item.mts resolve` accepts for a drive. Contract: `--for drive` takes a roadmap or an epic, which a build
// refuses; a design a drive wrote (`**Autonomous:**`) is built only under `--drive <roadmap>` while that drive is open
// and building that ticket, and a plain build refuses it, naming the drive, whatever stands beside the line. Without
// it a person's `/relay:build` would run, unattended, a design nobody signed off, or a drive would build a ticket it
// never designed.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { main } from '../scripts/item.mts';
import { resolve } from '../scripts/resolver.mts';
import { driveView } from '../scripts/run/drive-view.mts';
import { ROADMAP, drive, forge, tracker, type Spec } from './drive-fixture.mts';

const [E1, A, B] = ['acme/api#2', 'acme/api#4', 'acme/api#5'];
const AUTONOMOUS = `## Design\n\n**Kind:** story\n\n### Acceptance\n- the list sorts\n\n**Autonomous:** relay:drive ${ROADMAP}, 2026-12-03\n`;
const BOTH = `${AUTONOMOUS}\n**Signed off:** dev, 2026-12-04\n`;

const spec = (body: string): Spec => ({ epics: [{ id: E1, tickets: [{ id: A, body }, { id: B, body: '## Design\n\n**Signed off:** dev, today\n' }] }] });
const ports = (s: Spec) => ({ trackers: [tracker(s)], forge });
const underDrive = (d: ReturnType<typeof drive>) => {
  const v = driveView(d.record);
  return { roadmap: ROADMAP, open: v.ended === null, building: v.tickets.filter((t) => t.state === 'building').map((t) => t.id) };
};

test('an autonomous design builds only under its open drive', async () => {
  const s = spec(AUTONOMOUS);
  const d = drive(s);
  const asked = { cwd: d.dir, ...ports(s), for: 'build' as const };

  await expect(resolve(A, { ...asked, drive: underDrive(d) }), 'the drive is not building it yet').rejects.toThrow(/builds only while that drive is open and building/);
  d.record.append('run-started', { ticket: A, key: A, epic: E1, repos: ['api'] });
  expect(await resolve(A, { ...asked, drive: underDrive(d) })).toMatchObject({ id: A, design: { autonomous: `relay:drive ${ROADMAP}, 2026-12-03`, signedOff: null } });

  await expect(resolve(B, { ...asked, drive: underDrive(d) }), 'a ticket a person signed off needs no drive to build').resolves.toMatchObject({ id: B });
  d.record.append('ended', { why: 'finished' });
  await expect(resolve(A, { ...asked, drive: underDrive(d) }), 'the drive ended').rejects.toThrow(/builds only while that drive is open and building/);
});

test('item.mts takes --drive and reads the drive it names', async () => {
  const s = spec(AUTONOMOUS);
  const d = drive(s);
  d.record.append('run-started', { ticket: A, key: A, epic: E1, repos: ['api'] });
  const out: string[] = [];
  const o = vi.spyOn(process.stdout, 'write').mockImplementation((text) => (out.push(String(text)), true));
  try {
    expect(await main(['resolve', '--for', 'build', '--drive', ROADMAP, A], d.dir, ports(s))).toBe(0);
    expect(JSON.parse(out.join(''))).toMatchObject({ id: A });
    await expect(main(['resolve', '--for', 'build', '--drive', 'acme/api#99', A], d.dir, ports(s))).rejects.toThrow(/no drive acme\/api#99/);
  } finally {
    o.mockRestore();
  }
});

test('an edit by a user without write access after the drive judged the body never reaches the brief', async () => {
  const s: Spec = { ...spec(AUTONOMOUS), writers: { mallory: false } };
  const d = drive(s);
  d.record.append('run-started', { ticket: A, key: A, epic: E1, repos: ['api'] });
  s.people = { [A]: [{ id: 'dev', kind: 'user' }, { id: 'mallory', kind: 'user' }] };
  const brief = path.join(d.dir, 'brief.md');
  await expect(main(['resolve', '--for', 'build', '--drive', ROADMAP, A, '--brief', brief], d.dir, ports(s))).rejects.toThrow(/mallory, who has no write access/);
  expect(fs.existsSync(brief)).toBe(false);
});

test('/relay:build refuses an autonomous design naming the drive, a sign-off beside it included', async () => {
  for (const body of [AUTONOMOUS, BOTH]) {
    const s = spec(body);
    await expect(resolve(A, { cwd: '/', ...ports(s), for: 'build' })).rejects.toThrow(
      new RegExp(`#4's design is autonomous.*/relay:drive ${ROADMAP}.*replacing the \\*\\*Autonomous:\\*\\* line with \\*\\*Signed off:\\*\\*`),
    );
  }
});

test('a drive accepts a roadmap or an epic, which a build refuses', async () => {
  const s: Spec = { epics: [{ id: E1, tickets: [{ id: A }] }] };
  for (const id of [ROADMAP, E1]) {
    expect(await resolve(id, { cwd: '/', ...ports(s), for: 'drive' })).toMatchObject({ id, kind: 'issue', state: 'open' });
    await expect(resolve(id, { cwd: '/', ...ports(s), for: 'build' })).rejects.toThrow(/is an epic/);
  }
});

test('a drive still refuses a closed ticket and names /relay:drive for a pull request', async () => {
  const s: Spec = { epics: [{ id: E1, tickets: [{ id: A, state: 'closed' }] }] };
  await expect(resolve(A, { cwd: '/', ...ports(s), for: 'drive' })).rejects.toThrow(/closed: nothing to drive/);
  const pr = { ...ports(s), forge: { ...forge, closes: async () => [ROADMAP] } };
  const asPr = { ...pr.trackers[0]!, lookup: async () => ({ kind: 'pr' as const, state: 'open' as const, body: '' }) };
  await expect(resolve(A, { cwd: '/', trackers: [asPr], forge: pr.forge, for: 'drive' })).rejects.toThrow(`/relay:drive ${ROADMAP}`);
});
