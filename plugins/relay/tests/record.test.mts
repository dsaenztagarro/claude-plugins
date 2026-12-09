// The run record and the life of a pass: what a start opens, the one launch
// every start of the workflow runs under, where a run waits for a person, and
// what closing needs.
// Contract: the record says what comes next by running the run's own flow, so
// a session that compacted or died picks it up from `next`, and a run cannot
// be closed over a finding nobody named or content the gate never saw.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { round } from '../scripts/gate.mts';
import { decide } from '../scripts/guard.mts';
import { main } from '../scripts/run-record.mts';
import { open, stillOpen } from '../scripts/run/findings.mts';
import { Refused, approve, args, closeProblems, decide as decideQuestion, dismiss, namesStep, next, note, pushRefusal, state } from '../scripts/run/lifecycle.mts';
import { contentOf } from '../scripts/run/content.mts';
import { FormatRefused, RunRecord, find, start } from '../scripts/run/record.mts';
import { CHECK_NODES } from '../scripts/run/model.mts';
import { view } from '../scripts/run/view.mts';
import { labelOf } from '../scripts/run/labels.mts';
import { dispatches } from '../scripts/run/rules/triage.mts';
import { gate as gatePrompt } from '../workflows/src/prompts.mts';
import { inputFor, startRun, world } from './workflow-harness.mts';
import { FINDING, answer, built, folder, git, launched, planned, run, write } from './run-fixture.mts';


const quiet = <T,>(fn: () => T): T => {
  const [out, err] = [process.stdout.write, process.stderr.write];
  process.stdout.write = process.stderr.write = (() => true) as typeof process.stdout.write;
  try {
    return fn();
  } finally {
    [process.stdout.write, process.stderr.write] = [out, err];
  }
};

const held = (worktree: string) => ({ api: contentOf(worktree) });

describe('a pass', () => {
  test('a start opens a pass, and a start on a pass that finished nothing carries it on', () => {
    const base = folder();
    const first = start(base, '12', { kind: 'story' });
    const carried = start(base, '12', { kind: 'bug', rounds: 5 });
    expect(carried.passes()).toBe(1);
    expect(carried.terms).toEqual({ kind: 'bug', rounds: 5 });
    first.append('cloned', { bases: { api: 'abc' } });
    expect(start(base, '12', { kind: 'bug' }).passes()).toBe(2);
  });

  test('a run keeps the key it was started with, though its folder cannot hold a slash', () => {
    const base = folder();
    const record = start(base, 'acme/api#12', { kind: 'story' });
    expect(record.key).toBe('acme/api#12');
    expect(find(base, 'acme/api#12')!.key).toBe('acme/api#12');
    expect(record.folder.endsWith('acme-api#12')).toBe(true);
  });

  test('a record written in another format is refused, never read', () => {
    const base = folder();
    const record = start(base, '12', { kind: 'story' });
    fs.writeFileSync(record.paths.record, `${JSON.stringify({ at: 'then', event: 'start', format: 0, key: '12' })}\n`);
    expect(() => new RunRecord(record.folder)).toThrow(FormatRefused);
    expect(start(base, '12', { kind: 'story' }).passes()).toBe(2);
  });

  test('a pass in the old format is refused naming the version that finishes it', () => {
    const base = folder();
    const record = start(base, '12', { kind: 'story' });
    const [started] = fs.readFileSync(record.paths.record, 'utf-8').split('\n');
    expect(JSON.parse(started!).format).toBe(4);
    fs.writeFileSync(record.paths.record, `${JSON.stringify({ at: 'then', event: 'start', format: 3, key: '12', kind: 'story', rounds: 2, straight: false })}\n`);
    expect(() => new RunRecord(record.folder)).toThrow(/^12's record is in format 3, and this plugin reads 4: finish the run with relay 0\.3\.0, or abandon it and start again$/);
    expect(start(base, '12', { kind: 'story' }).passes()).toBe(2);
  });

  test('a start records its drive and the base branch of each repository, and a carried start restates them', () => {
    const base = folder();
    const first = start(base, '12', { kind: 'story', drive: 'roadmap', baseBranches: { api: 'epic/x' } });
    expect([first.drive, first.baseBranches]).toEqual(['roadmap', { api: 'epic/x' }]);
    const carried = start(base, '12', { kind: 'story', drive: 'other', baseBranches: { web: 'epic/y' } });
    expect([carried.passes(), carried.drive, carried.baseBranches]).toEqual([1, 'other', { web: 'epic/y' }]);
    expect([start(base, '13', { kind: 'story' }).drive, find(base, '13')!.baseBranches]).toEqual([null, {}]);
    expect(quiet(() => main(['start', 'acme/api#14', '--kind', 'story', '--drive', 'roadmap', '--base', 'api=epic/x', '--base', 'web=epic/y'], base))).toBe(0);
    expect([find(base, 'acme/api#14')!.drive, find(base, 'acme/api#14')!.baseBranches]).toEqual(['roadmap', { api: 'epic/x', web: 'epic/y' }]);
    expect(quiet(() => main(['start', 'acme/api#15', '--kind', 'story', '--base', '../x=main'], base))).not.toBe(0);
  });

  test('a line that does not parse is skipped and the rest is read', () => {
    const record = start(folder(), '12', { kind: 'story' });
    fs.appendFileSync(record.paths.record, '{"at":"now","event":"clo\n');
    record.append('cloned', { bases: { api: 'abc' } });
    expect(new RunRecord(record.folder).repos().map((r) => r.name)).toEqual(['api']);
  });
});

describe('the launch', () => {
  test('a run has one launch, whose nodes and fix rounds its first start fixed', () => {
    const r = run({ rounds: 3 });
    const first = launched(r, true);
    expect(first).toMatchObject({ nodes: ['review', 'judge', 'prove'], rounds: 3, straight: true });
    expect(r.record.of('launch')).toHaveLength(1);
    const again = launched(r, false);
    expect([again.launch, again.rounds, again.straight]).toEqual([first.launch, 3, false]);
    expect(r.record.of('launch')).toHaveLength(1);
  });

  test('--straight is each start\'s to say, never the record\'s', () => {
    const cwd = folder();
    expect(quiet(() => main(['start', 'acme/api#12', '--kind', 'story', '--straight'], cwd))).toBe(2);
    expect(find(cwd, 'acme/api#12')).toBeNull();
  });

  test('the fix rounds follow only a finding the verifier upheld', () => {
    const upheld = run({ straight: true });
    planned(upheld);
    built(upheld, [FINDING]);
    expect(view(upheld.record).progressFor(true).next).toEqual(['fix:review:1']);

    const refuted = run({ straight: true });
    planned(refuted);
    built(refuted, [FINDING], { F1: { refutedBy: 'a.rb:1 already totals' } });
    expect(view(refuted.record).progress.done).toBe(true);
    expect(state(refuted.record)).toBe('finished');
  });
});

describe('the checkpoints', () => {
  test('a straight start has no checkpoint', () => {
    const r = run({ straight: true });
    planned(r);
    expect(view(r.record).progressFor(true).wait).toBeNull();
    built(r, [FINDING]);
    expect(view(r.record).progressFor(true).wait).toBeNull();
  });

  test('a start that is not straight is refused while the run waits for the person', () => {
    const r = run();
    planned(r);
    expect(view(r.record).waitingAt).toBe('plan');
    expect(() => launched(r)).toThrow(/waits at the plan checkpoint/);
    expect(launched(r, true).straight).toBe(true);
  });

  test('a pass waits at a checkpoint until the person answers it', () => {
    const r = run();
    planned(r);
    expect(state(r.record)).toBe('waiting');
    note(r.record, 'split the step in two', 'developer');
    expect(state(r.record)).toBe('open');
    expect(view(r.record).progress.next).toEqual(['plan:2']);
    expect(view(r.record).developerNotes.plan).toEqual(['split the step in two']);
  });

  test('a note is refused away from a checkpoint', () => {
    const r = run();
    expect(() => note(r.record, 'faster', 'developer')).toThrow(Refused);
    expect(() => approve(r.record)).toThrow(/waits at no checkpoint/);
  });

  test('a finding is dismissed only at the findings checkpoint', () => {
    const r = run();
    planned(r);
    approve(r.record);
    expect(() => dismiss(r.record, 'F1', 'out of scope', 'developer')).toThrow(/findings checkpoint only/);
    built(r, [FINDING]);
    expect(view(r.record).waitingAt).toBe('findings');
    expect(() => dismiss(r.record, 'F9', 'no such finding', 'developer')).toThrow(/not an open finding/);
    dismiss(r.record, 'F1', 'out of scope', 'developer');
    expect(open(r.record)).toEqual([]);
    expect(state(r.record)).toBe('finished');
    expect(next(r.record)).toMatch(/^Nothing is left for the workflow: publish/);
  });
});

/** A run stopped where its one finding is a question for the developer. */
function questioned(terms: Parameters<typeof run>[0]) {
  const r = run({ straight: true, ...terms });
  planned(r);
  built(r, [FINDING], { F1: { needsDesign: 'should an empty cart total zero?' } });
  return r;
}

describe('the findings checkpoint and a question', () => {
  test('under a drive an open question holds the run at the findings checkpoint for the decider', () => {
    const r = questioned({ drive: 'roadmap' });
    expect(view(r.record).waitingAt).toBe('findings');
    expect(state(r.record)).toBe('waiting');
    expect(next(r.record)).toMatch(/Waiting at the findings checkpoint of the drive roadmap[\s\S]*should an empty cart total zero\?[\s\S]*drive\.mts next roadmap/);
  });

  test('a drive\'s run with a question open ends next at the decision step', () => {
    const r = questioned({ drive: 'roadmap' });
    expect(next(r.record)).toMatch(/`drive\.mts next roadmap` says what is due\.$/);
    expect(next(r.record)).not.toMatch(/`(?:run-record\.mts )?(?:note|dismiss|decide|args|approve)\b/);
  });

  test('a person\'s straight run publishes with its questions under Still open', () => {
    const r = questioned({});
    expect(view(r.record).waitingAt).toBeNull();
    expect(state(r.record)).toBe('finished');
    expect(next(r.record)).toMatch(/^Nothing is left for the workflow: publish/);
    expect(stillOpen(r.record)).toContain('needs design: should an empty cart total zero?');
  });

  test('a person\'s run that dismisses its last upheld finding while a question stays open is past its checkpoint', () => {
    const r = run({});
    planned(r);
    approve(r.record);
    built(r, [FINDING, { ...FINDING, what: 'the name is wrong' }], { F1: {}, F2: { needsDesign: 'which name?' } });
    expect(view(r.record).waitingAt).toBe('findings');
    dismiss(r.record, 'F1', 'out of scope', 'developer');
    expect(state(r.record)).toBe('finished');
    expect(next(r.record)).toMatch(/^Nothing is left for the workflow: publish/);
  });

  test('a decided question becomes fixable and its decision reaches the fixer', async () => {
    const r = questioned({ drive: 'roadmap' });
    expect(() => decideQuestion(r.record, 'F9', 'zero', 'relay:decider')).toThrow(/not an open question/);
    decideQuestion(r.record, 'F1', 'an empty cart totals zero', 'relay:decider');
    expect(view(r.record).progress.next).toEqual(['fix:review:1']);
    expect(r.record.events.findLast((e) => e.event === 'decided')).toMatchObject({ id: 'F1', decision: 'an empty cart totals zero', by: 'relay:decider' });

    const fixing = await startRun(r, world(r, { fix: () => (write(r.worktree, { 'a.rb': 'total = 0\n' }), { summary: 'fixed' }) }));
    expect(fixing.printed.handed).toContainEqual({ person: 'decided', id: 'F1', decision: 'an empty cart totals zero' });
    const fixer = fixing.calls.find((c) => c.label.startsWith('fix:'))!;
    expect(fixer.prompt).toContain('F1');
    expect(fixer.prompt).toContain('an empty cart totals zero');
    expect(open(r.record)).toEqual([]);
  }, 20_000);

  test('a decided question with no fix round left stays under Still open', () => {
    const r = questioned({ drive: 'roadmap', rounds: 0 });
    decideQuestion(r.record, 'F1', 'an empty cart totals zero', 'relay:decider');
    expect(view(r.record).waitingAt).toBeNull();
    expect(state(r.record)).toBe('finished');
    expect(open(r.record).map((f) => f.id)).toEqual(['F1']);
    expect(stillOpen(r.record)).toContain('F1');
    expect(stillOpen(r.record)).toContain('decided: an empty cart totals zero');
  });

  /** A person's run that is not straight, stopped at its findings checkpoint with one question open. */
  function questionedByPerson() {
    const r = run({});
    planned(r);
    approve(r.record);
    built(r, [FINDING, { ...FINDING, what: 'the name is wrong' }], { F1: { needsDesign: 'should an empty cart total zero?' }, F2: {} });
    return r;
  }

  test('a person decides a question at the findings checkpoint, recorded as the developer\'s', () => {
    const r = questionedByPerson();
    const cwd = r.record.folder;
    expect(quiet(() => main(['decide', '12', 'F1', 'an', 'empty', 'cart', 'totals', 'zero'], cwd))).toBe(0);
    expect(new RunRecord(cwd).events.findLast((e) => e.event === 'decided')).toMatchObject({ id: 'F1', decision: 'an empty cart totals zero', by: 'developer' });
    expect(quiet(() => main(['decide', '12', 'F1'], cwd))).toBe(2);
  });

  test('the command line cannot record an answer as the decider\'s', () => {
    const r = questionedByPerson();
    const cwd = r.record.folder;
    const before = new RunRecord(cwd).events.length;
    for (const argv of [['note', '12', '--by', 'relay:decider', 'x'], ['dismiss', '12', 'F1', '--by=relay:decider', 'x'], ['decide', '12', 'F1', '--by', 'relay:decider', 'x'], ['approve', '12', '--by', 'relay:decider']]) {
      expect(quiet(() => main(argv, cwd)), argv.join(' ')).toBe(2);
    }
    expect(new RunRecord(cwd).events).toHaveLength(before);
    expect(quiet(() => main(['note', '12', 'keep to api'], cwd))).toBe(0);
    expect(quiet(() => main(['dismiss', '12', 'F2', 'out of scope'], cwd))).toBe(0);
    expect(new RunRecord(cwd).events.slice(before).map((e) => [e.event, e.by])).toEqual([['developer-note', 'developer'], ['dismissed', 'developer']]);
  });

  test('a drive\'s run takes no answer from the command line', () => {
    const r = questioned({ drive: 'roadmap' });
    const cwd = r.record.folder;
    const before = new RunRecord(cwd).events.length;
    const refused = [['note', '12', 'keep to api'], ['dismiss', '12', 'F1', 'out of scope'], ['decide', '12', 'F1', 'zero'], ['approve', '12'], ['approve-live', '12', 'a'.repeat(64)]];
    for (const argv of refused) {
      const err: string[] = [];
      const write = process.stderr.write;
      process.stderr.write = ((text: string) => (err.push(text), true)) as typeof process.stderr.write;
      try {
        expect(main(argv, cwd), argv.join(' ')).toBe(1);
      } finally {
        process.stderr.write = write;
      }
      expect(err.join(''), argv.join(' ')).toMatch(/drive\.mts (ingest|approve)|the drive answers its checkpoints/);
    }
    expect(new RunRecord(cwd).events).toHaveLength(before);
  });
});

describe('closing', () => {
  test('close is refused while the pass has work left', () => {
    const r = run({ straight: true });
    const launch = planned(r);
    answer(r, launch, labelOf('implement', { step: 0, agent: 'implementer', repo: 'api' }), 'implementer', { summary: 'done' });
    write(r.worktree, { 'a.rb': 'total = 2\n' });
    round(r.record);
    answer(r, launch, labelOf('gate', { round: 1 }), 'gate', { green: true, moved: true, fixable: false, notNeeded: [] });
    expect(closeProblems(r.record, '', held(r.worktree))).toEqual([expect.stringMatching(/^the run is not finished: the run goes on from the top: start relay:build-nodes with the arguments `run-record\.mts args 12` prints\. It asks check:review:reviewer:api:1 check:review:rules:all:1/)]);
  });

  test('a red round the session ran after the run\'s own sends it to the gate\'s fix round while rounds are left', () => {
    const r = run({ straight: true });
    planned(r);
    built(r);
    expect(state(r.record)).toBe('finished');
    write(r.worktree, { broken: '' });
    git(r.worktree, 'add', 'broken');
    round(r.record);
    expect(view(r.record).progress.next).toEqual(['fix:verify:1']);
    expect(pushRefusal(r.record, held(r.worktree))).toMatch(/^the gate is red and 2 of its fix rounds are left: the run goes on from the top/);
    round(r.record);
    expect(view(r.record).progress.next).toEqual(['fix:verify:1']);
  });

  test('a gate fix round that moved nothing ends the gate\'s rounds', () => {
    const r = run({ straight: true }, { 'relay.json': JSON.stringify({ version: 1, steps: { check: 'test ! -f broken' } }) });
    const launch = planned(r);
    answer(r, launch, labelOf('implement', { step: 0, agent: 'implementer', repo: 'api' }), 'implementer', { summary: 'done' });
    write(r.worktree, { broken: '', 'a.rb': 'total = 2\n' });
    round(r.record);
    answer(r, launch, labelOf('gate', { round: 1 }), 'gate', { green: false, moved: true, fixable: true, notNeeded: [] });
    expect(view(r.record).progress.next).toEqual(['fix:verify:1']);
    answer(r, launch, labelOf('fix', { node: 'verify', round: 1 }), 'fixer', { summary: 'tried' });
    round(r.record);
    answer(r, launch, labelOf('gate', { round: 2 }), 'gate', { green: false, moved: false, fixable: true, notNeeded: [] });
    expect(view(r.record).gateToFix).toBe(false);
    expect(view(r.record).progress.next).toEqual(['check:review:reviewer:api:1', 'check:review:rules:all:1', 'check:review:security:all:1', 'check:judge:judge:all:1', 'check:prove:prover:all:1']);
  });

  test('a gate fix round no gate round followed is not one that moved nothing', () => {
    const r = run({ straight: true });
    const launch = planned(r);
    answer(r, launch, labelOf('implement', { step: 0, agent: 'implementer', repo: 'api' }), 'implementer', { summary: 'done' });
    write(r.worktree, { broken: '', 'a.rb': 'total = 2\n' });
    round(r.record);
    answer(r, launch, labelOf('gate', { round: 1 }), 'gate', { green: false, moved: true, fixable: true, notNeeded: [] });
    fs.rmSync(`${r.worktree}/broken`);
    answer(r, launch, labelOf('fix', { node: 'verify', round: 1 }), 'fixer', { summary: 'removed it' });
    expect(view(r.record).progress.next).toEqual(['gate:2']);
    expect(view(r.record).roundFacts('verify')).toMatchObject({ spent: 1, moved: null });
    expect(state(r.record)).toBe('open');
  });

  test('a gate still red with its rounds spent closes only with each red step under Still open', () => {
    const r = run({ straight: true, rounds: 0 });
    const launch = planned(r);
    answer(r, launch, labelOf('implement', { step: 0, agent: 'implementer', repo: 'api' }), 'implementer', { summary: 'done' });
    write(r.worktree, { broken: '', 'a.rb': 'total = 2\n' });
    git(r.worktree, 'add', 'broken');
    round(r.record);
    answer(r, launch, labelOf('gate', { round: 1 }), 'gate', { green: false, moved: true, fixable: true, notNeeded: [] });
    for (const node of CHECK_NODES) for (const d of dispatches(node, ['api'])) answer(r, launch, labelOf('check', { node, ...d, pass: 1 }), d.agent, { findings: [] });
    expect(state(r.record)).toBe('finished');
    expect(closeProblems(r.record, '', held(r.worktree))).toEqual(['the gate is red and not named under Still open: api check']);
    expect(closeProblems(r.record, '- gate: api check is red on the change', held(r.worktree))).toEqual([]);
  });

  test('a proof recorded with no content does not stand', () => {
    const unnamed = run({ straight: true });
    const launch = planned(unnamed);
    answer(unnamed, launch, labelOf('implement', { step: 0, agent: 'implementer', repo: 'api' }), 'implementer');
    write(unnamed.worktree, { 'a.rb': 'total = 2\n' });
    round(unnamed.record);
    answer(unnamed, launch, labelOf('gate', { round: 1 }), 'gate', { green: true, moved: true, fixable: false, notNeeded: [] });
    for (const node of CHECK_NODES) for (const d of dispatches(node, ['api'])) {
      const label = labelOf('check', { node, ...d, pass: 1 });
      if (node === 'prove') unnamed.record.append('answer', { agentType: `relay:${d.agent}`, output: { label, launch: launch.launch, findings: [] } });
      else answer(unnamed, launch, label, d.agent, { findings: [] });
    }
    expect(view(unnamed.record).progress.next).toEqual(['check:prove:prover:all:1']);
  });

  test('a round of an earlier pass does not close a later one', () => {
    const r = run({ straight: true });
    planned(r);
    built(r);
    r.record.append('closed');
    const again = start(r.record.folder, '12', { kind: 'story' });
    again.append('cloned', { bases: { api: r.base } });
    expect(closeProblems(again, '', held(r.worktree))).toEqual(expect.arrayContaining(['the gate has not run to its end on the worktrees\' content: `gate.mts round 12`']));
  });

  test('a red step is named under Still open whatever its repository\'s name starts with', () => {
    expect(namesStep('- .github test: red on the change', { repo: '.github', step: 'test' })).toBe(true);
    expect(namesStep('The gate is red on the api check.', { repo: 'api', step: 'check' })).toBe(true);
    expect(namesStep('- apis check: red', { repo: 'api', step: 'check' })).toBe(false);
  });

  test('close is refused while a finding is neither fixed nor named under Still open', () => {
    const r = run({ straight: true, rounds: 0 });
    planned(r);
    built(r, [FINDING]);
    expect(closeProblems(r.record, '', held(r.worktree))).toEqual(['still open and not named under Still open: F1']);
    expect(closeProblems(r.record, '- F1 [high] review: a.rb:1', held(r.worktree))).toEqual([]);
  });

  test('close is refused while the gate has not run to its end on the worktrees\' content', () => {
    const r = run({ straight: true });
    planned(r);
    built(r);
    expect(closeProblems(r.record, '', held(r.worktree))).toEqual([]);
    write(r.worktree, { 'helper.rb': 'HELP = 1\n' });
    expect(closeProblems(r.record, '', held(r.worktree))).toEqual(['the gate has not run to its end on the worktrees\' content: `gate.mts round 12`']);
    fs.rmSync(`${r.worktree}/helper.rb`);
    expect(closeProblems(r.record, '', held(r.worktree))).toEqual([]);
  });

  test('abandon needs a reason', () => {
    const r = run();
    const cwd = r.record.folder;
    expect(main(['abandon', '12'], cwd)).toBe(2);
    expect(state(find(cwd, '12')!)).toBe('open');
    expect(main(['abandon', '12', 'the', 'token', 'is', 'missing'], cwd)).toBe(0);
    expect(state(find(cwd, '12')!)).toBe('abandoned');
  });
});

describe('a run\'s key', () => {
  test('a run is keyed by its ticket\'s id, never by a reference relative to the folder', () => {
    const cwd = folder();
    for (const relative of ['12', '#12', 'api#12']) {
      expect(quiet(() => main(['start', relative, '--kind', 'story'], cwd)), relative).toBe(2);
      expect(find(cwd, relative), relative).toBeNull();
    }
    for (const id of ['acme/api#12', 'SHOP-41']) expect(quiet(() => main(['start', id, '--kind', 'story'], cwd)), id).toBe(0);
  });
});

describe('a pass\'s branch', () => {
  test('each pass is cut on a branch of its own, and a pass carried on keeps its branch', () => {
    const cwd = folder();
    const first = start(cwd, '#12', { kind: 'story' });
    expect(first.branch).toBe('relay/12');
    expect(start(cwd, '#12', { kind: 'story' }).branch).toBe('relay/12');
    first.append('cloned', { bases: { api: 'b0' } });
    first.append('abandoned', { why: 'blocked' });
    expect(start(cwd, '#12', { kind: 'story' }).branch).toBe('relay/12-2');
    expect(start(folder(), 'acme/api#12', { kind: 'bug' }).branch).toBe('relay/acme-api-12');
  });
});

describe('the commands a run prints', () => {
  // A ticket's key is the shell's comment or glob character as often as not: `#12`, `owner/repo#12`.
  test('a command printed for a person or an agent passes the run\'s key to the shell unchanged', () => {
    const passed = (command: string) => execFileSync('sh', ['-c', command.replace(/^\S+\.mts/, "printf '%s\\n'").replace(/<[^>]*>/g, 'placeholder')], { encoding: 'utf-8' }).split('\n')[1];
    for (const key of ['#12', 'acme/api#12', 'it\'s-12']) {
      const record = start(folder(), key, { kind: 'story' });
      const raw = { hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 's', cwd: record.folder, tool_input: { command: ['git', 'push'].join(' ') } };
      const printed = [next(record), refusal(() => args(record, '/plugin/scripts')), String((decide(raw) as any).hookSpecificOutput.permissionDecisionReason)];
      const commands = printed.flatMap((text) => [...text.matchAll(/`((?:run-record|gate)\.mts [^`]+)`/g)].map((m) => m[1]!));
      expect(commands.length, key).toBeGreaterThanOrEqual(3);
      for (const command of commands) expect(passed(command), command).toBe(key);
      const gate = gatePrompt({ ...inputFor(), key }, 'gate:1');
      expect(passed(`gate.mts ${/&& node "[^"]+\/gate\.mts" (round .+)$/m.exec(gate)![1]!}`), gate).toBe(key);
    }
  });

  test('no message spells a run\'s key into a command but through shellWord', () => {
    const sources = ['scripts/guard.mts', 'scripts/run-record.mts', 'scripts/gate.mts', 'scripts/run/lifecycle.mts', 'scripts/run/publish.mts', 'workflows/src/prompts.mts'];
    const bare = sources.flatMap((file) => fs.readFileSync(path.join(import.meta.dirname, '..', file), 'utf-8').split('\n')
      .filter((line) => /\.mts"? [a-z-]+ \$\{(?:record\.key|args\.key|key|keys\[0\])\}/.test(line)).map((line) => `${file}: ${line.trim()}`));
    expect(bare).toEqual([]);
  });
});

const refusal = (fn: () => unknown): string => {
  try {
    fn();
    return '';
  } catch (error) {
    return (error as Error).message;
  }
};
