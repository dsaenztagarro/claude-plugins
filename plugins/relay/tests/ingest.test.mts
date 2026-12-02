// Ingest: how a launch's answers, written down by the hooks as they arrive,
// become the record's plan, findings, verdicts and rounds.
// Contract: nothing an agent could misreport is taken from the agent. The
// launch must be the shipped workflow with the printed arguments, an answer
// must carry that launch and come from the agent its label names, a fix
// counts only when content moved, and a gate round is the gate's own file.
// Without it, a run's order and its evidence are whatever a model says.
import fs from 'node:fs';
import { describe, expect, test } from 'vitest';
import { round } from '../scripts/gate.mts';
import { findings, fixable, notes, open } from '../scripts/run/findings.mts';
import { gate } from '../scripts/run/lifecycle.mts';
import { labelOf } from '../scripts/run/labels.mts';
import { roundFile } from '../scripts/run/record.mts';
import { args } from '../scripts/run/lifecycle.mts';
import { ingest, scriptHash } from '../scripts/run/ingest.mts';
import { FINDING, STEP, answer, buildLeg, git, launched, planLeg, run, take, write, type Run } from './run-fixture.mts';

/** A run stopped where its fix leg has just been launched for F1. */
function fixing(): { r: Run; launch: Record<string, any> } {
  const r = run({ straight: true });
  planLeg(r);
  buildLeg(r, [FINDING]);
  return { r, launch: launched(r) };
}

const recheck = (r: Run, launch: Record<string, any>, answers: unknown[], extra: Record<string, unknown> = {}) =>
  answer(r, launch, labelOf('recheck', { node: 'review', agent: 'reviewer', repo: 'api', round: 1 }), 'reviewer', { answers, ...extra });

describe('vouching for a launch', () => {
  test('ingest refuses a launch whose script is not the shipped one', () => {
    const r = run();
    const printed = args(r.record, '/plugin/scripts');
    r.record.append('workflow-started', { sha256: scriptHash('export const meta = { edited: true }\n'), args: printed });
    expect(() => take(r)).toThrow(/not the relay:build-nodes this plugin ships/);
  });

  test('a script started by its path is the shipped one when its content is', () => {
    const r = run();
    const printed = args(r.record, '/plugin/scripts');
    r.record.append('workflow-started', { sha256: scriptHash(fs.readFileSync(r.shipped, 'utf-8').replace(/\n/g, '\r\n')), args: printed });
    expect(take(r).took).toEqual([]);
  });

  test('ingest refuses a launch whose arguments are not the ones the record printed', () => {
    const r = run();
    const printed = args(r.record, '/plugin/scripts');
    r.record.append('workflow-started', { name: 'relay:build-nodes', args: { ...printed, rounds: 9 } });
    expect(() => take(r)).toThrow(/arguments other than the ones the record printed/);
  });
});

describe('vouching for the workflow handed', () => {
  test('ingest vouches for the workflow it is handed', () => {
    const r = run();
    const printed = args(r.record, '/plugin/scripts');
    r.record.append('workflow-started', { name: 'relay:other-nodes', args: printed });
    expect(() => take(r)).toThrow(/not the relay:build-nodes this plugin ships/);
    expect(ingest(r.record, { name: 'relay:other-nodes', file: r.shipped }).took).toEqual([]);
    expect(() => ingest(r.record, { name: 'relay:third-nodes', file: r.shipped })).toThrow(/not the relay:third-nodes this plugin ships/);
  });
});

describe('an answer', () => {
  test('an answer without the launch id is not an answer', () => {
    const r = run();
    const launch = launched(r);
    answer(r, { launch: 'another' }, 'plan', 'planner', { summary: 's', steps: [STEP] });
    expect(take(r).took).toEqual([]);
    answer(r, launch, 'plan', 'planner', { summary: 's', steps: [STEP] });
    expect(take(r).took).toEqual(['plan']);
  });

  test('an answer counts only from the agent type its label names', () => {
    const r = run();
    const launch = launched(r);
    answer(r, launch, 'plan', 'implementer', { summary: 's', steps: [STEP] });
    const taken = take(r);
    expect(taken.took).toEqual([]);
    expect(taken.refused).toEqual(['plan: answered by relay:implementer, not relay:planner']);
  });

  test('an answer of the wrong shape is refused once, and the rest of the launch is taken', () => {
    const r = run({ straight: true });
    planLeg(r);
    const launch = launched(r);
    answer(r, launch, labelOf('check', { node: 'review', agent: 'reviewer', repo: 'api' }), 'reviewer', { findings: [FINDING] });
    answer(r, launch, labelOf('check', { node: 'review', agent: 'rules', repo: 'all' }), 'rules', { findings: {} });
    answer(r, launch, labelOf('verdict', { pass: 1 }), 'verifier', { verdicts: { 'review:reviewer:api:0': null } });
    const taken = take(r);
    expect(taken.took).toEqual(['check:review:reviewer:api']);
    expect(taken.refused).toEqual(['check:review:rules:all: findings is not a list', 'verdict:1: verdicts.review:reviewer:api:0 is not an object']);
    expect(findings(r.record).map((f) => f.id)).toEqual(['F1']);
  });

  test('a finding whose severity is not on the scale is refused, never kept as a note', () => {
    const r = run({ straight: true });
    planLeg(r);
    const launch = launched(r);
    answer(r, launch, labelOf('check', { node: 'review', agent: 'reviewer', repo: 'api' }), 'reviewer', { findings: [{ ...FINDING, severity: 'critical' }] });
    expect(take(r).refused).toEqual(['check:review:reviewer:api: findings[0].severity is high, medium or low, not critical']);
    expect(notes(r.record)).toEqual([]);
    expect(findings(r.record)).toEqual([]);
  });

  test('a finding that names no place in the code is refused, never kept', () => {
    const r = run({ straight: true });
    planLeg(r);
    const launch = launched(r);
    answer(r, launch, labelOf('check', { node: 'review', agent: 'reviewer', repo: 'api' }), 'reviewer', { findings: [{ severity: 'high', what: 'the total is wrong' }] });
    expect(take(r).refused).toEqual(['check:review:reviewer:api: findings[0].where is missing']);
    expect(findings(r.record)).toEqual([]);
  });

  test('a plan step names the agent that takes it and the repository it changes', () => {
    const r = run();
    const launch = launched(r);
    answer(r, launch, 'plan', 'planner', { summary: 's', steps: [{ step: 'add the total', repo: 'api' }] });
    expect(take(r).refused).toEqual(['plan: steps[0].agent is missing']);
  });

  test('a recheck answers each finding fixed or open, and nothing else', () => {
    const { r, launch } = fixing();
    recheck(r, launch, [{ id: 'F1', status: 'maybe' }]);
    expect(take(r).refused).toEqual(['recheck:review:reviewer:api:1: answers[0].status is fixed or open, not maybe']);
  });

  test('a node is finished only when every agent needed in it answered', () => {
    const r = run({ straight: true });
    planLeg(r);
    const launch = launched(r);
    answer(r, launch, labelOf('implement', { step: 0, agent: 'implementer', repo: 'api' }), 'implementer', { summary: 'done' });
    answer(r, launch, labelOf('check', { node: 'review', agent: 'reviewer', repo: 'api' }), 'reviewer', { findings: [] });
    answer(r, launch, labelOf('check', { node: 'review', agent: 'rules', repo: 'all' }), 'rules', { findings: [] });
    expect(take(r).unfinished).toContain('review');
    answer(r, launch, labelOf('check', { node: 'review', agent: 'security', repo: 'all' }), 'security', { findings: [], notRun: 'no trust boundary changed' });
    r.record.append('workflow-started', { name: 'relay:build-nodes', args: launch });
    expect(take(r).unfinished).not.toContain('review');
  });
});

describe('what ingest recomputes', () => {
  test('what moved is the tree\'s content, never an agent\'s account', () => {
    const { r, launch } = fixing();
    answer(r, launch, labelOf('fix', { node: 'review', round: 1 }), 'fixer', { summary: 'fixed F1' });
    git(r.worktree, 'commit', '-q', '--allow-empty', '-m', 'fix: the total');
    round(r.record);
    recheck(r, launch, [{ id: 'F1', status: 'fixed' }]);
    take(r);
    expect(open(r.record).map((f) => f.id)).toEqual(['F1']);
  });

  test('a fix whose content moved closes the finding its recheck answers fixed', () => {
    const { r, launch } = fixing();
    answer(r, launch, labelOf('fix', { node: 'review', round: 1 }), 'fixer', { summary: 'fixed F1' });
    write(r.worktree, { 'a.rb': 'total = 3\n' });
    round(r.record);
    recheck(r, launch, [{ id: 'F1', status: 'fixed' }]);
    take(r);
    expect(open(r.record)).toEqual([]);
  });

  test('a gate round\'s result is the gate\'s file, never the gate agent\'s summary', () => {
    const r = run({ straight: true }, { broken: '' });
    planLeg(r);
    buildLeg(r);
    expect(gate(r.record)).toMatchObject({ round: 1, green: false });

    const none = run({ straight: true });
    planLeg(none);
    const launch = launched(none);
    answer(none, launch, labelOf('gate', { round: 1 }), 'gate', { green: true, moved: true, fixable: false, notNeeded: [] });
    expect(fs.existsSync(roundFile(none.record.folder, 1))).toBe(false);
    expect(take(none).refused).toEqual(['gate:1: the gate wrote no result for round 1']);
    expect(gate(none.record)).toBeNull();
  });
});

describe('findings', () => {
  test('a verdict names a finding by its place in its check, since it has no id until ingest', () => {
    const r = run({ straight: true });
    planLeg(r);
    const launch = launched(r);
    answer(r, launch, labelOf('check', { node: 'review', agent: 'rules', repo: 'all' }), 'rules', { findings: [FINDING] });
    answer(r, launch, labelOf('check', { node: 'review', agent: 'reviewer', repo: 'api' }), 'reviewer', { findings: [{ ...FINDING, severity: 'low' }, { ...FINDING, what: 'the name is wrong' }] });
    answer(r, launch, labelOf('verdict', { pass: 1 }), 'verifier', { verdicts: { 'review:reviewer:api:1': { refutedBy: 'lib/total.rb:4 names it' }, 'review:rules:all:0': {} } });
    take(r);
    expect(findings(r.record).map((f) => [f.id, f.agent, f.verdict])).toEqual([['F1', 'rules', 'holds'], ['F2', 'reviewer', 'refuted']]);
  });

  test('a place names a finding only within the launch that reported it', () => {
    const { r, launch } = fixing();
    answer(r, launch, labelOf('verdict', { pass: 2 }), 'verifier', { verdicts: { 'review:reviewer:api:0': { refutedBy: 'a.rb:1' } } });
    take(r);
    expect(findings(r.record).map((f) => [f.id, f.verdict, f.open])).toEqual([['F1', 'holds', true]]);
  });

  test('a refutation counts only with the file and line that refute it', () => {
    const r = run({ straight: true });
    planLeg(r);
    buildLeg(r, [FINDING, { ...FINDING, what: 'the name is wrong' }], { F1: { refutedBy: 'the code is fine' }, F2: { refutedBy: 'lib/total.rb:4 names it' } });
    expect(findings(r.record).map((f) => [f.id, f.verdict, f.open])).toEqual([['F1', 'holds', true], ['F2', 'refuted', false]]);
  });

  test('a finding the verifier cannot settle is a question, and no fixer takes it', () => {
    const r = run({ straight: true });
    planLeg(r);
    buildLeg(r, [FINDING], { F1: { needsDesign: 'should an empty cart total zero?' } });
    expect(open(r.record).map((f) => f.question)).toEqual(['should an empty cart total zero?']);
    expect(fixable(r.record)).toEqual([]);
  });

  test('a low finding is a note, never fixed or rechecked', () => {
    const r = run({ straight: true });
    planLeg(r);
    buildLeg(r, [{ severity: 'low', where: 'a.rb:1', what: 'a shorter name would read better' }]);
    expect(findings(r.record)).toEqual([]);
    expect(notes(r.record)).toEqual(['- review: a.rb:1: a shorter name would read better']);
  });

  test('a recheck counts only from the agent that rechecks its node', () => {
    const { r, launch } = fixing();
    answer(r, launch, labelOf('fix', { node: 'review', round: 1 }), 'fixer', { summary: 'fixed F1' });
    write(r.worktree, { 'a.rb': 'total = 3\n' });
    round(r.record);
    answer(r, launch, labelOf('recheck', { node: 'review', agent: 'fixer', repo: 'api', round: 1 }), 'fixer', { answers: [{ id: 'F1', status: 'fixed' }] });
    expect(take(r).refused).toEqual(['recheck:review:fixer:api:1: review is rechecked by relay:reviewer, not relay:fixer']);
    expect(open(r.record).map((f) => f.id)).toEqual(['F1']);
  });

  test('a recheck answers the ids it was handed and adds none', () => {
    const r = run({ straight: true });
    planLeg(r);
    buildLeg(r, [FINDING, { ...FINDING, what: 'the name is wrong' }], { F1: {}, F2: { needsDesign: 'which name?' } });
    const launch = launched(r);
    expect(launch.findings.map((f: any) => f.id)).toEqual(['F1']);
    answer(r, launch, labelOf('fix', { node: 'review', round: 1 }), 'fixer', { summary: 'both' });
    write(r.worktree, { 'a.rb': 'total = 3\n' });
    round(r.record);
    recheck(r, launch, [{ id: 'F1', status: 'fixed' }, { id: 'F2', status: 'fixed' }], { findings: [{ ...FINDING, what: 'something new' }] });
    take(r);
    expect(findings(r.record).map((f) => [f.id, f.open])).toEqual([['F1', false], ['F2', true]]);
  });
});
