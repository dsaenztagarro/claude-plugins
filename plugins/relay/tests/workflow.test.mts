// The build-nodes workflow and the record read one flow: the order a run
// takes, when its rounds stop, what each agent is handed, and how a start
// picks up the answers the run already holds. Every start runs the flow from
// the top, a step with an answer starts no agent, and the record says what
// comes next by running the same flow with no agent. Without these rules the
// order would be written again beside the flow, a run that stopped would ask
// its agents twice, and a fix round could run on a finding nobody checked or
// past the run's cap.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { labelOf } from '../scripts/run/labels.mts';
import { approve, args, next, note, publicationOf, state } from '../scripts/run/lifecycle.mts';
import { round } from '../scripts/gate.mts';
import { contentOf } from '../scripts/run/content.mts';
import { view } from '../scripts/run/view.mts';
import { stillOpen as stillOpenText } from '../scripts/run/findings.mts';
import type { Handed } from '../workflows/src/args.mts';
import { flow } from '../workflows/src/flow.mts';
import { replay } from '../workflows/src/runtime.mts';
import { start } from '../workflows/src/start.mts';
import { FINDING, answer, launched, planned, run as started, write } from './run-fixture.mts';
import { driveDispatched, inputFor, kinds, labels, runtime, startAll, startRun, world, type Answerer } from './workflow-harness.mts';

const plugin = path.resolve(import.meta.dirname, '..');
const STEP = { agent: 'implementer', repo: 'api', step: 'add the total' };
const PLANNED = { summary: 'one step', steps: [STEP] };

const RED = { green: false, moved: true, fixable: true, notNeeded: [] };
const STILL = { green: false, moved: false, fixable: true, notNeeded: [] };
const GREEN = { green: true, moved: true, fixable: false, notNeeded: [] };
/** Red only on steps red on the base too: nothing of the change's to fix. */
const BASE_RED = { green: false, moved: true, fixable: false, notNeeded: [] };

/** Answers for a run that is not on disk: the gate as `gates` says, round by round. */
function scripted(gates: { green: boolean; moved: boolean; fixable?: boolean; notNeeded?: string[] }[] = [], more: Partial<Record<string, Answerer>> = {}): Answerer {
  let gate = 0;
  return (label, prompt) => {
    if (more[label.kind]) return more[label.kind]!(label, prompt);
    switch (label.kind) {
      case 'plan':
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

const reviewed: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' ? [FINDING] : [], notes: [] });
const stillOpen: Answerer = (_, prompt) => ({ answers: [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => ({ id: m[1], status: 'open' })) });

/** The content the record hands with a gate round and with each check answered on it. */
const ON = { api: 'c1' };

/** The answers of a run planned and implemented, with its first gate round as `gate` says. */
const builtTo = (gate = GREEN): Handed[] => [
  { label: 'plan:1', answer: PLANNED },
  { label: 'implement:0:implementer:api', answer: {} },
  { label: 'gate:1', answer: { ...gate, contents: ON } },
];

describe('one flow from the top', () => {
  test('a step the launch is handed an answer for starts no agent', async () => {
    const r = started();
    planned(r, true);
    const resumed = await startRun(r, world(r), { straight: true });
    expect(resumed.printed.handed).toContainEqual({ label: 'plan:1', answer: expect.objectContaining({ steps: [expect.objectContaining({ repo: 'api' })] }) });
    expect(labels(resumed.calls)).not.toContain('plan:1');
    expect(labels(resumed.calls)[0]).toBe('implement:0:implementer:api');
  });

  test('a step that answers nothing ends the launch', async () => {
    const played = runtime(scripted([], { implement: () => null }));
    const result = await startAll(inputFor(), played.rt);
    expect(labels(played.calls)).toEqual(['plan:1', 'implement:0:implementer:api']);
    expect(result).toMatchObject({ done: false, next: ['implement:0:implementer:api'] });
  });

  test('the record names the next step by running the workflow\'s own flow with no agent', async () => {
    const r = started();
    planned(r);
    approve(r.record);
    const progress = view(r.record).progress;
    expect(progress.next).toEqual(['implement:0:implementer:api']);
    expect(progress).toEqual(replay(flow(view(r.record).input('-', false))));
    expect(next(r.record)).toMatch(/^The run goes on from the top: start relay:build-nodes with the arguments `run-record\.mts args 12` prints\. It asks implement:0:implementer:api,/);
    const first = await startRun(r, world(r), { straight: true });
    expect(first.calls[0]!.label).toBe(progress.next[0]);
  });

  test('a launch started again after it stopped asks only the steps with no answer', async () => {
    const r = started({ rounds: 1 });
    const judgeDies: Answerer = (label) => (label.parts.agent === 'judge' ? null : { findings: [] });
    const first = await startRun(r, world(r, { check: judgeDies }), { straight: true });
    expect(first.result).toMatchObject({ done: false, next: ['check:judge:judge:all:1'] });
    const again = await startRun(r, world(r), { straight: true });
    expect(again.printed.launch).toBe(first.printed.launch);
    expect(labels(again.calls)).toEqual(['check:judge:judge:all:1']);
    expect(state(r.record)).toBe('finished');
  });

  test('a run started again in another session goes on under the same launch id', async () => {
    const r = started();
    const dies: Answerer = (label) => (label.kind === 'gate' ? null : world(r)(label, ''));
    const first = await startRun(r, dies, { straight: true, session: 'session-a' });
    const second = await startRun(r, world(r), { straight: true, session: 'session-b' });
    expect(second.printed.launch).toBe(first.printed.launch);
    expect(labels(second.calls)[0]).toBe('gate:1');
    expect(view(r.record).launch?.started).toMatchObject({ sessionId: 'session-b' });
    expect(state(r.record)).toBe('finished');
  });

  test('a wait the run already went past is not asked again', async () => {
    const r = started();
    const gateDies: Answerer = (label) => (label.kind === 'gate' ? null : world(r)(label, ''));
    await startRun(r, gateDies, { straight: true });
    expect(view(r.record).progressFor(false).wait).toBeNull();
    const after = await startRun(r, world(r));
    expect(after.result.wait).toBeUndefined();
    expect(labels(after.calls)[0]).toBe('gate:1');
    expect(state(r.record)).toBe('finished');
  });

  test('an answer from another agent type than its label names does not stand', () => {
    const r = started();
    const launch = launched(r, true);
    answer(r, launch, 'plan:1', 'implementer', PLANNED);
    expect(view(r.record).progress.next).toEqual(['plan:1']);
    expect(view(r.record).refused).toEqual(['plan:1: answered by relay:implementer, not relay:planner']);
    answer(r, launch, 'plan:1', 'planner', PLANNED);
    expect(view(r.record).progressFor(true).next).toEqual(['implement:0:implementer:api']);
  });

  test('a launch whose script or arguments differ from what the record would print is not refused', () => {
    const r = started();
    const printed = args(r.record, '/plugin/scripts', true);
    r.record.append('workflow-started', { name: 'a-copy-of-build-nodes', args: { ...printed, handed: [], straight: true, kind: 'bug', extra: 1 } });
    answer(r, printed, 'plan:1', 'planner', PLANNED);
    expect(view(r.record).plan).toMatchObject({ steps: [STEP] });
    expect(view(r.record).progressFor(true).next).toEqual(['implement:0:implementer:api']);
  });
});

describe('the order of a run', () => {
  test('the flow plans, implements, gates, checks, verifies, then fixes', async () => {
    const r = started();
    const played = await startRun(r, world(r, { check: (label) => (label.parts.pass === '1' ? reviewed(label, '') : { findings: [] }) }), { straight: true });
    expect([...new Set(kinds(played.calls))]).toEqual(['plan', 'implement', 'gate', 'check', 'verdict', 'fix', 'recheck']);
    expect(labels(played.calls).slice(-4)).toEqual(['fix:review:1', 'gate:2', 'recheck:review:reviewer:api:1', 'check:prove:prover:all:2']);
    expect(view(r.record).refused).toEqual([]);
    expect(state(r.record)).toBe('finished');
  });

  test('a plan that breaks a rule is asked for once more, then waits for a note', async () => {
    const elsewhere = { summary: 'web too', steps: [{ ...STEP, repo: 'web' }] };
    const once = runtime(scripted([], { plan: (() => { let n = 0; return () => (n++ ? PLANNED : elsewhere); })() }));
    expect((await startAll(inputFor(), once.rt)).done).toBe(true);
    expect(labels(once.calls).slice(0, 2)).toEqual(['plan:1', 'plan:2']);
    expect(once.calls[1]!.prompt).toContain('step 0 changes web, which is not one of the run\'s repositories');

    const twice = runtime(scripted([], { plan: () => elsewhere }));
    expect(await startAll(inputFor(), twice.rt)).toMatchObject({ done: false, wait: 'plan' });
    expect(labels(twice.calls)).toEqual(['plan:1', 'plan:2']);
  });

  test('a repository\'s steps run in order, and repositories run together', async () => {
    const steps = [{ ...STEP, repo: 'api' }, { ...STEP, repo: 'web' }, { ...STEP, repo: 'api' }, { ...STEP, repo: 'web' }];
    const repos = [{ name: 'api', worktree: '/ws/api', base: 'b0' }, { name: 'web', worktree: '/ws/web', base: 'b1' }];
    const played = runtime(scripted([], { plan: () => ({ summary: 'four', steps }) }));
    await startAll(inputFor({ repos }), played.rt);
    const at = (event: string) => played.timeline.indexOf(event);

    expect(at('end implement:0:implementer:api')).toBeLessThan(at('start implement:2:implementer:api'));
    expect(at('end implement:1:implementer:web')).toBeLessThan(at('start implement:3:implementer:web'));
    expect(at('start implement:1:implementer:web')).toBeLessThan(at('end implement:0:implementer:api'));
  });
});

describe('the checkpoints', () => {
  const elsewhere: Answerer = () => ({ summary: 'web too', steps: [{ ...STEP, repo: 'web' }] });

  test('a refused plan waits at the plan checkpoint, even on a straight start', async () => {
    const r = started();
    await startRun(r, world(r, { plan: elsewhere }), { straight: true });
    expect(state(r.record)).toBe('waiting');
    expect(view(r.record).planRefusal).toEqual([expect.stringMatching(/^step 0 changes web/)]);
    expect(next(r.record)).toMatch(/^Waiting at the plan checkpoint\. The plan was refused: step 0 changes web.*`run-record\.mts note 12/);
    expect(() => args(r.record, '/plugin/scripts', true)).toThrow(/waits at the plan checkpoint/);
    expect(() => approve(r.record)).toThrow(/approving it would have it refused again/);
  });

  test('a note on a refused plan asks the planner again with the refusal and the note', async () => {
    const r = started();
    await startRun(r, world(r, { plan: elsewhere }), { straight: true });
    note(r.record, 'keep to api', 'developer');
    const again = await startRun(r, world(r), { straight: true });
    expect(again.calls[0]!.label).toBe('plan:3');
    expect(again.calls[0]!.prompt).toMatch(/keep to api[\s\S]*Your last plan broke the run's rules[\s\S]*step 0 changes web/);
    expect(view(r.record).plan).toMatchObject({ steps: [STEP] });
    expect(state(r.record)).toBe('finished');
  });

  test('a run waits where a start that stops for a person would, for every verb alike, whatever the last start was', async () => {
    const r = started();
    await startRun(r, world(r, { implement: () => null }), { straight: true, session: 'session-a' });
    expect(view(r.record).waitingAt).toBe('plan');
    expect(() => args(r.record, '/plugin/scripts', false)).toThrow(/waits at the plan checkpoint[\s\S]*run-record\.mts approve/);
    expect(args(r.record, '/plugin/scripts', true).straight).toBe(true);
    approve(r.record);
    expect(view(r.record).waitingAt).toBeNull();
    expect(args(r.record, '/plugin/scripts', false).straight).toBe(false);
  });

  test('a person\'s run waits at the plan until an approval or a note, and a note asks the planner again', async () => {
    const r = started();
    const first = await startRun(r, world(r));
    expect([labels(first.calls), first.result.wait]).toEqual([['plan:1'], 'plan']);
    expect(view(r.record).waitingAt).toBe('plan');
    note(r.record, 'name it total', 'developer');
    const replanned = await startRun(r, world(r));
    expect(labels(replanned.calls)).toEqual(['plan:2']);
    expect(replanned.calls[0]!.prompt).toMatch(/The plan this one replaces[\s\S]*name it total/);
    approve(r.record);
    const built = await startRun(r, world(r));
    expect(labels(built.calls)[0]).toBe('implement:0:implementer:api');
    expect(state(r.record)).toBe('finished');
  });

  test('a person\'s run waits at the findings while a fix round is due, and goes on once approved', async () => {
    const r = started();
    await startRun(r, world(r));
    approve(r.record);
    const built = await startRun(r, world(r, { check: reviewed }));
    expect(built.result.wait).toBe('findings');
    expect(view(r.record).fixable().map((f) => f.id)).toEqual(['F1']);
    note(r.record, 'mind the rounding', 'developer');
    approve(r.record);
    const fixed = await startRun(r, world(r, { check: () => ({ findings: [] }) }));
    expect(labels(fixed.calls)[0]).toBe('fix:review:1');
    expect(fixed.calls[0]!.prompt).toContain('mind the rounding');
    expect(state(r.record)).toBe('finished');
  });
});

describe('the gate\'s rounds', () => {
  const gated = async (gates: { green: boolean; moved: boolean; fixable?: boolean; notNeeded?: string[] }[], rounds = 2) => {
    const played = runtime(scripted(gates));
    await startAll(inputFor({ rounds, handed: builtTo().slice(0, 2) }), played.rt);
    return labels(played.calls).filter((l) => l.startsWith('gate') || l.startsWith('fix:verify')).slice(0, 5);
  };

  test('the gate\'s fix rounds stop when the gate is green, when nothing moved, or at the cap', async () => {
    expect(await gated([GREEN])).toEqual(['gate:1']);
    expect(await gated([RED, GREEN])).toEqual(['gate:1', 'fix:verify:1', 'gate:2']);
    expect(await gated([BASE_RED])).toEqual(['gate:1']);
    expect(await gated([RED, BASE_RED])).toEqual(['gate:1', 'fix:verify:1', 'gate:2']);
    expect(await gated([RED, STILL, RED])).toEqual(['gate:1', 'fix:verify:1', 'gate:2']);
    expect(await gated([RED, RED, RED, RED])).toEqual(['gate:1', 'fix:verify:1', 'gate:2', 'fix:verify:2', 'gate:3']);
  });

  test('the workflow takes its rounds from the run, never a default of its own', async () => {
    expect(await gated([RED, RED], 0)).toEqual(['gate:1']);
    expect((await gated(Array(6).fill(RED), 4)).filter((l) => l.startsWith('fix'))).toHaveLength(2);
    const sources = fs.readdirSync(path.join(plugin, 'workflows', 'src')).map((f) => fs.readFileSync(path.join(plugin, 'workflows', 'src', f), 'utf-8'));
    expect(sources.filter((text) => /DEFAULT_FIX_ROUNDS/.test(text))).toEqual([]);
  });

  test('a gate whose fix round moved nothing gets its next round once another loop\'s round moved the code', async () => {
    const r = started({ rounds: 2 });
    let n = 30;
    let gateFixes = 0;
    const breaks: Answerer = () => (write(r.worktree, { broken: 'x', 'a.rb': `total = ${++n}\n` }), { summary: 'done' });
    // The gate's first fix moves nothing; the reviewer's fix moves the code and leaves the break; the gate's next fix mends it.
    const tries: Answerer = (label) => {
      if (label.parts.node === 'verify' && gateFixes++ === 0) return { summary: 'tried' };
      write(r.worktree, { 'a.rb': `total = ${++n}\n` });
      if (label.parts.node === 'verify') fs.rmSync(path.join(r.worktree, 'broken'));
      return { summary: 'fixed' };
    };
    const played = await startRun(r, world(r, { implement: breaks, fix: tries, check: (label) => (label.parts.pass === '1' ? reviewed(label, '') : { findings: [] }) }), { straight: true });
    expect(labels(played.calls).filter((l) => l.startsWith('fix:'))).toEqual(['fix:verify:1', 'fix:review:1', 'fix:verify:2']);
    expect(view(r.record).roundFacts('verify')).toMatchObject({ spent: 2 });
  });
});

describe('a step whose result the record reads from a file', () => {
  const LIVE = { id: 'L1', title: 'the total', role: 'staging', environment: 'shared' as const, access: 'read' as const, run: ['true'], expect: { exit: 0, stdout: '.' } };
  const live = { nodes: ['review', 'judge', 'prove', 'live'], live: [LIVE] };
  const checked = (red: { line: string; what: string }[]): Handed[] => [
    ...builtTo(),
    ...['check:review:reviewer:api:1', 'check:review:rules:all:1', 'check:review:security:all:1', 'check:judge:judge:all:1', 'check:prove:prover:all:1'].map((label) => ({ label, answer: { findings: [], content: ON } })),
    { label: 'check:live:live-checker:all:1', answer: { runs: Object.fromEntries(red.map((x) => [x.line, { contents: ON, state: 'red', what: x.what }])), content: ON } },
  ];

  test('a step whose result the record reads from a file ends the start once an agent answered it', async () => {
    const lying: Answerer = (label, prompt) => (label.kind === 'gate' ? { ...RED, green: true, fixable: false } : scripted()(label, prompt));
    const gate = runtime(lying);
    expect(await start(inputFor({ handed: builtTo().slice(0, 2) }), gate.rt)).toMatchObject({ done: false, next: [], read: ['gate:1'] });
    expect(labels(gate.calls)).toEqual(['gate:1']);

    const reported = runtime(scripted([], { check: (label) => ({ findings: label.parts.agent === 'reviewer' ? [FINDING] : [] }) }));
    expect(await start(inputFor({ ...live, handed: builtTo() }), reported.rt)).toMatchObject({ done: false, read: ['check:live:live-checker:all:1'] });
    expect(labels(reported.calls)).not.toContain('verdict:1');

    const fixed: Handed[] = [...checked([{ line: 'L1', what: 'red' }]), { label: 'fix:live:1', answer: {} }, { label: 'gate:2', answer: { ...GREEN, contents: { api: 'c2' } } }];
    const recheck = runtime(scripted());
    expect(await start(inputFor({ ...live, handed: fixed }), recheck.rt)).toMatchObject({ done: false, read: ['recheck:live:live-checker:all:1'] });
    expect(labels(recheck.calls)).toEqual(['recheck:live:live-checker:all:1']);
  });

  test('the flow and the record ask one rule which steps the record reads from a file', () => {
    const flowSource = fs.readFileSync(path.join(plugin, 'workflows', 'src', 'flow.mts'), 'utf-8');
    const viewSource = fs.readFileSync(path.join(plugin, 'scripts', 'run', 'view.mts'), 'utf-8');
    expect(flowSource).toMatch(/\breadFromFile\([^)]*\)\)[\s\S]{0,300}throw new Stopped/);
    expect(viewSource).toMatch(/\breadFromFile\(/);
    expect([flowSource, viewSource].filter((text) => /\.kind === 'gate'|parts\.node === 'live'/.test(text))).toEqual([]);
  });
});

describe('an agent that does its work and dies before answering', () => {
  test('a fix is credited by the content the rounds ran on, whichever agent of the gate or the fixer died after its work', async () => {
    for (const dies of ['gate', 'fix'] as const) {
      const r = started();
      const checks: Answerer = (label) => (label.parts.pass === '1' ? reviewed(label, '') : { findings: [] });
      let killed = false;
      const dying: Answerer = (label, prompt) => {
        const worked = world(r, { check: checks })(label, prompt);
        const late = dies === 'gate' ? label.kind === 'gate' && label.parts.round === '2' : label.kind === 'fix' && label.parts.node === 'review';
        if (!late || killed) return worked;
        killed = true;
        return null;
      };
      for (let starts = 0; starts < 6 && !view(r.record).progress.done; starts++) await startRun(r, killed ? world(r, { check: checks }) : dying, { straight: true });
      const v = view(r.record);
      expect(v.findings.map((f) => [f.id, f.open]), dies).toEqual([['F1', false]]);
      expect(v.progress.steps.map((s) => s.label), dies).toContain('check:prove:prover:all:2');
      expect(v.state, dies).toBe('finished');
    }
  }, 60_000);
});

describe('a gate round the session runs', () => {
  test('a proof answered on content a check left stands on the gate round the session runs on that content', async () => {
    const r = started();
    const leaves: Answerer = (label) => {
      if (label.parts.agent === 'prover') write(r.worktree, { 'test-report.txt': 'ok\n' });
      return { findings: [], notes: [] };
    };
    await startRun(r, world(r, { check: leaves }), { straight: true });
    expect(view(r.record).progress.next).toEqual(['check:prove:prover:all:1']);
    expect(next(r.record)).toMatch(/answered on content no gate round ran on[^\n]*`gate\.mts round 12`/);
    round(r.record);
    expect(view(r.record).state).toBe('finished');
  });

  test('a proof whose prover moves the content more times than the run has rounds is not asked again, and the run publishes as a draft naming what moved', async () => {
    const r = started();
    const leaves: Answerer = (label) => ((label.parts.agent === 'prover' && write(r.worktree, { broken: 'report\n' })), { findings: [], notes: [] });
    const mends: Answerer = () => ((fs.existsSync(path.join(r.worktree, 'broken')) ? fs.rmSync(path.join(r.worktree, 'broken')) : write(r.worktree, { 'a.rb': 'total = 3\n' })), { summary: 'fixed' });
    for (let starts = 0; starts < 10 && state(r.record) !== 'finished'; starts++) {
      await startRun(r, world(r, { check: leaves, fix: mends }), { straight: true });
      // The session does what `next` names.
      if (/gate\.mts round/.test(next(r.record))) round(r.record);
    }
    expect(state(r.record)).toBe('finished');
    expect(stillOpenText(r.record)).toMatch(/proof: not taken again, since the prover moved the content 3 times, last by broken/);
    // Publish asks for a round on the content as it stands, which the prover's last answer left; the session runs it, and the red it finds is the draft's.
    expect(publicationOf(r.record, { api: contentOf(r.worktree) }).why).toBe('not-on-content');
    round(r.record);
    expect(state(r.record)).toBe('finished');
    expect(publicationOf(r.record, { api: contentOf(r.worktree) }).publish).toBe('draft');
  }, 60_000);

  test('a gate step\'s answer names the round it ran, and one naming no round the record holds is asked again', async () => {
    const r = started();
    await startRun(r, world(r), { straight: true });
    write(r.worktree, { 'a.rb': 'total = 999\n' });
    round(r.record);
    const proved: Answerer = (label) => ({ findings: label.parts.agent === 'prover' && label.parts.pass !== '1' ? [{ severity: 'high', where: 'a.rb:1', what: 'the total is still wrong' }] : [] });
    let failed = false;
    // The gate's command failed once, and its agent answered without a round of its own.
    const gate: Answerer = (label, prompt) => (failed ? world(r)(label, prompt) : ((failed = true), { summary: 'gate.mts failed', round: 99, green: false, moved: false, fixable: false, notNeeded: [] }));
    await startRun(r, world(r, { check: proved, gate }), { straight: true });
    const v = view(r.record);
    expect(v.refused).toContain('gate:2: names round 99, which the record does not hold');
    expect(v.findings[0]).toMatchObject({ id: 'F1', node: 'prove', verdict: 'holds' });
    expect(v.progress.steps.map((s) => s.label)).toContain('gate:2');
  });

  test('a gate round the session runs is the gate\'s word on its content, whatever a later start records', async () => {
    const r = started({ rounds: 1 });
    await startRun(r, world(r), { straight: true });
    write(r.worktree, { 'a.rb': 'total = 999\n' });
    round(r.record);
    const proved: Answerer = (label) => ({ findings: label.parts.agent === 'prover' && label.parts.pass !== '1' ? [{ severity: 'high', where: 'a.rb:1', what: 'the total is still wrong' }] : [] });
    const second = await startRun(r, world(r, { check: proved, recheck: stillOpen }), { straight: true });
    const v = view(r.record);
    expect(labels(second.calls).filter((l) => !v.progress.steps.some((s) => s.label === l))).toEqual([]);
    expect(v.findings[0]).toMatchObject({ id: 'F1', node: 'prove', open: true, verdict: 'holds' });
    expect(v.rounds('prove')).toBe(1);

    const red = started({ rounds: 2 });
    await startRun(red, world(red), { straight: true });
    write(red.worktree, { broken: 'x' });
    round(red.record);
    await startRun(red, world(red, { fix: () => ({ summary: 'tried' }) }), { straight: true });
    expect(view(red.record).rounds('verify')).toBe(1);
    expect(publicationOf(red.record, { api: contentOf(red.worktree) }).publish).toBe('draft');
  });
});

describe('the checks', () => {
  test('a change to tests and docs alone sends out no security check, and the run finishes without one', async () => {
    const r = started();
    const docs: Answerer = () => (write(r.worktree, { 'docs/total.md': 'the total\n', 'spec/total_spec.rb': 'it adds\n' }), { summary: 'wrote docs/total.md and spec/total_spec.rb' });
    const built = await startRun(r, world(r, { implement: docs }), { straight: true });
    expect(labels(built.calls).filter((l) => l.startsWith('check:')).sort()).toEqual(['check:judge:judge:all:1', 'check:prove:prover:all:1', 'check:review:reviewer:api:1', 'check:review:rules:all:1']);
    expect(view(r.record).refused).toEqual([]);
    expect(state(r.record)).toBe('finished');
  });

  test('a change to code that ships sends out the security check', async () => {
    const r = started();
    const built = await startRun(r, world(r), { straight: true });
    expect(labels(built.calls)).toContain('check:review:security:all:1');
  });

  test('every needed check starts at once, and the verifier sees only new high and medium findings', async () => {
    const repos = [{ name: 'api', worktree: '/ws/api', base: 'b0' }, { name: 'web', worktree: '/ws/web', base: 'b1' }];
    const reported: Answerer = (label) => ({
      findings: label.parts.agent === 'reviewer' && label.parts.repo === 'api'
        ? [{ severity: 'high', where: 'a.rb:1', what: 'one' }, { severity: 'low', where: 'a.rb:2', what: 'two' }, { severity: 'medium', where: 'a.rb:3', what: 'three' }]
        : label.parts.agent === 'judge' ? [{ severity: 'low', where: 'a.rb:4', what: 'four' }] : [],
    });
    const played = runtime(scripted([], { check: reported }));
    await startAll(inputFor({ repos, handed: [{ label: 'plan:1', answer: PLANNED }, { label: 'implement:0:implementer:api', answer: {} }, { label: 'gate:1', answer: GREEN }] }), played.rt);

    const checks = played.timeline.filter((e) => e.includes(' check:'));
    expect(checks.slice(0, 6).every((e) => e.startsWith('start'))).toBe(true);
    expect(labels(played.calls).slice(0, 6).sort()).toEqual([
      'check:judge:judge:all:1', 'check:prove:prover:all:1', 'check:review:reviewer:api:1', 'check:review:reviewer:web:1',
      'check:review:rules:all:1', 'check:review:security:all:1',
    ]);
    const verifier = played.calls.filter((c) => c.label === 'verdict:1');
    expect(verifier).toHaveLength(1);
    const named = [...verifier[0]!.prompt.matchAll(/^- (\S+) \(/gm)].map((m) => m[1]);
    expect(named).toEqual(['review:reviewer:api:0', 'review:reviewer:api:2']);
  });

  test('a proof answered on other content than the gate last ran on does not stand, and is asked again', async () => {
    const r = started();
    const proverDies: Answerer = (label) => (label.parts.agent === 'prover' ? null : { findings: [] });
    await startRun(r, world(r, { check: proverDies }), { straight: true });
    answer(r, { launch: view(r.record).launch!.id }, 'check:prove:prover:all:1', 'prover', { findings: [] });
    expect(view(r.record).state).toBe('finished');

    const s = started();
    await startRun(s, world(s, { check: proverDies }), { straight: true });
    write(s.worktree, { 'a.rb': 'total = 1001\n' });
    answer(s, { launch: view(s.record).launch!.id }, 'check:prove:prover:all:1', 'prover', { findings: [] });
    expect(view(s.record).progress.next).toEqual(['check:prove:prover:all:1']);
  });

  test('a verdict reaches the finding its own pass raised, even at a place an earlier finding had', async () => {
    const r = started();
    const proved = (label: { parts: Record<string, string> }) => ({ findings: label.parts.agent === 'prover' ? [{ severity: 'high', where: 'a.rb:1', what: label.parts.pass === '1' ? 'the total is wrong' : 'the name is wrong' }] : [] });
    const refuteSecond: Answerer = (label, prompt) => ({ verdicts: Object.fromEntries([...prompt.matchAll(/^- (\S+) \(/gm)].map((m) => [m[1], label.parts.pass === '2' ? { refutedBy: 'a.rb:1' } : {}])) });
    await startRun(r, world(r, { check: proved, recheck: stillOpen, verdict: refuteSecond }), { straight: true });
    expect(view(r.record).findings.map((f) => [f.id, f.place, f.verdict, f.open])).toEqual([
      ['F1', 'prove:prover:all:0', 'holds', true],
      ['F2', 'prove:prover:all:0', 'refuted', false],
    ]);
  });

  test('only what the verifier upheld reaches the fixer', async () => {
    const r = started();
    const two = [FINDING, { ...FINDING, where: 'a.rb:2', what: 'the name is wrong' }];
    const reported: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' && label.parts.pass === '1' ? two : [] });
    const refuteSecond: Answerer = (_, prompt) => ({
      verdicts: Object.fromEntries([...prompt.matchAll(/^- (\S+) \(/gm)].map((m) => [m[1], m[1]!.endsWith(':1') ? { refutedBy: 'a.rb:1' } : {}])),
    });
    const played = await startRun(r, world(r, { check: reported, verdict: refuteSecond }), { straight: true });
    const fixers = played.calls.filter((c) => c.label.startsWith('fix:review'));
    expect(fixers).toHaveLength(1);
    expect(fixers[0]!.prompt).toContain('F1 (high, reviewer) a.rb:1: the total is wrong');
    expect(fixers[0]!.prompt).not.toContain('F2');
  });
});

describe('the fix rounds', () => {
  const finding = (node: string, agent: string, repo = 'all') => ({ check: `check:${node}:${agent}:${repo}:1`, place: `${node}:${agent}:${repo}:0` });
  /** A run built and verified, its checks having raised one high finding each at `raised`, every check of the run answered. */
  const fixing = async (raised: { check: string; place: string }[], more: Partial<Record<string, Answerer>> = {}, gates: { green: boolean; moved: boolean; fixable?: boolean; notNeeded?: string[] }[] = [], rounds = 3) => {
    const checks = ['check:review:reviewer:api:1', 'check:review:rules:all:1', 'check:review:security:all:1', 'check:judge:judge:all:1', 'check:prove:prover:all:1'];
    const handed: Handed[] = [
      ...builtTo(),
      ...checks.map((label) => ({ label, answer: { findings: raised.filter((x) => x.check === label).map(() => ({ severity: 'high', where: 'a.rb:1', what: 'wrong' })), content: ON } })),
      { label: 'verdict:1', answer: { verdicts: Object.fromEntries(raised.map((x) => [x.place, {}])) } },
    ];
    const played = runtime(scripted(gates, more));
    await startAll(inputFor({ rounds, handed }), played.rt);
    return played.calls;
  };

  test('a finding is rechecked by its node\'s rechecker, else by the agent that reported it', async () => {
    const calls = await fixing([finding('review', 'rules'), finding('review', 'reviewer', 'api'), finding('judge', 'judge'), finding('prove', 'prover')]);
    const rechecks = calls.filter((c) => c.label.startsWith('recheck'));
    expect(rechecks.map((c) => [c.label, c.options.agentType])).toEqual([
      ['recheck:review:reviewer:api:1', 'relay:reviewer'],
      ['recheck:review:reviewer:all:1', 'relay:reviewer'],
      ['recheck:judge:judge:all:1', 'relay:judge'],
      ['recheck:prove:prover:all:1', 'relay:prover'],
    ]);
  });

  test('a node\'s rounds stop when nothing blocking is open, when a round fixed none, or at the cap', async () => {
    const two = [{ check: 'check:review:reviewer:api:1', place: 'review:reviewer:api:0' }, { check: 'check:review:reviewer:api:1', place: 'review:reviewer:api:1' }];
    const fixes = (calls: { label: string }[]) => labels(calls as any).filter((l) => l.startsWith('fix:'));
    const onlyF1: Answerer = (_, prompt) => ({ answers: [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => ({ id: m[1], status: m[1] === 'F1' ? 'fixed' : 'open' })) });

    expect(fixes(await fixing(two))).toEqual(['fix:review:1']);
    expect(fixes(await fixing(two, { recheck: stillOpen }))).toEqual(['fix:review:1']);
    expect(fixes(await fixing(two, {}, [{ green: true, moved: false, fixable: false, notNeeded: [] }]))).toEqual(['fix:review:1']);
    expect(fixes(await fixing(two, { recheck: onlyF1 }, [], 2))).toEqual(['fix:review:1', 'fix:review:2']);
  });

  test('the prover proves again only when a round moved the content after its proof', async () => {
    const one = [finding('review', 'reviewer', 'api')];
    expect(labels(await fixing(one, {}, [GREEN])).at(-1)).toBe('check:prove:prover:all:2');
    expect(labels(await fixing(one, {}, [{ green: true, moved: false, fixable: false, notNeeded: [] }]))).not.toContain('check:prove:prover:all:2');
  });

  test('a fix round cut short before its recheck is taken up by the next start, its round spent', async () => {
    const r = started();
    const cut = await startRun(r, world(r, { check: (label) => (label.parts.pass === '1' ? reviewed(label, '') : { findings: [] }), recheck: () => null }), { straight: true });
    expect(cut.result.next).toEqual(['recheck:review:reviewer:api:1']);
    const resumed = await startRun(r, world(r));
    expect(labels(resumed.calls)[0]).toBe('recheck:review:reviewer:api:1');
    expect(labels(resumed.calls).filter((l) => l.startsWith('fix:'))).toEqual([]);
    expect(state(r.record)).toBe('finished');
  });

  test('a fix round that changed nothing has shown no progress, and the loop stops', async () => {
    const r = started({ rounds: 3 });
    await startRun(r, world(r, { check: (label) => (label.parts.pass === '1' ? reviewed(label, '') : { findings: [] }), fix: () => ({ summary: 'tried' }), recheck: stillOpen }), { straight: true });
    expect(view(r.record).stop('review')).toBe('no-progress');
    expect(view(r.record).rounds('review')).toBe(1);
    expect(state(r.record)).toBe('finished');
  });
});

describe('a start', () => {
  test('a start with a missing or malformed argument is refused before any agent starts', async () => {
    const { key, ...missing } = inputFor();
    for (const wrong of [missing, { ...inputFor(), rounds: 99 }, { ...inputFor(), straight: 'yes' }, { ...inputFor(), handed: [{ nothing: 1 }] }, undefined]) {
      const played = runtime(scripted());
      await expect(start(wrong, played.rt)).rejects.toThrow(/relay:build-nodes refused its arguments|was given none/);
      expect(played.calls).toEqual([]);
    }
    expect(key).toBe('12');
  });
});

const LIVE_LINE = { id: 'L1', title: 'the total', role: 'staging', environment: 'shared' as const, access: 'read' as const, run: ['true'], expect: { exit: 0, stdout: '.' } };

describe('the agents', () => {
  const dispatched = async () => {
    const r = started();
    const reported: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' && label.parts.pass === '1' ? [FINDING] : [] });
    const testsFirst: Answerer = () => ({ summary: 'tests first', steps: [{ ...STEP, agent: 'test-author' }, STEP] });
    const live = runtime(scripted());
    await startAll(inputFor({ nodes: ['review', 'judge', 'prove', 'live'], live: [LIVE_LINE] }), live.rt);
    return [...(await startRun(r, world(r, { plan: testsFirst, check: reported }), { straight: true })).calls, ...live.calls];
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
      const r = started({ rounds }, { 'relay.json': JSON.stringify({ version: 1, steps: { check: 'echo ran > report.txt' } }) });
      const asked: string[] = [];
      for (let starts = 0; starts < 4 && state(r.record) !== 'finished'; starts++) asked.push(...labels((await startRun(r, world(r), { straight: true })).calls).filter((l) => l.startsWith('check:prove')));
      expect(state(r.record), `rounds ${rounds}`).toBe('finished');
      expect(asked, `rounds ${rounds}`).toEqual(['check:prove:prover:all:1']);
    }
  }, 60_000);
});

describe('end to end', () => {
  test('a run killed after each step in turn and started again finishes with every agent asked once', async () => {
    const r = started();
    const reportedOnce: Answerer = (label) => (label.parts.pass === '1' ? reviewed(label, '') : { findings: [] });
    const everyone = world(r, { check: reportedOnce });
    const answered: string[] = [];
    for (let starts = 0; starts < 40 && state(r.record) !== 'finished'; starts++) {
      // One agent of this start answers; every one after it is killed, and the run is started again in a new session.
      let left = 1;
      const killing: Answerer = (label, prompt) => {
        if (left-- <= 0) return null;
        answered.push(labelOf(label.kind, label.parts));
        return everyone(label, prompt);
      };
      await startRun(r, killing, { straight: true, session: `session-${starts}` });
    }
    expect(state(r.record)).toBe('finished');
    expect(answered.length).toBe(new Set(answered).size);
    expect([...answered].sort()).toEqual(view(r.record).progress.steps.map((s) => s.label).sort());
    expect(answered).toContain('fix:review:1');
  }, 120_000);
});
