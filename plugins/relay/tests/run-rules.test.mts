// The run's rules, each stated by its tests, one block per module of
// scripts/run/rules/: when a loop gets a fix round, what is red on the change,
// what blocks the work, which checks are needed, whether a check's answer
// stands, when the proof is taken again, where a run waits for an answer and how the run publishes. Each rule is a
// pure function of its facts, so its test needs no run; the flow meeting them
// over a whole run is stated in record.test.mts and workflow.test.mts.
//
// The record and the workflow run one flow, and the flow asks these rules.
// While each kept its own copy, every rule one learned and the other lacked
// sent a fixer the record would not have sent, or ended a run the record still
// meant to fix; the last block holds each rule, and the order of a run, to its
// one module.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { asks, blocking, fixable } from '../scripts/run/rules/blocking.mts';
import { neededFor, dispatches, isNeeded, kindOf, triageOf } from '../scripts/run/rules/triage.mts';
import { waits, type WaitFacts } from '../scripts/run/rules/checkpoint.mts';
import { afterMisses, missed } from '../scripts/run/rules/miss.mts';
import { holds } from '../scripts/run/rules/proof.mts';
import { publication } from '../scripts/run/rules/publication.mts';
import { redOnChange, sideOf } from '../scripts/run/rules/fault.mts';
import { GATE_LOOP, afterMoved, gateMayFix, nodeMayFix, progressOf, stopOf, type RoundFacts } from '../scripts/run/rules/rounds.mts';
import { LABEL_PARTS } from '../scripts/run/labels.mts';

const facts = (over: Partial<RoundFacts> = {}): RoundFacts => ({ spent: 0, moved: null, progress: null, ...over });

describe('rounds.mts', () => {
  test('the gate gets a fix round only while a step is red on the change, its last round did not change nothing, and rounds are left', () => {
    expect(gateMayFix(true, facts({ spent: 1, moved: true }), 2)).toBe(true);
    expect(gateMayFix(false, facts(), 2)).toBe(false);
    expect(gateMayFix(true, facts({ spent: 1, moved: false }), 2)).toBe(false);
    expect(gateMayFix(true, facts({ spent: 2 }), 2)).toBe(false);
  });

  test('a node gets a fix round only while an upheld finding is open, its last round did not fix none, and rounds are left', () => {
    expect(nodeMayFix(true, facts({ spent: 1, moved: true, progress: true }), 2)).toBe(true);
    expect(nodeMayFix(true, facts({ spent: 1, progress: null }), 2)).toBe(true);
    expect(nodeMayFix(false, facts(), 2)).toBe(false);
    expect(nodeMayFix(true, facts({ spent: 1, progress: false }), 2)).toBe(false);
    expect(nodeMayFix(true, facts({ spent: 2 }), 2)).toBe(false);
  });

  test('a round that changed nothing showed no progress, even with no recheck to say so', () => {
    expect(progressOf({ moved: false, answered: false, fixed: false })).toBe(false);
    expect(progressOf({ moved: false, answered: true, fixed: true })).toBe(false);
  });

  test('a round no recheck answered has not shown it fixed none, and one a recheck answered shows what it fixed', () => {
    expect(progressOf({ moved: true, answered: false, fixed: false })).toBeNull();
    expect(progressOf({ moved: null, answered: false, fixed: false })).toBeNull();
    expect(progressOf({ moved: true, answered: true, fixed: true })).toBe(true);
    expect(progressOf({ moved: null, answered: true, fixed: true })).toBe(true);
    expect(progressOf({ moved: true, answered: true, fixed: false })).toBe(false);
  });

  test("another loop's round that moved the worktrees ends the gate loop's \"changed nothing\", and the gate loop's own does not", () => {
    const unmoved = { verify: { moved: false, progress: null } };
    expect(afterMoved(unmoved, 'review', true).verify!.moved).toBeNull();
    expect(afterMoved(unmoved, 'review', false).verify!.moved).toBe(false);
    expect(afterMoved(unmoved, 'verify', true).verify!.moved).toBe(true);
    expect(unmoved.verify.moved).toBe(false);
  });

  test('a loop that stopped with something open says whether its rounds ran out or its last round showed no progress', () => {
    expect(stopOf(true, facts({ spent: 2 }), 2)).toBe('limit');
    expect(stopOf(true, facts({ spent: 1, progress: false }), 2)).toBe('no-progress');
    expect(stopOf(true, facts({ spent: 1, moved: true }), 2)).toBeNull();
    expect(stopOf(false, facts({ spent: 2 }), 2)).toBeNull();
  });
});

describe('fault.mts', () => {
  test('a repository with no contract at its base is red by the environment, and its steps are never run on the base', () => {
    expect(sideOf({ contract: false })).toBe('environment');
  });

  test('a step red on the base too is the environment\'s, and any other red step is a problem of the change', () => {
    expect(sideOf({ contract: true, onBase: () => true })).toBe('environment');
    expect(sideOf({ contract: true, onBase: () => false })).toBe('problems');
  });

  test('a file the change\'s own steps wrote and the repository does not ignore is a problem of the change', () => {
    expect(sideOf({ wrote: true })).toBe('problems');
  });

  test('a round is red on the change only by a problem of the change\'s own', () => {
    expect(redOnChange({ problems: [{}] })).toBe(true);
    expect(redOnChange({ problems: [] })).toBe(false);
    expect(redOnChange(null)).toBe(false);
  });
});

describe('blocking.mts', () => {
  const finding = { open: true, severity: 'high' };

  test('a high or medium finding blocks the work, a low one does not', () => {
    expect(['high', 'medium', 'low'].map((severity) => blocking({ severity }))).toEqual([true, true, false]);
  });

  test('the fix rounds take a blocking finding as its check reported it, while it is open', () => {
    expect(fixable(finding)).toBe(true);
    expect(fixable({ ...finding, severity: 'low' })).toBe(false);
    expect(fixable({ ...finding, open: false })).toBe(false);
  });

  test('a finding marked as a question waits for a decision, and a decided one is the fix rounds\' again', () => {
    const question = { ...finding, question: 'should an empty cart total zero?' };
    expect(asks(question)).toBe(true);
    expect(fixable(question)).toBe(false);
    expect(asks({ ...question, decision: 'zero' })).toBe(false);
    expect(fixable({ ...question, decision: 'zero' })).toBe(true);
  });
});

describe('triage.mts', () => {
  const neededAgents = (triage: Record<string, { needed: boolean }>) => Object.entries(triage).filter(([, d]) => d.needed).map(([agent]) => agent).sort();

  test('an agent the triage says nothing of is needed, so a missing triage runs every check', () => {
    expect(isNeeded(undefined, 'security')).toBe(true);
    expect(isNeeded({ reviewer: { needed: true, why: '' } }, 'security')).toBe(true);
    expect(isNeeded({ security: { needed: false, why: '' } }, 'security')).toBe(false);
  });

  test('a change to tests and docs alone calls for no security check', () => {
    expect(neededAgents(neededFor(new Set(['test', 'docs'])))).toEqual(['judge', 'live-checker', 'prover', 'reviewer', 'rules']);
  });

  test('a change to code, a view or configuration that ships calls for the security check', () => {
    for (const kind of ['source', 'ui', 'config'] as const) expect(neededFor(new Set([kind])).security!.needed, kind).toBe(true);
  });

  test('a file is a test by the repository\'s own rule first, then a doc, a stylesheet, a view, configuration or source', () => {
    expect(['src/a.rb', 'docs/a.md', 'a.css', 'App.tsx', 'config.yml'].map((file) => kindOf(file, () => false))).toEqual(['source', 'docs', 'style', 'ui', 'config']);
    expect(kindOf('src/a.rb', (file) => file === 'src/a.rb')).toBe('test');
    expect(kindOf('src/a.test.ts')).toBe('test');
  });

  test('the triage is read from the files a gate round found changed, with the tests its contract named', () => {
    const triage = triageOf({ changed: { api: ['checks/total.rb', 'README.md'] }, tests: { api: ['checks/total.rb'] } });
    expect(triage!.security!.needed).toBe(false);
    expect(triageOf({ changed: { api: ['checks/total.rb'] }, tests: { api: [] } })!.security!.needed).toBe(true);
  });

  test('a round that recorded no changed files gives no triage', () => {
    expect(triageOf({})).toBeUndefined();
    expect(triageOf(null)).toBeUndefined();
  });

  test('a node dispatches only the agents the change needs, each per repository or once for the whole change', () => {
    const triage = neededFor(new Set(['docs']));
    expect(dispatches('review', ['api', 'web'], triage)).toEqual([{ agent: 'reviewer', repo: 'api' }, { agent: 'reviewer', repo: 'web' }, { agent: 'rules', repo: 'all' }]);
    expect(dispatches('review', ['api'])).toEqual([{ agent: 'reviewer', repo: 'api' }, { agent: 'rules', repo: 'all' }, { agent: 'security', repo: 'all' }]);
  });
});

describe('proof.mts', () => {
  test('a recorded proof holds only for the content it ran on, in every repository', () => {
    expect(holds({ api: 't1', web: 'w1' }, { web: 'w1', api: 't1' })).toBe(true);
    expect(holds({ api: 't1' }, { api: 't2' })).toBe(false);
    expect(holds({ api: 't1' }, { api: 't1', web: 'w1' })).toBe(false);
  });

  test('a check recorded with no content is never taken as current', () => {
    expect(holds(null, { api: 't1' })).toBe(false);
    expect(holds(undefined, { api: 't1' })).toBe(false);
    expect(holds({ api: 't1' }, null)).toBe(false);
  });
});

describe('checkpoint.mts', () => {
  const at = (over: Partial<WaitFacts>): boolean => waits({ checkpoint: 'plan', straight: false, drive: false, fixDue: false, questions: false, ...over });

  test('the plan waits on a person\'s run unless the start is straight', () => {
    expect([at({}), at({ straight: true }), at({ drive: true })]).toEqual([true, false, false]);
  });

  test('the findings wait on a person\'s run while a fix round is due, and on a drive\'s run while a question is open', () => {
    const findings = (over: Partial<WaitFacts>) => at({ checkpoint: 'findings', ...over });
    expect([findings({ fixDue: true }), findings({ fixDue: true, straight: true }), findings({ questions: true })]).toEqual([true, false, false]);
    expect([findings({ drive: true, questions: true, straight: true }), findings({ drive: true, fixDue: true })]).toEqual([true, false]);
  });
});

describe('publication.mts', () => {
  const gate = (over: Partial<{ onContent: boolean; green: boolean; redOnChange: boolean }> = {}) => ({ onContent: true, green: false, redOnChange: true, ...over });

  test('a gate green on the worktrees\' content publishes', () => {
    expect(publication(gate({ green: true, redOnChange: false }), facts(), 2)).toEqual({ publish: 'ready' });
  });

  test('a gate that has not run on the worktrees\' content waits for a round, whatever its rounds', () => {
    expect(publication(null, facts(), 2)).toEqual({ publish: 'wait', why: 'not-on-content' });
    expect(publication(gate({ onContent: false, green: true }), facts({ spent: 2 }), 2)).toEqual({ publish: 'wait', why: 'not-on-content' });
  });

  test('a gate red on the change waits while it has a fix round left, and publishes as a draft once it has none', () => {
    expect(publication(gate(), facts({ spent: 1 }), 2)).toEqual({ publish: 'wait', why: 'red' });
    expect(publication(gate(), facts({ spent: 2 }), 2)).toEqual({ publish: 'draft' });
    expect(publication(gate(), facts({ spent: 1, moved: false }), 2)).toEqual({ publish: 'draft' });
  });

  test('a gate red only on the base publishes as a draft at once: no fix round can make it pass', () => {
    expect(publication(gate({ redOnChange: false }), facts(), 2)).toEqual({ publish: 'draft' });
  });
});

describe('miss.mts', () => {
  test('a check that did not run is a miss, and so is a not-needed its triage contradicts unless the agent has the say', () => {
    const triage = neededFor(new Set(['source']));
    expect(missed('not-run', 'judge', triage)).toBe(true);
    expect(missed('not-needed', 'security', triage)).toBe(true);
    expect(missed('not-needed', 'security', neededFor(new Set(['docs'])))).toBe(false);
    expect(missed('not-needed', 'rules', triage)).toBe(false);
    expect(missed('ran', 'judge', triage)).toBe(false);
  });

  test('a first miss asks the check again, and a second finishes it as not run', () => {
    expect([1, 2].map(afterMisses)).toEqual(['ask', 'not-run']);
  });
});

describe('each rule has one module', () => {
  const plugin = path.resolve(import.meta.dirname, '..');
  const sources = ['scripts', path.join('workflows', 'src')].flatMap((dir) => fs.readdirSync(path.join(plugin, dir), { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.mts')).map((file) => path.join(dir, file)));
  const read = (file: string) => fs.readFileSync(path.join(plugin, file), 'utf-8');
  const outside = (owner: string, pattern: RegExp) => sources.filter((file) => file !== path.join('scripts', 'run', 'rules', owner) && pattern.test(read(file)));

  test('only the rounds rule compares a loop\'s rounds with the run\'s cap', () => {
    expect(outside('rounds.mts', /\.(?:rounds|spent)!?\s*[<>]|[<>]=?\s*[A-Za-z_.!]+\.(?:rounds|spent)\b/)).toEqual([]);
  });

  test('only the blocking rule names the severities a fixer takes, or whether a question waits for a decision', () => {
    expect(outside('blocking.mts', /\[\s*'high',\s*'medium'\s*\]|\.question\s*!==\s*undefined/)).toEqual([]);
  });

  test('only the miss rule reads what a check answered of itself', () => {
    expect(outside('miss.mts', /\.outcome\s*[!=]==|'not-(?:run|needed)'/)).toEqual([]);
  });

  test('only the triage rule reads whether an agent is needed', () => {
    expect(outside('triage.mts', /\.needed\s*[!=]==/)).toEqual([]);
  });

  test('only the fault rule decides which side a red step is kept on, or that a round is red on the change', () => {
    expect(outside('fault.mts', /\.(?:environment|problems)\.push\(|\.problems\.length\s*>/)).toEqual([]);
  });

  test('only the checkpoint rule decides when a run stops at a checkpoint', () => {
    expect(outside('checkpoint.mts', /\bdrive\b[^\n]*&&[^\n]*\bquestions\b|\bquestions\b[^\n]*&&[^\n]*\bdrive\b|\bstraight\b[^\n]*&&[^\n]*\bfixDue\b/)).toEqual([]);
    expect(read(path.join('workflows', 'src', 'flow.mts'))).toMatch(/\bwaits\(/);
  });

  test('only the queue rule reads whether a blocker still holds a ticket', () => {
    expect(outside('queue.mts', /\bblockers?\b[^\n]*\.state\s*[!=]==|\.state\s*[!=]==\s*'closed'[^\n]*\bblockers?\b/)).toEqual([]);
  });

  test('only the intake rule decides whose body a drive builds from, and every read of a body goes through it', () => {
    expect(outside('intake.mts', /\.mayWrite\b[^\n]*(?:===|!==|\?)|\.kind\s*[!=]==\s*'(?:bot|unknown)'/)).toEqual([]);
    expect(read(path.join('scripts', 'run', 'drive.mts'))).toMatch(/\bintakeRefusal\(/);
    const reading = sources.filter((file) => /\.lookup\(/.test(read(file)) && file.startsWith(path.join('scripts', 'run', 'drive')));
    // Besides `liveBody` in drive.mts, only the two read-backs of what the session itself just wrote read a ticket.
    expect(reading.sort()).toEqual([path.join('scripts', 'run', 'drive-audit.mts'), path.join('scripts', 'run', 'drive-design.mts'), path.join('scripts', 'run', 'drive.mts')]);
    const reads = (file: string) => read(path.join('scripts', 'run', file)).split('\n').filter((line) => /\.(?:lookup|children)\(/.test(line)).map((line) => line.trim());
    expect(reads('drive-audit.mts')).toEqual([
      'const child = (await tracker.children(write.parent)).find((c) => c.id === ticket);',
      'const item = await trackerOf(write.ticket, deps.ports).lookup(write.ticket);',
    ]);
    expect(reads('drive-design.mts')).toEqual(['const item = await trackerOf(id, deps.ports).lookup(id);']);
  });

  test('only the merge rule decides a merge', () => {
    expect(outside('merge.mts', /\.tip\s*[!=]==|[!=]==\s*[\w.]*\.tip\b|\.draft\s*\)?\s*(?:\|\||&&)|--match-head-commit/)).toEqual([path.join('scripts', 'run', 'forge-write.mts')]);
    const pushing = sources.filter((file) => /\bpushTo\(/.test(read(file)) && file !== path.join('scripts', 'run', 'git.mts'));
    expect(pushing).toEqual([path.join('scripts', 'run', 'drive-merge.mts'), path.join('scripts', 'run', 'drive.mts')]);
    for (const file of pushing.filter((f) => f.endsWith('drive-merge.mts'))) expect(read(file)).toMatch(/\bticketMerge\(/);
    expect(read(path.join('scripts', 'run', 'drive-merge.mts'))).toMatch(/\bepicMerge\(/);
  });

  test('only the verifiable, navigate and merge rules decide when an epic builds, when the navigator runs and whether a review covers the epic\'s heads', () => {
    expect(outside('merge.mts', /JSON\.stringify\(Object\.entries\(/)).toEqual([]);
    const drive = read(path.join('scripts', 'run', 'drive.mts'));
    expect(drive).toMatch(/\breviewCovers\(/);
    expect(read(path.join('scripts', 'run', 'drive-design.mts'))).toMatch(/\bsameHeads\(/);
    expect(outside('verifiable.mts', /\bautonomous\s*[!=]==\s*false|\bprobe\??\.ok\s*[!=]==/)).toEqual([]);
    expect(drive).toMatch(/\.audit\.step\b/);
    expect(outside('verifiable.mts', /\badapted\.add\(|\benabledAt\.set\(/)).toEqual([]);
    expect(read(path.join('scripts', 'run', 'drive-view.mts'))).toMatch(/\benabling\(/);
    expect(read(path.join('scripts', 'run', 'drive-view.mts'))).toMatch(/\baudit\(facts\)/);
    expect(outside('navigate.mts', /\bFILE_TICKETS\b|\bTHEME_DECISIONS\b|\.merged\s*\*\s*2|\*\s*2\s*>=/)).toEqual([]);
    expect(drive).toMatch(/\bnavigateDue\(/);
    expect(drive).toMatch(/\bbeforeMerge\(/);
  });

  test('only the stop rule decides when a drive stops', () => {
    expect(outside('stop.mts', /\bmax(?:Failures|Tickets)\b\s*[<>]|[<>]=?\s*[\w.]*\bmax(?:Failures|Tickets)\b|\bconsecutiveFailures\(/)).toEqual([]);
  });

  test('only the proof rule decides whether a recorded gate round, proof or live run holds for a content', () => {
    expect(outside('proof.mts', /\.contents(?:\?\.)?(?:\[[^\]]*\])?\s*[!=]==|[!=]==\s*[\w.?]*\.contents\b|\bsameContent\b|\bproofStale\b/)).toEqual([]);
    for (const file of [path.join('scripts', 'gate.mts'), path.join('scripts', 'run', 'lifecycle.mts'), path.join('workflows', 'src', 'flow.mts'), path.join('scripts', 'run', 'rules', 'live.mts')]) {
      expect(read(file), file).toMatch(/\bholds\(/);
    }
  });

  test('the record and the workflow run one flow, which asks the rules whether a loop gets a round and whether the proof is taken again', () => {
    const flow = read(path.join('workflows', 'src', 'flow.mts'));
    for (const rule of ['gateMayFix', 'nodeMayFix', 'holds', 'afterMoved']) expect(flow, rule).toMatch(new RegExp(`\\b${rule}\\(`));
    expect(read(path.join('scripts', 'run', 'view.mts'))).toMatch(/from '\.\.\/\.\.\/workflows\/src\/flow\.mts'[\s\S]*\breplay\(flow\(/);
    expect(read(path.join('workflows', 'src', 'start.mts'))).toMatch(/\bconduct\(flow\(/);
  });

  test('where a run stands is read from one replay of its flow, which no other reader derives apart', () => {
    const view = path.join('scripts', 'run', 'view.mts');
    expect(sources.filter((file) => file !== view && /\breplay\(/.test(read(file)) && !file.startsWith(path.join('workflows', 'src')))).toEqual([]);
    expect(read(view).match(/\breplay\(flow\(/g)).toHaveLength(1);
    // Which rounds count and where a run waits are the flow's: no reader picks a round out of the gate's or reads a start's own terms.
    expect(sources.filter((file) => /\bargs\??\.straight\b|\.at\(-1\)[^\n]*\bclaimed\b|\bclaimed\b[^\n]*\.at\(-1\)/.test(read(file)))).toEqual([]);
  });

  test('a gate round is read by the number its answer names, or by the content it ran on, never by its place among the answers', () => {
    const readers = [path.join('scripts', 'run', 'view.mts'), path.join('workflows', 'src', 'flow.mts')];
    expect(readers.filter((file) => /\bclaimed\b|\broundBefore\b|\b(?:round|r|o)\.at\s*[<>]|\bin h\b[^\n]*\bround\b/.test(read(file)))).toEqual([]);
    expect(read(path.join('scripts', 'run', 'view.mts'))).toMatch(/round\.round === answer\.round/);
  });

  test('no file but the workflow\'s flow states the order of a run', () => {
    const flow = path.join('workflows', 'src', 'flow.mts');
    const grammar = path.join('scripts', 'run', 'labels.mts');
    // The names of a run's steps and stages: its labels' kinds, and the gate's loop.
    const stages = [...Object.keys(LABEL_PARTS), GATE_LOOP];
    const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    /** Every list literal of a source, nested ones included, as its text. */
    const lists = (text: string) => [...text.matchAll(/\[/g)].map(({ index }) => {
      let depth = 0;
      for (let at = index; at < text.length; at++) {
        depth += text[at] === '[' ? 1 : text[at] === ']' ? -1 : 0;
        if (depth === 0) return text.slice(index, at + 1);
      }
      return text.slice(index);
    });
    const named = (list: string) => new Set([...list.matchAll(/['"`]([\w-]+)['"`]/g)].map((m) => m[1]!).filter((word) => stages.includes(word)));
    // A step is asked only where its label is built: a label built anywhere else, by the grammar or by hand, names a step to ask.
    const asking = sources.filter((file) => file !== flow && file !== grammar
      && (/\blabelOf\(/.test(code(file)) || new RegExp(`['"\`](?:${stages.join('|')}):`).test(code(file))));
    // A list naming two or more of a run's stages is a sequence of them, as a run's legs and what remained of each were; a repository's gate steps are its own.
    const sequencing = sources.filter((file) => file !== flow && !file.startsWith(path.join('scripts', 'gate', '')) && lists(code(file)).some((list) => named(list).size >= 2));
    // A leg was a stretch of the order kept beside the flow.
    const legs = sources.filter((file) => /\blegs?\b|\bLEGS?\b/i.test(code(file)));
    expect({ asking, sequencing, legs }).toEqual({ asking: [], sequencing: [], legs: [] });
    expect(read(flow)).toMatch(/\bfunction\* order\(/);
  });
});
