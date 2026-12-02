// The skills, held to the code they drive. A skill is prose the session
// follows, so nothing runs it: a script it names that moved, an agent it
// dispatches that the guard refuses, or a leg it lists that the record does
// not have, would only show in a live run, as a session told to do what
// cannot be done.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { decide } from '../scripts/guard.mts';
import { CHECKPOINT_AFTER, LEGS, PLUGIN } from '../scripts/run/model.mts';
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
  expect(skills.map((s) => s.name).sort()).toEqual(['build', 'design']);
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

test('the build skill\'s legs are the record\'s', () => {
  const build = skills.find((s) => s.name === 'build')!.text;
  const section = /^## The legs$([\s\S]*?)(?=^## )/m.exec(build)?.[1] ?? '';
  const rows = [...section.matchAll(/^\| `(\w+)` \|.*\| (?:`(\w+)`|—) \|$/gm)].map((m) => [m[1], m[2] ?? null]);
  expect(rows).toEqual(LEGS.map((leg) => [leg, CHECKPOINT_AFTER[leg] ?? null]));
});
