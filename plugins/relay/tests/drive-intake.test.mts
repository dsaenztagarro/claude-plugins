// A drive's intake: whose text it may build from. Contract: a drive designs and builds only a ticket whose author and
// every editor of its body, over the whole edit history, may write on the repository its issue lives in and every repository it lists, and whose
// epic's body passes the same; `sync` records the verdict, and every later read of a body the drive hands an agent or
// builds from reads its writers again; an actor nobody can judge refuses its ticket, and a read the tracker refuses
// stops the drive. Without it, anyone who can edit an issue could steer the designer that writes and approves the
// commands a drive runs with a person's whole environment.
import { describe, expect, test } from 'vitest';
import { bodyRefusal, intakeRefusal } from '../scripts/run/rules/intake.mts';
import { liveBody as readBody, nextStep } from '../scripts/run/drive.mts';
import { driveView } from '../scripts/run/drive-view.mts';
import { decisionsBody } from '../scripts/run/drive-render.mts';
import { findDrive } from '../scripts/run/record.mts';
import { ENV, LIVE_CONTRACT, ROADMAP, beginDrive, call, drive, fakeGh, liveBody, scene, type Spec } from './drive-fixture.mts';
import fs from 'node:fs';
import path from 'node:path';

const [E1, A, B, DECISIONS] = ['acme/api#2', 'acme/api#4', 'acme/api#5', 'acme/api#9'];
const PLAIN = 'A ticket with no design yet.\n';
const dev = { id: 'dev', kind: 'user' as const };
const mallory = { id: 'mallory', kind: 'user' as const };

/** A drive started over `spec` in a session folder, not yet synced. */
async function started(spec: Spec, flags: string[] = []) {
  const s = scene();
  const deps = s.deps(fakeGh().gh, spec);
  expect((await call(['start', ROADMAP, ...flags], s.session, deps)).code).toBe(0);
  const view = () => driveView(findDrive(s.session, ROADMAP)!);
  const ticket = (id: string) => view().tickets.find((t) => t.id === id)!;
  return { s, deps, view, ticket, sync: () => call(['sync', ROADMAP], s.session, deps), record: () => findDrive(s.session, ROADMAP)! };
}

describe('the intake rule', () => {
  test('a body is built from only when every writer is a user with write access', () => {
    const writer = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'user' as const, mayWrite: true, ...over });
    expect(bodyRefusal({ id: A, writers: [writer('dev'), writer('ops')] })).toBeNull();
    expect(bodyRefusal({ id: A, writers: [writer('dev'), writer('mallory', { mayWrite: false })] })).toMatch(/mallory, who has no write access/);
    expect(bodyRefusal({ id: A, writers: [writer('robot[bot]', { kind: 'bot' })] })).toMatch(/app or bot/);
    expect(bodyRefusal({ id: A, writers: [writer('', { kind: 'unknown' })] })).toMatch(/nobody can judge/);
    expect(bodyRefusal({ id: A, writers: [] })).toMatch(/names nobody/);
  });

  test('an epic whose body fails refuses its tickets whatever their own writers are', () => {
    const ok = { id: A, writers: [{ id: 'dev', kind: 'user' as const, mayWrite: true }] };
    const bad = { id: E1, writers: [{ id: 'mallory', kind: 'user' as const, mayWrite: false }] };
    expect(intakeRefusal(ok, null)).toBeNull();
    expect(intakeRefusal(ok, bad)).toMatch(/^its epic: .*mallory/);
  });
});

describe('what a drive designs and builds', () => {
  test('a closed ticket the drive never built is judged at every read, a merged one is not', async () => {
    const s: Spec = { epics: [{ id: E1, tickets: [{ id: A, state: 'closed' }, { id: B }] }], writers: { mallory: false } };
    const d = drive(s);
    const deps = { ports: scene().deps(fakeGh().gh, s).ports };
    expect(d.record && driveView(d.record).tickets.find((t) => t.id === A)!.state).toBe('done');
    s.people = { [A]: [dev, mallory], [B]: [dev, mallory] };
    await expect(readBody(d.record, A, deps)).rejects.toThrow(/mallory, who has no write access/);
    d.record.append('run-started', { ticket: B, key: B, epic: E1, repos: ['api'] });
    d.record.append('merged', { ticket: B, epic: E1, head: 'x' });
    expect(driveView(d.record).tickets.find((t) => t.id === B)!.state, 'the fixture merged it').toBe('merged');
    await expect(readBody(d.record, B, deps)).resolves.toEqual(expect.any(String));
  });

  const spec = (over: Partial<Spec> = {}): Spec => ({ epics: [{ id: E1, tickets: [{ id: A, body: PLAIN }, { id: B }] }], ...over });

  test('a drive never designs a ticket a user without write access wrote or edited', async () => {
    const d = await started(spec({ people: { [A]: [dev, mallory] }, writers: { mallory: false } }));
    expect((await d.sync()).code).toBe(0);
    expect(d.ticket(A)).toMatchObject({ state: 'blocked', why: expect.stringMatching(/mallory, who has no write access/) });
    expect(d.ticket(B).state, 'a ticket nobody untrusted touched goes on').toBe('planned');
    expect(nextStep(d.view())).not.toMatchObject({ do: 'design' });
    expect((await call(['run', ROADMAP, A], d.s.session, d.deps)).err).toMatch(/not what the drive is at|may not start/);
    expect(d.record().events.findLast((e) => e.event === 'synced')!.epics[0].tickets[0].refused).toMatch(/mallory/);
  });

  test('write access counts on every repository a ticket touches', async () => {
    const two = '### Repositories\n- acme/api\n- acme/web\n';
    const d = await started({
      epics: [{ id: E1, tickets: [{ id: A, body: `${PLAIN}\n${two}` }, { id: B, body: `${PLAIN}\n### Repositories\n- acme/api\n` }] }],
      writers: { dev: ['acme/api'] },
    });
    await d.sync();
    expect(d.ticket(A)).toMatchObject({ state: 'blocked', why: expect.stringMatching(/dev, who has no write access/) });
    expect(d.ticket(B).state).toBe('designing');
  });

  test("write access counts on the ticket's own repository even when its Repositories section lists only others", async () => {
    const asked: string[][] = [];
    const d = await started({
      epics: [{ id: E1, tickets: [{ id: A, body: `${PLAIN}\n### Repositories\n- outsider/own\n` }, { id: B }] }],
      people: { [E1]: [{ id: 'ops', kind: 'user' }] },
      writers: { dev: ['outsider/own'] },
      asked,
    });
    await d.sync();
    expect(d.ticket(A)).toMatchObject({ state: 'blocked', why: expect.stringMatching(/dev, who has no write access/) });
    expect(asked).toContainEqual(['acme/api', 'outsider/own']);
  });

  test("write access counts on the epic's own repository even when its body lists only others", async () => {
    const asked: string[][] = [];
    const d = await started({
      epics: [{ id: E1, body: '### Repositories\n- outsider/own\n', tickets: [{ id: A, body: PLAIN }, { id: B, body: PLAIN }] }],
      people: { [E1]: [dev], [A]: [{ id: 'ops', kind: 'user' }], [B]: [{ id: 'ops', kind: 'user' }] },
      writers: { dev: ['outsider/own'] },
      asked,
    });
    await d.sync();
    for (const id of [A, B]) expect(d.ticket(id), id).toMatchObject({ state: 'blocked', why: expect.stringMatching(/^its epic: .*dev, who has no write access/) });
    expect(asked).toContainEqual(['acme/api', 'outsider/own']);
  });

  test('an edit after sync by a user without write access refuses the ticket at its next read', async () => {
    const s = spec();
    const d = await started(s);
    await d.sync();
    expect(nextStep(d.view())).toMatchObject({ do: 'design' });
    s.people = { [A]: [dev, mallory] };
    s.writers = { mallory: false };
    const refused = await call(['args', ROADMAP, 'design'], d.s.session, d.deps);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/acme\/api#4 is blocked: .*mallory, who has no write access/);
    expect(d.ticket(A).state).toBe('blocked');
    expect(d.view().launch, 'no launch was drawn').toBeNull();

    const signed: Spec = { epics: [{ id: E1, tickets: [{ id: B }] }] };
    const e = await started(signed);
    await e.sync();
    signed.people = { [B]: [dev, mallory] };
    signed.writers = { mallory: false };
    const run = await call(['run', ROADMAP, B], e.s.session, e.deps);
    expect(run.code).toBe(1);
    expect(run.err).toMatch(/is blocked: .*mallory/);
  });

  test('a drive never designs a ticket whose epic a user without write access wrote or edited', async () => {
    const d = await started(spec({ people: { [E1]: [dev, mallory] }, writers: { mallory: false } }));
    await d.sync();
    for (const id of [A, B]) expect(d.ticket(id), id).toMatchObject({ state: 'blocked', why: expect.stringMatching(/^its epic: .*mallory/) });
    expect(nextStep(d.view())).toMatchObject({ do: 'stop' });
  });

  test('an actor nobody can judge refuses its ticket, and a refused permission read stops the drive', async () => {
    const d = await started(spec({ people: { [A]: [dev, { id: '', kind: 'unknown' }], [B]: [{ id: 'robot[bot]', kind: 'bot' }] } }));
    await d.sync();
    expect(d.ticket(A).why).toMatch(/nobody can judge/);
    expect(d.ticket(B).why).toMatch(/app or bot/);

    const locked = await started(spec({ refused: ['dev'] }));
    const out = await locked.sync();
    expect(out.code).toBe(1);
    expect(out.err).toMatch(/Resource not accessible/);
    expect(locked.view().stopped).toMatch(/the tracker refused a read.*Resource not accessible/);
  });
});

describe('what the drive agents read', () => {
  test('every drive agent that can reach the tracker is told to read no comments', () => {
    const agents = path.resolve(import.meta.dirname, '..', 'agents');
    const told = ['designer', 'clarifier', 'decider', 'epic-reviewer', 'navigator', 'verification-auditor']
      .filter((name) => !/read no comments/i.test(fs.readFileSync(path.join(agents, `${name}.md`), 'utf-8')));
    expect(told).toEqual([]);
  });
});

describe('the decisions ticket', () => {
  test('a decisions ticket hung under the roadmap stops the drive', async () => {
    const d = await started({ epics: [{ id: E1, tickets: [{ id: A }, { id: DECISIONS }] }] }, ['--decisions', DECISIONS]);
    const out = await d.sync();
    expect(out.code).toBe(1);
    expect(out.err).toMatch(new RegExp(`${DECISIONS} is the decisions ticket and a child of ${E1}: remove the link`));
    expect(d.view().stopped).toMatch(/remove the link/);
    expect(d.view().synced, 'nothing was read in').toBe(false);

    const apart = await started({ epics: [{ id: E1, tickets: [{ id: A }] }] }, ['--decisions', DECISIONS]);
    expect((await apart.sync()).code).toBe(0);
  });

  test('a decisions ticket stops the drive under the roadmap or under an epic, in a flat roadmap and a nested one', async () => {
    const shapes: [string, Spec, string][] = [
      ['nested, under an epic', { epics: [{ id: E1, tickets: [{ id: A }, { id: DECISIONS }] }] }, E1],
      ['nested, under the roadmap', { epics: [{ id: E1, tickets: [{ id: A }] }, { id: DECISIONS, tickets: [] }] }, ROADMAP],
      ['flat, under the roadmap', { epics: [{ id: A, tickets: [] }, { id: DECISIONS, tickets: [] }] }, ROADMAP],
    ];
    for (const [shape, spec, parent] of shapes) {
      const d = await started(spec, ['--decisions', DECISIONS]);
      const out = await d.sync();
      expect(out.code, shape).toBe(1);
      expect(out.err, shape).toMatch(new RegExp(`${DECISIONS} is the decisions ticket and a child of ${parent}: remove the link`));
      expect(d.view().synced, shape).toBe(false);
    }
  });

  test('the navigator is handed the decisions as the record renders them, never the tracker\'s body', async () => {
    const b = await beginDrive({ epics: [{ id: E1, tickets: [{ id: A }, { id: B }] }] }, ['--decisions', DECISIONS]);
    b.record().append('merged', { ticket: A, epic: E1, heads: {} });
    const { given } = await b.launch('navigate', E1, () => [{ label: `navigate:${E1}`, agent: 'navigator', output: { verdict: 'continue', evidence: [], summary: 'fine' } }]);
    expect(given.navigate.decisions.id).toBe(DECISIONS);
    expect(fs.readFileSync(given.navigate.decisions.brief, 'utf-8')).toBe(decisionsBody(driveView(b.record())));
  });
});

describe('every later read of a body is judged again', () => {
  const edited = (spec: Spec, who: Spec['people']) => {
    spec.people = who;
    spec.writers = { mallory: false };
  };
  const refusesWith = async (b: Awaited<ReturnType<typeof beginDrive>>, argv: string[], pattern: RegExp) => {
    const out = await call(argv, b.s.session, b.deps);
    expect(out.code, `${argv.join(' ')}: ${out.out}`).toBe(1);
    expect(out.err).toMatch(pattern);
  };

  test('an edit after sync by a user without write access refuses the ticket at probe and at audit', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: B }, { id: A, body: liveBody('echo ok') }] }] };
    const b = await beginDrive(spec, [], { files: { 'relay.json': LIVE_CONTRACT }, env: ENV });
    edited(spec, { [A]: [dev, mallory] });
    await refusesWith(b, ['probe', ROADMAP, E1], /acme\/api#4 is blocked: .*mallory/);

    const later: Spec = { epics: [{ id: E1, tickets: [{ id: B }, { id: A, body: liveBody('echo ok') }] }] };
    const c = await beginDrive(later, [], { files: { 'relay.json': LIVE_CONTRACT }, env: ENV });
    expect((await call(['probe', ROADMAP, E1], c.s.session, c.deps)).code).toBe(0);
    expect(nextStep(driveView(c.record()))).toMatchObject({ do: 'audit' });
    edited(later, { [B]: [dev, mallory] });
    await refusesWith(c, ['args', ROADMAP, 'audit', E1], /acme\/api#5 is blocked: .*mallory/);
  });

  test("an edit after sync refuses the ticket or the epic at the navigator's read", async () => {
    const make = async () => {
      const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B }] }] };
      const b = await beginDrive(spec);
      b.record().append('merged', { ticket: A, epic: E1, heads: {} });
      expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'navigate' });
      return { spec, b };
    };
    const ticket = await make();
    edited(ticket.spec, { [B]: [dev, mallory] });
    await refusesWith(ticket.b, ['args', ROADMAP, 'navigate', E1], /acme\/api#5 is blocked: .*mallory/);

    const epic = await make();
    edited(epic.spec, { [E1]: [dev, mallory] });
    await refusesWith(epic.b, ['args', ROADMAP, 'navigate', E1], /mallory, who has no write access/);
    expect(driveView(epic.b.record()).stopped).toMatch(/mallory/);
  });

  test("a closed ticket the drive never built is left out of the epic reviewer's and the auditor's read, so editing it stops nothing", async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B, state: 'closed' }] }] };
    const b = await beginDrive(spec, ['--merge-epics']);
    const record = b.record();
    record.append('merged', { ticket: A, epic: E1, heads: {} });
    record.append('epic-pr', { epic: E1, repo: 'api', url: 'https://example.test/pull/1', heads: { api: 'h1' } });
    for (let i = 0; i < 4 && nextStep(driveView(record)).do === 'navigate'; i++) {
      const step = nextStep(driveView(record)) as { reason: string; crossed: string[] };
      record.append('navigated', { epic: E1, reason: step.reason, crossed: step.crossed, heads: { api: 'h1' }, verdict: 'continue', evidence: [], summary: 'x', launch: `L${i}` });
    }
    expect(nextStep(driveView(record))).toMatchObject({ do: 'review' });
    edited(spec, { [B]: [dev, mallory] });
    const review = await call(['args', ROADMAP, 'review', E1], b.s.session, b.deps);
    expect(review.err).toBe('');
    expect(JSON.parse(review.out).epic.tickets.map((t: { id: string }) => t.id)).toEqual([A]);
    expect(driveView(record).stopped).toBeNull();

    const audited: Spec = { epics: [{ id: E1, tickets: [{ id: A, body: liveBody('echo ok') }, { id: B, state: 'closed' }] }] };
    const c = await beginDrive(audited, [], { files: { 'relay.json': LIVE_CONTRACT }, env: ENV });
    expect((await call(['probe', ROADMAP, E1], c.s.session, c.deps)).code).toBe(0);
    expect(nextStep(driveView(c.record()))).toMatchObject({ do: 'audit' });
    edited(audited, { [B]: [dev, mallory] });
    const audit = await call(['args', ROADMAP, 'audit', E1], c.s.session, c.deps);
    expect(audit.err).toBe('');
    expect(JSON.parse(audit.out).audit.tickets.map((t: { id: string }) => t.id)).toEqual([A]);
    expect(driveView(c.record()).stopped).toBeNull();
  });

  test('a ticket refused for its writers goes on once write access is granted, a sync reads it again and the drive resumes', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A, body: PLAIN }, { id: B }] }], people: { [A]: [dev, mallory] }, writers: { mallory: false } };
    const d = await started(spec);
    expect((await d.sync()).code).toBe(0);
    expect(d.ticket(A).state).toBe('blocked');
    expect((await call(['stop', ROADMAP, 'a ticket is blocked'], d.s.session, d.deps)).code).toBe(0);

    spec.writers = { mallory: true };
    expect((await call(['resume', ROADMAP], d.s.session, d.deps)).code).toBe(0);
    expect(d.ticket(A).state, 'resume alone does not read the tracker again').toBe('blocked');
    expect((await d.sync()).code).toBe(0);
    expect(d.ticket(A).state).not.toBe('blocked');
    expect(nextStep(d.view())).not.toMatchObject({ do: 'resume' });
  });

  test('an epic edited after sync by a user without write access refuses its tickets at the next read', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A, body: PLAIN }, { id: B }] }] };
    const b = await beginDrive(spec);
    edited(spec, { [E1]: [dev, mallory] });
    await refusesWith(b, ['args', ROADMAP, 'design', E1], /its epic: .*mallory, who has no write access/);
    expect(driveView(b.record()).tickets.find((t) => t.id === A)!.state).toBe('blocked');
  });
});
