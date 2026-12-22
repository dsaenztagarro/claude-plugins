// What an answer stands as: how the answers the hooks write down as they
// arrive become the run's plan, findings and rounds when the record
// runs its flow over them.
// Contract: nothing an agent could misreport is taken from the agent. An
// answer carries the run's launch, comes from the agent its label names and
// has its kind's shape, a fix counts only when content moved, and a gate
// round is the gate's own file. Without it, a run's evidence is whatever a
// model says.
import fs from 'node:fs';
import { describe, expect, test } from 'vitest';
import { round } from '../scripts/gate.mts';
import { findings, fixable, notes, open } from '../scripts/run/findings.mts';
import { gate } from '../scripts/run/lifecycle.mts';
import { labelOf } from '../scripts/run/labels.mts';
import { roundFile } from '../scripts/run/record.mts';
import { view } from '../scripts/run/view.mts';
import { FINDING, PLAN, answer, built, git, implemented, launched, planned, run, write, type Reported, type Run } from './run-fixture.mts';

const check = (node: string, agent: string, repo: string) => labelOf('check', { node, agent, repo, pass: 1 });
const refused = (r: Run) => view(r.record).refused;

/** A run whose reviewer reported `reported`, at the fix round the flow asks next. */
function fixing(reported: Reported[] = [FINDING]): { r: Run; launch: Record<string, any> } {
  const r = run({ straight: true });
  planned(r);
  return { r, launch: built(r, reported) };
}

/** The reviewer's fix round: the fixer's answer, the content moved or not, and the gate round after it. */
function fixRound(r: Run, launch: Record<string, any>, move: boolean): void {
  answer(r, launch, labelOf('fix', { node: 'review', round: 1 }), 'fixer', { summary: 'fixed F1' });
  if (move) write(r.worktree, { 'a.rb': 'total = 3\n' });
  else git(r.worktree, 'commit', '-q', '--allow-empty', '-m', 'fix: the total');
  const g = round(r.record);
  answer(r, launch, labelOf('gate', { round: 2 }), 'gate', { green: g.green, moved: g.moved, fixable: g.problems.length > 0, notNeeded: [] });
}

const recheck = (r: Run, launch: Record<string, any>, answers: unknown[], agent = 'verifier') =>
  answer(r, launch, labelOf('recheck', { node: 'review', agent, repo: 'api', round: 1 }), agent, { answers });

describe('an answer', () => {
  test('an answer without the run\'s launch id is not an answer', () => {
    const r = run();
    const launch = launched(r);
    answer(r, { launch: 'another' }, 'plan:1', 'planner', PLAN);
    expect(view(r.record).progress.next).toEqual(['plan:1']);
    answer(r, launch, 'plan:1', 'planner', PLAN);
    expect(view(r.record).plan).toMatchObject(PLAN);
  });

  test('an answer of the wrong shape does not stand, and the rest of the run\'s answers do', () => {
    const r = run({ straight: true });
    planned(r);
    const launch = built(r);
    answer(r, launch, check('review', 'reviewer', 'api'), 'reviewer', { findings: [FINDING] });
    answer(r, launch, check('review', 'rules', 'all'), 'rules', { findings: {} });
    answer(r, launch, check('review', 'security', 'all'), 'security', { findings: [{ ...FINDING, question: 7 }] });
    expect(refused(r)).toEqual(['check:review:rules:all:1: findings is not a list', 'check:review:security:all:1: findings[0].question is not a text']);
    expect(findings(r.record).map((f) => f.id)).toEqual([]);
  });

  test('a finding whose severity is not on the scale does not stand, never kept as a note', () => {
    const r = run({ straight: true });
    planned(r);
    built(r, [{ ...FINDING, severity: 'critical' }]);
    expect(refused(r)).toEqual(['check:review:reviewer:api:1: findings[0].severity is high, medium or low, not critical']);
    expect(notes(r.record)).toEqual([]);
    expect(findings(r.record)).toEqual([]);
    expect(view(r.record).progress.next).toEqual(['check:review:reviewer:api:1']);
  });

  test('a finding that names no place in the code does not stand, never kept', () => {
    const r = run({ straight: true });
    planned(r);
    built(r, [{ severity: 'high', what: 'the total is wrong' } as typeof FINDING]);
    expect(refused(r)).toEqual(['check:review:reviewer:api:1: findings[0].where is missing']);
    expect(findings(r.record)).toEqual([]);
  });

  test('a plan carries the text the test-author and the implementer read', () => {
    const r = run();
    const launch = launched(r);
    answer(r, launch, 'plan:1', 'planner', { summary: 's' });
    expect(refused(r)).toEqual(['plan:1: text is missing']);
  });

  test('a recheck answers each finding fixed or open, and nothing else', () => {
    const { r, launch } = fixing();
    fixRound(r, launch, true);
    recheck(r, launch, [{ id: 'F1', status: 'maybe' }]);
    expect(refused(r)).toEqual(['recheck:review:verifier:api:1: answers[0].status is fixed or open, not maybe']);
  });

  test('a node is finished only when every agent needed in it answered', () => {
    const r = run({ straight: true });
    const l = planned(r);
    implemented(r, l);
    write(r.worktree, { 'a.rb': 'total = 2\n' });
    const g = round(r.record);
    answer(r, l, labelOf('gate', { round: 1 }), 'gate', { green: g.green, moved: g.moved, fixable: false, notNeeded: [] });
    for (const [node, agent, repo] of [['review', 'reviewer', 'api'], ['review', 'rules', 'all'], ['judge', 'judge', 'all'], ['prove', 'prover', 'all']]) answer(r, l, check(node!, agent!, repo!), agent!, { findings: [] });
    expect(view(r.record).progress.next).toEqual([check('review', 'security', 'all')]);
    answer(r, l, check('review', 'security', 'all'), 'security', { findings: [], notRun: 'no trust boundary changed' });
    expect(view(r.record).progress.done).toBe(true);
  });
});

describe('what the record takes from itself', () => {
  test('what moved is the tree\'s content, never an agent\'s account', () => {
    const { r, launch } = fixing();
    fixRound(r, launch, false);
    recheck(r, launch, [{ id: 'F1', status: 'fixed' }]);
    expect(open(r.record).map((f) => f.id)).toEqual(['F1']);
  });

  test('a fix whose content moved closes the finding its recheck answers fixed', () => {
    const { r, launch } = fixing();
    fixRound(r, launch, true);
    recheck(r, launch, [{ id: 'F1', status: 'fixed' }]);
    expect(open(r.record)).toEqual([]);
  });

  test('a gate round\'s result is the gate\'s file, never the gate agent\'s answer', () => {
    const r = run({ straight: true }, { broken: '' });
    planned(r);
    built(r);
    expect(gate(r.record)).toMatchObject({ round: 1, green: false });

    const none = run({ straight: true });
    planned(none);
    const launch = launched(none);
    implemented(none, launch);
    answer(none, launch, labelOf('gate', { round: 1 }), 'gate', { green: true, moved: true, fixable: false, notNeeded: [] });
    expect(fs.existsSync(roundFile(none.record.folder, 1))).toBe(false);
    expect(refused(none)).toEqual(['gate:1: names round 0, which the record does not hold']);
    expect(view(none.record).progress.next).toEqual(['gate:1']);
  });
});

describe('findings', () => {
  test('a finding its check marked as a question is open, and no fixer takes it', () => {
    const { r } = fixing([{ ...FINDING, question: 'should an empty cart total zero?' }]);
    expect(open(r.record).map((f) => f.question)).toEqual(['should an empty cart total zero?']);
    expect(fixable(r.record)).toEqual([]);
  });

  test('a low finding is a note, never fixed or rechecked', () => {
    const { r } = fixing([{ severity: 'low', where: 'a.rb:1', what: 'a shorter name would read better' }]);
    expect(findings(r.record)).toEqual([]);
    expect(notes(r.record)).toEqual(['- review: a.rb:1: a shorter name would read better']);
  });

  test('a recheck counts only from the agent that rechecks its node', () => {
    const { r, launch } = fixing();
    fixRound(r, launch, true);
    recheck(r, launch, [{ id: 'F1', status: 'fixed' }], 'fixer');
    expect(refused(r)).toEqual(['recheck:review:fixer:api:1: review is rechecked by relay:verifier, not relay:fixer']);
    expect(open(r.record).map((f) => f.id)).toEqual(['F1']);
  });

  test('a recheck answers the ids it was handed and adds none', () => {
    const { r, launch } = fixing([FINDING, { ...FINDING, what: 'the name is wrong', question: 'which name?' }]);
    fixRound(r, launch, true);
    recheck(r, launch, [{ id: 'F1', status: 'fixed' }, { id: 'F2', status: 'fixed' }]);
    expect(findings(r.record).map((f) => [f.id, f.open])).toEqual([['F1', false], ['F2', true]]);
  });
});
