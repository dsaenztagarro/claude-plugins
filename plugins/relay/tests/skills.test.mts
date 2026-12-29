// The skills, held to the code they drive. A skill is prose the session
// follows, so nothing runs it: a script it names that moved, an agent it
// dispatches that the guard refuses, or a verb the record does not have,
// would only show in a live run, as a session told to do what cannot be
// done.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { decide } from '../scripts/guard.mts';
import { PLUGIN } from '../scripts/run/model.mts';
import { run } from './run-fixture.mts';

const plugin = path.resolve(import.meta.dirname, '..');
const skills = fs.readdirSync(path.join(plugin, 'skills')).map((name) => ({ name, text: fs.readFileSync(path.join(plugin, 'skills', name, 'SKILL.md'), 'utf-8') }));
const exists = (...parts: string[]) => fs.existsSync(path.join(plugin, ...parts));

const scriptsNamed = (text: string) => [...new Set([
  ...[...text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([\w./-]+\.mts)/g)].map((m) => m[1]!),
  ...[...text.matchAll(/`([\w-]+\.mts)\b/g)].map((m) => m[1]!),
])];
const pluginNames = (text: string) => [...new Set([...text.matchAll(new RegExp(`\\b${PLUGIN}:([\\w-]+)`, 'g'))].map((m) => m[1]!))];

test('every script, agent and workflow a skill names exists', () => {
  expect(skills.map((s) => s.name).sort()).toEqual(['build', 'design', 'drive']);
  const build = skills.find((s) => s.name === 'build')!.text;
  expect(scriptsNamed(build)).toEqual(expect.arrayContaining(['item.mts', 'run-record.mts', 'gate.mts']));
  expect(pluginNames(build)).toEqual(expect.arrayContaining(['build-nodes', 'planner', 'verifier']));

  const missing = skills.flatMap(({ name, text }) => [
    ...scriptsNamed(text).filter((script) => !exists('scripts', script)).map((script) => `${name}: scripts/${script}`),
    ...pluginNames(text).filter((n) => !exists('agents', `${n}.md`) && !exists('skills', n, 'SKILL.md') && !exists('workflows', `${n}.js`)).map((n) => `${name}: ${PLUGIN}:${n}`),
  ]);
  expect(missing).toEqual([]);
});

test('a skill names no agent the session may not dispatch', () => {
  const r = run();
  const named = skills.flatMap(({ name, text }) => pluginNames(text).filter((n) => exists('agents', `${n}.md`)).map((agent) => ({ name, agent })));
  const refused = named.filter(({ agent }) => decide({
    hook_event_name: 'PreToolUse', tool_name: 'Agent', session_id: 's', cwd: r.record.folder,
    tool_input: { subagent_type: `${PLUGIN}:${agent}`, prompt: 'go' },
  }) !== null);
  expect(refused).toEqual([]);
});

// A branch a skill names itself outlives the pass it was cut for, and the next pass of the ticket collides with it.
test('a skill names no branch of a run itself: it cuts the one the record prints', () => {
  const spelled = skills.flatMap(({ name, text }) => [...text.matchAll(new RegExp(`(?<![\\w./])${PLUGIN}/[<\\w]`, 'g'))].map((m) => `${name}: ${m[0]}`));
  expect(spelled).toEqual([]);
  expect(skills.find((s) => s.name === 'build')!.text).toMatch(/run-record\.mts worktrees <key>/);
});

test('the build skill cuts its worktrees through the record and spells no git worktree command', () => {
  const build = skills.find((s) => s.name === 'build')!.text;
  expect(build).toMatch(/run-record\.mts worktrees <key>/);
  expect(build).not.toMatch(/\bgit\b[^\n]*\bworktree\s+(?:add|remove|prune)|\bcloned <key>/);
});

test('every verb the build skill runs is one run-record.mts has, and the skill states no order of the run\'s own', () => {
  const build = skills.find((s) => s.name === 'build')!.text;
  const script = fs.readFileSync(path.join(plugin, 'scripts', 'run-record.mts'), 'utf-8');
  const has = new Set([...script.matchAll(/case '([\w-]+)'/g)].map((m) => m[1]!).concat('start'));
  const verbs = [...new Set([...build.matchAll(/run-record\.mts ([a-z][\w-]*)/g)].map((m) => m[1]!))];
  expect(verbs.filter((verb) => !has.has(verb))).toEqual([]);
  expect(build).not.toMatch(/\blegs?\b/i);
});

test('the drive skill names drive.mts and the drive-nodes workflow and spells no branch', () => {
  const drive = skills.find((s) => s.name === 'drive')!.text;
  expect(scriptsNamed(drive)).toEqual(expect.arrayContaining(['drive.mts', 'item.mts', 'run-record.mts']));
  expect(pluginNames(drive)).toContain('drive-nodes');
  expect(drive).toMatch(/run-record\.mts worktrees '<ticket>'/);
  expect(drive).not.toMatch(/\bgit\b[^\n]*\bworktree\s+(?:add|remove|prune)|\bgit\s+(?:push|merge|checkout|branch)\b|\bgh\s+pr\s+(?:create|merge)\b/);
});

test('every verb the drive skill runs is one drive.mts has, and every step next names has a row', () => {
  const drive = skills.find((s) => s.name === 'drive')!.text;
  const script = fs.readFileSync(path.join(plugin, 'scripts', 'drive.mts'), 'utf-8');
  const has = new Set([...script.matchAll(/case '([\w-]+)'/g)].map((m) => m[1]!).concat('start'));
  const verbs = [...new Set([...drive.matchAll(/drive\.mts ([a-z][\w-]*)/g)].map((m) => m[1]!))];
  expect(verbs.filter((verb) => !has.has(verb))).toEqual([]);
  const table = /^\| `next` names[\s\S]*?(?=^The drive's agents are run)/m.exec(drive)?.[0] ?? '';
  const steps = ['launch', 'ingest', 'clarify', 'decide', 'design', 'post', 'review', 'probe', 'audit', 'replan', 'navigate', 'sync', 'run', 'build', 'merge', 'epic-pr', 'merge-epic', 'resume', 'stop', 'end'];
  expect(steps.filter((step) => !table.includes(`\`${step}\``))).toEqual([]);
});

test('a drive\'s run takes the steps of its start in order: worktrees, the brief, then the drive\'s approval', () => {
  const drive = skills.find((s) => s.name === 'drive')!.text;
  const at = (word: string) => drive.indexOf(word);
  expect(at('run-record.mts worktrees')).toBeGreaterThan(0);
  expect(at('--for build --drive')).toBeGreaterThan(at('run-record.mts worktrees'));
  expect(at('drive.mts approve')).toBeGreaterThan(at('--for build --drive'));
  expect(drive).toMatch(/`run-record\.mts approve-live` is refused on a drive's run/);
});

test('the build skill\'s section for a drive leaves intake, start, approval and merging to the drive', () => {
  const build = skills.find((s) => s.name === 'build')!.text;
  const section = /^## Under a drive$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(build)?.[1] ?? '';
  expect(section).toMatch(/drive\.mts merge/);
  expect(section).toMatch(/drive\.mts next/);
  expect(section).toMatch(/Closes/);
});
