// The build-nodes workflow: the order it runs a leg in, when its rounds stop,
// and what each agent is handed. Its contract is the record's: the workflow
// starts only on the arguments the record printed, takes its caps from them,
// and asks each agent under a label and agent type that ingest will take.
// Without these rules, a leg's order would live in a prompt again, and a fix
// round could run on a finding nobody checked or past the run's cap.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { args, checkpoint, checkpointDue, next, note, state } from '../scripts/run/lifecycle.mts';
import { view } from '../scripts/run/view.mts';
import type { Handed } from '../workflows/src/args.mts';
import { recheckerOf } from '../workflows/src/check.mts';
import { run } from '../workflows/src/legs.mts';
import { FINDING, run as started, write } from './run-fixture.mts';
import { NO_ROUNDS, argsFor, driveDispatched, kinds, labels, leg, runtime, world, type Answerer } from './workflow-harness.mts';

const plugin = path.resolve(import.meta.dirname, '..');
const STEP = { agent: 'implementer', repo: 'api', step: 'add the total' };
const PLANNED = { summary: 'one step', steps: [STEP] };

/** Answers for a run that is not on disk: the gate as `gates` says, round by round. */
function scripted(gates: { green: boolean; moved: boolean; fixable?: boolean; notNeeded?: string[] }[] = [], more: Partial<Record<string, Answerer>> = {}): Answerer {
  let gate = 0;
  return (label, prompt) => {
    if (more[label.kind]) return more[label.kind]!(label, prompt);
    switch (label.kind) {
      case 'plan':
      case 'replan':
        return PLANNED;
      case 'gate':
        return gates[gate++] ?? GREEN;
      case 'check':
        return { findings: [] };
      case 'verdict':
        return { verdicts: {} };
      case 'recheck':
        return { answers: [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => ({ id: m[1], status: 'fixed' })) };
      default:
        return { summary: 'done' };
    }
  };
}

const finding = (id: string, node: string, agent: string, repo = 'all'): Handed =>
  ({ id, node, agent, repo, severity: 'high', where: 'a.rb:1', what: `${id} is wrong` });

const RED = { green: false, moved: true, fixable: true, notNeeded: [] };
const STILL = { green: false, moved: false, fixable: true, notNeeded: [] };
const GREEN = { green: true, moved: true, fixable: false, notNeeded: [] };
/** Red only on steps red on the base too: nothing of the change's to fix. */
const BASE_RED = { green: false, moved: true, fixable: false, notNeeded: [] };

describe('the order of a run', () => {
  test('the workflow plans, implements, gates, checks, verifies, then fixes', async () => {
    const r = started({ straight: true });
    const reported: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' ? [FINDING] : [], notes: [] });
    const plan = await leg(r, world(r));
    const build = await leg(r, world(r, { check: reported }));
    const fix = await leg(r, world(r));

    expect(kinds(plan.calls)).toEqual(['plan']);
    expect([...new Set(kinds(build.calls))]).toEqual(['implement', 'gate', 'check', 'verdict']);
    expect(kinds(fix.calls)).toEqual(['fix', 'gate', 'recheck', 'check']);
    expect([plan, build, fix].map((l) => l.ingested.refused)).toEqual([[], [], []]);
    expect(state(r.record)).toBe('finished');
  });

  test('a plan that breaks a rule is asked for once more, then refused', async () => {
    const elsewhere = { summary: 'web too', steps: [{ ...STEP, repo: 'web' }] };
    const once = runtime(scripted([], { plan: (() => { let n = 0; return () => (n++ ? PLANNED : elsewhere); })() }));
    expect((await run(argsFor(), once.rt)).stopped).toBeUndefined();
    expect(labels(once.calls)).toEqual(['plan', 'plan']);
    expect(once.calls[1]!.prompt).toContain('step 0 changes web, which is not one of the run\'s repositories');

    const twice = runtime(scripted([], { plan: () => elsewhere }));
    expect((await run(argsFor(), twice.rt)).stopped).toMatch(/^the plan broke the run's rules twice: step 0 changes web/);
    expect(labels(twice.calls)).toEqual(['plan', 'plan']);

    const r = started({ straight: true });
    const refused = await leg(r, world(r, { plan: () => elsewhere }));
    expect(refused.ingested.refused).toEqual([expect.stringMatching(/^plan: step 0 changes web/)]);
    expect(view(r.record).plan).toBeNull();
  });

  test('a repository\'s steps run in order, and repositories run together', async () => {
    const steps = [{ ...STEP, repo: 'api' }, { ...STEP, repo: 'web' }, { ...STEP, repo: 'api' }, { ...STEP, repo: 'web' }];
    const repos = [{ name: 'api', worktree: '/ws/api', base: 'b0' }, { name: 'web', worktree: '/ws/web', base: 'b1' }];
    const played = runtime(scripted());
    await run(argsFor({ leg: 'build', nodes: ['implement'], repos, plan: { summary: 'four', steps }, remaining: { steps: [0, 1, 2, 3], gate: false, checks: [], verify: [] } }), played.rt);
    const at = (event: string) => played.timeline.indexOf(event);

    expect(at('end implement:0:implementer:api')).toBeLessThan(at('start implement:2:implementer:api'));
    expect(at('end implement:1:implementer:web')).toBeLessThan(at('start implement:3:implementer:web'));
    expect(at('start implement:1:implementer:web')).toBeLessThan(at('end implement:0:implementer:api'));
  });
});

describe('a refused plan', () => {
  const elsewhere: Answerer = () => ({ summary: 'web too', steps: [{ ...STEP, repo: 'web' }] });

  test('a refused first plan stops at the plan checkpoint, even on a straight run', async () => {
    const r = started({ straight: true });
    await leg(r, world(r, { plan: elsewhere }));
    expect(checkpointDue(r.record)).toBe('plan');
    expect(next(r.record)).toMatch(/^The plan was refused: step 0 changes web.* The plan checkpoint is due: `run-record\.mts checkpoint 12 plan`/);
    expect(() => args(r.record, '/plugin/scripts')).toThrow(/the plan checkpoint is due/);

    checkpoint(r.record, 'plan');
    expect(state(r.record)).toBe('waiting');
    expect(next(r.record)).toMatch(/^Waiting at the plan checkpoint\. The plan was refused: step 0 changes web.*a new launch, never a resume/);
  });

  test('a plan launched after a refusal is a new launch that carries the refusal to the planner', async () => {
    const r = started({ straight: true });
    const refused = await leg(r, world(r, { plan: elsewhere }));
    checkpoint(r.record, 'plan');
    note(r.record, 'keep to api', 'developer');
    const again = await leg(r, world(r));

    expect(again.printed.launch).not.toBe(refused.printed.launch);
    expect(again.printed.refusal).toEqual([expect.stringMatching(/^step 0 changes web/)]);
    expect(again.calls[0]!.prompt).toMatch(/keep to api[\s\S]*Your last plan broke the run's rules[\s\S]*step 0 changes web/);
    expect(view(r.record).plan).toMatchObject({ steps: [STEP] });
    expect([checkpointDue(r.record), view(r.record).nextLeg]).toEqual([null, 'build']);
  });
});

describe('the gate\'s rounds', () => {
  const gated = async (gates: { green: boolean; moved: boolean; fixable?: boolean; notNeeded?: string[] }[], rounds = 2, verify = 0) => {
    const played = runtime(scripted(gates));
    await run(argsFor({ leg: 'build', nodes: ['verify'], plan: PLANNED, remaining: { steps: [], gate: true, checks: [], verify: [] }, rounds, counters: { gateRound: 4, rounds: { verify, review: 0, judge: 0, prove: 0, live: 0 }, last: NO_ROUNDS } }), played.rt);
    return labels(played.calls);
  };

  test('the gate\'s fix rounds stop when the gate is green, when nothing moved, or at the cap', async () => {
    expect(await gated([GREEN])).toEqual(['gate:5']);
    expect(await gated([RED, GREEN])).toEqual(['gate:5', 'fix:verify:1', 'gate:6']);
    expect(await gated([BASE_RED])).toEqual(['gate:5']);
    expect(await gated([RED, BASE_RED])).toEqual(['gate:5', 'fix:verify:1', 'gate:6']);
    expect(await gated([RED, STILL, RED])).toEqual(['gate:5', 'fix:verify:1', 'gate:6']);
    expect(await gated([RED, RED, RED, RED])).toEqual(['gate:5', 'fix:verify:1', 'gate:6', 'fix:verify:2', 'gate:7']);

    const played = runtime(scripted([STILL, STILL, STILL]));
    const counters = { gateRound: 4, rounds: { verify: 0, review: 0, judge: 0, prove: 0, live: 0 }, last: NO_ROUNDS };
    await run(argsFor({ leg: 'fix', nodes: ['fix'], plan: PLANNED, rounds: 3, counters, gate: { round: 4, green: false, redOnChange: true } }), played.rt);
    expect(labels(played.calls)).toEqual(['fix:verify:1', 'gate:5']);
    const onBase = runtime(scripted());
    await run(argsFor({ leg: 'fix', nodes: ['fix'], plan: PLANNED, rounds: 3, counters, gate: { round: 4, green: false, redOnChange: false } }), onBase.rt);
    expect(labels(onBase.calls)).toEqual([]);
  });

  test('the workflow takes its rounds from the run, never a default of its own', async () => {
    expect(await gated([RED, RED], 0)).toEqual(['gate:5']);
    expect(await gated([RED, RED, RED], 2, 1)).toEqual(['gate:5', 'fix:verify:2', 'gate:6']);
    expect((await gated(Array(6).fill(RED), 4)).filter((l) => l.startsWith('fix'))).toHaveLength(4);
    const sources = fs.readdirSync(path.join(plugin, 'workflows', 'src')).map((f) => fs.readFileSync(path.join(plugin, 'workflows', 'src', f), 'utf-8'));
    expect(sources.filter((text) => /DEFAULT_FIX_ROUNDS/.test(text))).toEqual([]);
  });
});

describe('across launches', () => {
  const stillOpen: Answerer = (_, prompt) => ({ answers: [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => ({ id: m[1], status: 'open' })) });
  const reviewed: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' ? [FINDING] : [], notes: [] });

  /** A run whose gate's fix round moved nothing in the build leg, with one finding of the reviewer's left to fix. */
  const stalledGate = async (r: ReturnType<typeof started>) => {
    await leg(r, world(r));
    const breaks: Answerer = () => (write(r.worktree, { broken: 'x', 'a.rb': 'total = 99\n' }), { summary: 'done' });
    await leg(r, world(r, { implement: breaks, fix: () => ({ summary: 'tried' }), check: reviewed }));
  };

  test('a gate whose fix round moved nothing gets no fix round in a later leg while nothing else moves the code', async () => {
    const r = started({ straight: true, rounds: 3 });
    await stalledGate(r);
    const fix = await leg(r, world(r, { fix: () => ({ summary: 'tried' }) }));
    expect(fix.printed.counters).toMatchObject({ last: { verify: { moved: false } } });
    expect(labels(fix.calls).filter((l) => l.startsWith('fix:'))).toEqual(['fix:review:1']);
  });

  test('a gate whose fix round moved nothing gets its next round once another loop\'s round moved the code', async () => {
    const r = started({ straight: true, rounds: 2 });
    await stalledGate(r);
    const fix = await leg(r, world(r));
    expect(labels(fix.calls).filter((l) => l.startsWith('fix:'))).toEqual(['fix:review:1', 'fix:verify:2']);
    expect(view(r.record).roundFacts('verify')).toMatchObject({ spent: 2, moved: true });
  });

  test('a stalled gate that another loop\'s round gave new code still gets its round when the leg stops before it', async () => {
    const r = started({ straight: true, rounds: 3 });
    await stalledGate(r);
    const gateFixerDies: Answerer = (label) => (label.parts.node === 'verify' ? null : (write(r.worktree, { 'a.rb': 'total = 98\n' }), { summary: 'fixed' }));
    const cut = await leg(r, world(r, { fix: gateFixerDies }));
    expect(cut.result.stopped).toBe('fix:verify:2 gave no answer');
    expect(view(r.record).roundFacts('verify')).toMatchObject({ spent: 1, moved: null });
    expect(view(r.record).gateToFix).toBe(true);
  });

  test('a gate red only on the base does not stop a leg from fixing a break its own fixer causes', async () => {
    const contract = { version: 1, steps: { check: 'test ! -f broken', test: 'false' } };
    const r = started({ straight: true }, { 'relay.json': JSON.stringify(contract) });
    await leg(r, world(r));
    await leg(r, world(r, { check: reviewed }));
    let broke = false;
    const breaksOnce: Answerer = (label) => {
      if (label.parts.node === 'review' && !broke) {
        broke = true;
        write(r.worktree, { broken: 'x', 'a.rb': 'total = 77\n' });
      } else {
        write(r.worktree, { broken: '', 'a.rb': 'total = 78\n' });
        fs.rmSync(path.join(r.worktree, 'broken'));
      }
      return { summary: 'fixed' };
    };
    const fix = await leg(r, world(r, { fix: breaksOnce }));
    expect(fix.printed.gate).toMatchObject({ green: false, redOnChange: false });
    expect(labels(fix.calls).filter((l) => l.startsWith('fix:'))).toEqual(['fix:review:1', 'fix:verify:1']);
  });

  test('a proof from before a fix round that moved the code does not count, so the run goes back for a new one', async () => {
    const r = started({ straight: true });
    await leg(r, world(r));
    await leg(r, world(r, { check: reviewed }));
    const proverDies: Answerer = (label) => (label.parts.agent === 'prover' ? null : { findings: [] });
    const cut = await leg(r, world(r, { check: proverDies }));
    expect(cut.result.stopped).toBe('the checks did not all finish');
    expect(view(r.record).nextLeg).toBe('build');
    const proof = await leg(r, world(r));
    expect(labels(proof.calls)).toEqual(['check:prove:prover:all']);
    expect(state(r.record)).toBe('finished');
  });

  test('a leg launched again after it stopped is a new launch, handed the rounds and steps the record already holds', async () => {
    const r = started({ straight: true, rounds: 1 });
    await leg(r, world(r));
    let n = 50;
    const breaks: Answerer = () => (write(r.worktree, { broken: 'x', 'a.rb': `total = ${++n}\n` }), { summary: 'done' });
    const tries: Answerer = () => (write(r.worktree, { 'a.rb': `total = ${++n}\n` }), { summary: 'tried' });
    const judgeDies: Answerer = (label) => (label.parts.agent === 'judge' ? null : { findings: [] });
    const first = await leg(r, world(r, { implement: breaks, fix: tries, check: judgeDies }));
    expect(first.result.stopped).toBe('the checks did not all finish');

    const again = await leg(r, world(r, { implement: breaks, fix: tries }));
    expect(again.printed.launch).not.toBe(first.printed.launch);
    expect(again.printed.counters).toMatchObject({ rounds: { verify: 1 } });
    expect(kinds(again.calls).filter((k) => k === 'implement' || k === 'fix')).toEqual([]);
    expect(view(r.record).rounds('verify')).toBe(1);
  });

  test('a blocking finding no verifier answered is verified by the next launch before the run can finish', async () => {
    const r = started({ straight: true });
    await leg(r, world(r));
    const cut = await leg(r, world(r, { check: reviewed, verdict: () => null }));
    expect(cut.result.stopped).toBe('verdict:1 gave no answer');
    expect(view(r.record).nextLeg).toBe('build');
    const verified = await leg(r, world(r));
    expect(labels(verified.calls)).toEqual(['verdict:1']);
    expect(verified.calls[0]!.prompt).toContain('- F1 (high, reviewer) a.rb:1: the total is wrong');
    expect(view(r.record).fixable().map((f) => f.id)).toEqual(['F1']);

    const s = started({ straight: true });
    await leg(s, world(s));
    const proverDies: Answerer = (label) => (label.parts.agent === 'prover' ? null : reviewed(label, ''));
    await leg(s, world(s, { check: proverDies }));
    const proved = await leg(s, world(s));
    expect(labels(proved.calls)).toEqual(['check:prove:prover:all', 'verdict:1']);
    expect(view(s.record).fixable().map((f) => f.id)).toEqual(['F1']);
  });

  test('a build leg launched again sends out only the checks that have not answered since the change', async () => {
    const r = started({ straight: true });
    await leg(r, world(r));
    const securityDies: Answerer = (label) => (label.parts.agent === 'security' ? null : reviewed(label, ''));
    await leg(r, world(r, { check: securityDies }));
    const again = await leg(r, world(r, { check: reviewed }));
    expect(labels(again.calls)).toEqual(['check:review:security:all', 'verdict:1']);
    expect(view(r.record).fixable().map((f) => f.id)).toEqual(['F1']);
  });

  test('a fix round cut short before its recheck leaves its node the rounds it has left', async () => {
    const r = started({ straight: true });
    await leg(r, world(r));
    await leg(r, world(r, { check: reviewed }));
    const cut = await leg(r, world(r, { recheck: () => null }));
    expect(cut.result.stopped).toBe('the rechecks did not all finish');
    expect(view(r.record).nextLeg).toBe('fix');
    const resumed = await leg(r, world(r));
    expect(labels(resumed.calls).filter((l) => l.startsWith('fix:'))).toEqual(['fix:review:2']);
    expect(state(r.record)).toBe('finished');
  });

  test('a fix round that changed nothing has shown no progress, even cut short before its recheck', async () => {
    const r = started({ straight: true, rounds: 3 });
    await leg(r, world(r));
    await leg(r, world(r, { check: reviewed }));
    const cut = await leg(r, world(r, { fix: () => ({ summary: 'tried' }), recheck: () => null }));
    expect(cut.result.stopped).toBe('the rechecks did not all finish');
    expect(view(r.record).nextLeg).toBeNull();
    expect(view(r.record).stop('review')).toBe('no-progress');
  });

  test('a node whose last fix round fixed none gets no round in a later fix leg', async () => {
    const r = started({ straight: true, rounds: 3 });
    await leg(r, world(r));
    await leg(r, world(r, { check: reviewed }));
    const provedAgain: Answerer = (label) => ({ findings: label.parts.agent === 'prover' ? [{ severity: 'high', where: 'b.rb:1', what: 'new' }] : [] });
    await leg(r, world(r, { recheck: stillOpen, check: provedAgain }));
    const next = await leg(r, world(r, { recheck: stillOpen }));
    expect(next.printed.counters).toMatchObject({ last: { review: { progress: false }, prove: { progress: null } } });
    expect(labels(next.calls).filter((l) => l.startsWith('fix:'))).toEqual(['fix:prove:1']);
  });
});

describe('the checks', () => {
  test('a change to tests and docs alone sends out no security check, and the run finishes without one', async () => {
    const r = started({ straight: true });
    await leg(r, world(r));
    const docs: Answerer = () => (write(r.worktree, { 'docs/total.md': 'the total\n', 'spec/total_spec.rb': 'it adds\n' }), { summary: 'wrote docs/total.md and spec/total_spec.rb' });
    const build = await leg(r, world(r, { implement: docs }));
    expect(labels(build.calls).filter((l) => l.startsWith('check:')).sort()).toEqual(['check:judge:judge:all', 'check:prove:prover:all', 'check:review:reviewer:api', 'check:review:rules:all']);
    expect(build.ingested.refused).toEqual([]);
    expect(view(r.record).finished('review')).toBe(true);
    expect(state(r.record)).toBe('finished');
  });

  test('a change to code that ships sends out the security check', async () => {
    const r = started({ straight: true });
    await leg(r, world(r));
    const build = await leg(r, world(r));
    expect(labels(build.calls)).toContain('check:review:security:all');
  });

  test('every needed check starts at once, and the verifier sees only new high and medium findings', async () => {
    const repos = [{ name: 'api', worktree: '/ws/api', base: 'b0' }, { name: 'web', worktree: '/ws/web', base: 'b1' }];
    const reported: Answerer = (label) => ({
      findings: label.parts.agent === 'reviewer' && label.parts.repo === 'api'
        ? [{ severity: 'high', where: 'a.rb:1', what: 'one' }, { severity: 'low', where: 'a.rb:2', what: 'two' }, { severity: 'medium', where: 'a.rb:3', what: 'three' }]
        : label.parts.agent === 'judge' ? [{ severity: 'low', where: 'a.rb:4', what: 'four' }] : [],
    });
    const played = runtime(scripted([], { check: reported }));
    const old = finding('F1', 'review', 'reviewer', 'api');
    await run(argsFor({ leg: 'build', nodes: ['review', 'judge', 'prove'], repos, plan: PLANNED, findings: [old], remaining: { steps: [], gate: false, verify: [], checks: ['check:review:reviewer:api', 'check:review:reviewer:web', 'check:review:rules:all', 'check:review:security:all', 'check:judge:judge:all', 'check:prove:prover:all'] } }), played.rt);

    const checks = played.timeline.filter((e) => e.includes(' check:'));
    expect(checks.slice(0, 6).every((e) => e.startsWith('start'))).toBe(true);
    expect(labels(played.calls).slice(0, 6).sort()).toEqual([
      'check:judge:judge:all', 'check:prove:prover:all', 'check:review:reviewer:api', 'check:review:reviewer:web',
      'check:review:rules:all', 'check:review:security:all',
    ]);
    const verifier = played.calls.filter((c) => c.label === 'verdict:1');
    expect(verifier).toHaveLength(1);
    const named = [...verifier[0]!.prompt.matchAll(/^- (\S+) \(/gm)].map((m) => m[1]);
    expect(named).toEqual(['review:reviewer:api:0', 'review:reviewer:api:2']);
  });

  test('a verdict reaches the finding its own launch reported, even at a place an earlier finding had', async () => {
    const r = started({ straight: true });
    const proved = (what: string): Answerer => (label) => ({ findings: label.parts.agent === 'prover' ? [{ severity: 'high', where: 'a.rb:1', what }] : [] });
    const refuteAll: Answerer = (_, prompt) => ({ verdicts: Object.fromEntries([...prompt.matchAll(/^- (\S+) \(/gm)].map((m) => [m[1], { refutedBy: 'a.rb:1' }])) });
    const stillOpen: Answerer = (_, prompt) => ({ answers: [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => ({ id: m[1], status: 'open' })) });
    await leg(r, world(r));
    await leg(r, world(r, { check: proved('the total is wrong') }));
    await leg(r, world(r, { recheck: stillOpen, check: proved('the name is wrong'), verdict: refuteAll }));

    expect(view(r.record).findings.map((f) => [f.id, f.place, f.verdict, f.open])).toEqual([
      ['F1', 'prove:prover:all:0', 'holds', true],
      ['F2', 'prove:prover:all:0', 'refuted', false],
    ]);
  });

  test('only what the verifier upheld reaches the fixer', async () => {
    const r = started({ straight: true });
    const two = [FINDING, { ...FINDING, where: 'a.rb:2', what: 'the name is wrong' }];
    const reported: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' ? two : [] });
    const refuteSecond: Answerer = (_, prompt) => ({
      verdicts: Object.fromEntries([...prompt.matchAll(/^- (\S+) \(/gm)].map((m) => [m[1], m[1]!.endsWith(':1') ? { refutedBy: 'a.rb:1' } : {}])),
    });
    await leg(r, world(r));
    await leg(r, world(r, { check: reported, verdict: refuteSecond }));
    const fix = await leg(r, world(r));

    const fixers = fix.calls.filter((c) => c.label.startsWith('fix:review'));
    expect(fixers).toHaveLength(1);
    expect(fixers[0]!.prompt).toContain('F1 (high, reviewer) a.rb:1: the total is wrong');
    expect(fixers[0]!.prompt).not.toContain('F2');
  });
});

describe('the fix rounds', () => {
  const fixing = (findings: Handed[], more: Partial<Record<string, Answerer>> = {}, gates: { green: boolean; moved: boolean; fixable?: boolean; notNeeded?: string[] }[] = [], rounds = 3, counted = 0) => {
    const played = runtime(scripted(gates, more));
    const counters = { gateRound: 2, rounds: { verify: 0, review: counted, judge: 0, prove: 0, live: 0 }, last: NO_ROUNDS };
    return run(argsFor({ leg: 'fix', nodes: ['fix'], plan: PLANNED, findings, rounds, counters, gate: { round: 2, green: true, redOnChange: false } }), played.rt).then(() => played.calls);
  };

  test('a finding is rechecked by its node\'s rechecker, else by the agent that reported it', async () => {
    const calls = await fixing([finding('F1', 'review', 'rules'), finding('F2', 'review', 'reviewer', 'api'), finding('F3', 'judge', 'judge'), finding('F4', 'prove', 'prover')]);
    const rechecks = calls.filter((c) => c.label.startsWith('recheck'));
    expect(rechecks.map((c) => [c.label, c.options.agentType])).toEqual([
      ['recheck:review:reviewer:all:1', 'relay:reviewer'],
      ['recheck:review:reviewer:api:1', 'relay:reviewer'],
      ['recheck:judge:judge:all:1', 'relay:judge'],
      ['recheck:prove:prover:all:1', 'relay:prover'],
    ]);
    expect(recheckerOf(finding('F5', 'verify', 'fixer'))).toBe('fixer');
  });

  test('a node\'s rounds stop when nothing blocking is open, when a round fixed none, or at the cap', async () => {
    const two = [finding('F1', 'review', 'reviewer', 'api'), finding('F2', 'review', 'reviewer', 'api')];
    const fixes = (calls: { label: string }[]) => labels(calls as any).filter((l) => l.startsWith('fix:'));
    const none: Answerer = (_, prompt) => ({ answers: [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => ({ id: m[1], status: 'open' })) });
    const onlyF1: Answerer = (_, prompt) => ({ answers: [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => ({ id: m[1], status: m[1] === 'F1' ? 'fixed' : 'open' })) });

    expect(fixes(await fixing(two))).toEqual(['fix:review:1']);
    expect(fixes(await fixing(two, { recheck: none }))).toEqual(['fix:review:1']);
    expect(fixes(await fixing(two, {}, [{ green: true, moved: false, fixable: false, notNeeded: [] }]))).toEqual(['fix:review:1']);
    expect(fixes(await fixing(two, { recheck: onlyF1 }, [], 2))).toEqual(['fix:review:1', 'fix:review:2']);
    expect(fixes(await fixing(two, { recheck: onlyF1 }, [], 2, 1))).toEqual(['fix:review:2']);
  });

  test('the prover proves again only when a round moved HEAD after its proof', async () => {
    const one = [finding('F1', 'review', 'reviewer', 'api')];
    expect(labels(await fixing(one, {}, [GREEN])).at(-1)).toBe('check:prove:prover:all');
    expect(labels(await fixing(one, {}, [{ green: true, moved: false, fixable: false, notNeeded: [] }]))).not.toContain('check:prove:prover:all');
  });
});

describe('a launch', () => {
  test('a launch with a missing or unknown argument is refused before any agent starts', async () => {
    const { key, ...missing } = argsFor();
    for (const wrong of [missing, { ...argsFor(), extra: 1 }, { ...argsFor(), leg: 'deploy' }, { ...argsFor(), rounds: 99 }, undefined]) {
      const played = runtime(scripted());
      await expect(run(wrong, played.rt)).rejects.toThrow(/relay:build-nodes refused its arguments|was given none/);
      expect(played.calls).toEqual([]);
    }
    expect(key).toBe('12');
  });
});

const LIVE_LINE = { id: 'L1', title: 'the total', role: 'staging', environment: 'shared' as const, access: 'read' as const, run: ['true'], expect: { exit: 0, stdout: '.' } };

/** The calls of a build leg whose design has a live line. */
async function liveCalls() {
  const played = runtime(scripted());
  await run(argsFor({ leg: 'build', nodes: ['live'], plan: PLANNED, live: [LIVE_LINE], remaining: { steps: [], gate: false, checks: ['check:live:live-checker:all'], verify: [] } }), played.rt);
  return played.calls;
}

describe('the agents', () => {
  const dispatched = async () => {
    const r = started({ straight: true });
    const reported: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' ? [FINDING] : [] });
    const planned: Answerer = () => ({ summary: 'tests first', steps: [{ ...STEP, agent: 'test-author' }, STEP] });
    const calls = [
      ...(await leg(r, world(r, { plan: planned }))).calls,
      ...(await leg(r, world(r, { check: reported }))).calls,
      ...(await leg(r, world(r))).calls,
      ...await liveCalls(),
    ];
    return calls;
  };

  test('every agent either workflow dispatches has a file, and every file is dispatched', async () => {
    const types = new Set([...(await dispatched()).map((c) => c.options.agentType!), ...await driveDispatched()]);
    const files = fs.readdirSync(path.join(plugin, 'agents')).map((f) => `relay:${f.replace(/\.md$/, '')}`);
    expect([...types].sort()).toEqual(files.sort());
  });

  test('an agent\'s model is set in its file alone', async () => {
    for (const file of fs.readdirSync(path.join(plugin, 'agents'))) {
      expect(fs.readFileSync(path.join(plugin, 'agents', file), 'utf-8'), file).toMatch(/^---\n[\s\S]*?^model: (?:opus|sonnet|haiku)\n[\s\S]*?^---\n/m);
    }
    expect((await dispatched()).filter((c) => 'model' in c.options)).toEqual([]);
    const walk = (dir: string): string[] => fs.statSync(path.join(plugin, dir)).isDirectory()
      ? fs.readdirSync(path.join(plugin, dir)).flatMap((f) => walk(path.join(dir, f)))
      : [dir];
    const shipped = ['scripts', 'hooks', 'workflows'].flatMap(walk);
    const naming = shipped.filter((file) => /\b(?:opus|sonnet|haiku|fable)\b|\bmodel\s*:/i.test(fs.readFileSync(path.join(plugin, file), 'utf-8')));
    expect(naming).toEqual([]);
  });
});

describe('a gate step that writes a file', () => {
  test('a run whose gate step writes a file the repository does not ignore ends, its prover asked once', async () => {
    for (const rounds of [0, 2]) {
      const r = started({ straight: true, rounds }, { 'relay.json': JSON.stringify({ version: 1, steps: { check: 'echo ran > report.txt' } }) });
      const asked: string[] = [];
      for (let launch = 0; launch < 4 && state(r.record) !== 'finished'; launch++) asked.push(...labels((await leg(r, world(r))).calls).filter((l) => l.startsWith('check:prove')));
      expect(state(r.record), `rounds ${rounds}`).toBe('finished');
      expect(asked, `rounds ${rounds}`).toEqual(['check:prove:prover:all']);
    }
  }, 60_000);
});
