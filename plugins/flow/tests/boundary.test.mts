// The plugin's boundaries, held on its source rather than on a behaviour.
// It installs on a stranger's machine, so nothing it ships names a home
// folder, a forge other than GitHub, a tracker's site or an owner; the same
// holds for the text the plugins beside it ship, which have no tests of their
// own, and so does which of their skills the model is offered. And one module
// owns the names of a run folder's files, so a renamed file is renamed once.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

const plugin = path.resolve(import.meta.dirname, '..');
const plugins = path.resolve(plugin, '..');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.name === 'node_modules' || entry.name === 'dev') return [];
    return entry.isDirectory() ? files(full) : [full];
  });
}

const FORBIDDEN: [RegExp, string][] = [
  [/\/(?:Users|home)\/(?!dev\/)[\w.-]+/, 'a home folder'],
  [/bitbucket|gitlab/i, 'a forge other than GitHub'],
  [/[\w-]+\.atlassian\.net/, 'a tracker site'],
  [/dsaenztagarro(?!\/claude-plugins\b)/, 'an owner'],
];

test('nothing shipped names a home folder, another forge, a tracker site or an owner', () => {
  const own = files(plugin).filter((file) => !/\/tests\/[^/]+\.mts$/.test(file));
  const beside = files(plugins).filter((file) => !file.startsWith(`${plugin}${path.sep}`) && /\/(skills|agents|references|evals)\//.test(file) && !/\/evals\/results\//.test(file));
  const found = [...own, ...beside].flatMap((file) => {
    const text = fs.readFileSync(file, 'utf-8');
    return FORBIDDEN.filter(([pattern]) => pattern.test(text)).map(([, what]) => `${path.relative(plugins, file)}: ${what}`);
  });
  expect(found).toEqual([]);
});

// A skill starts when a person types its command. The model is offered only the four it has to reach on its own,
// so a request in plain words never leaves it choosing between two plugins' skills for the same job.
const OFFERED = ['ds:figma', 'ds:handoff', 'lean:git-push', 'lean:template-feedback'];

const shipped = fs.readdirSync(plugins).filter((name) => fs.existsSync(path.join(plugins, name, 'skills')));
const skillsOf = (name: string) => fs.readdirSync(path.join(plugins, name, 'skills')).filter((skill) => fs.existsSync(path.join(plugins, name, 'skills', skill, 'SKILL.md')));
const frontmatter = (name: string, skill: string) => fs.readFileSync(path.join(plugins, name, 'skills', skill, 'SKILL.md'), 'utf-8').split('\n---\n')[0]!;

test('only four skills are offered to the model, and a typed one does not say when to use it', () => {
  const all = shipped.flatMap((name) => skillsOf(name).map((skill) => ({ id: `${name}:${skill}`, head: frontmatter(name, skill) })));
  expect(all.length).toBeGreaterThan(OFFERED.length);
  const typed = all.filter(({ head }) => /^disable-model-invocation: true$/m.test(head));
  expect(all.filter((skill) => !typed.includes(skill)).map(({ id }) => id).sort()).toEqual(OFFERED);
  expect(typed.filter(({ head }) => /\bUse (?:when|right|before|for)\b/.test(head)).map(({ id }) => id)).toEqual([]);
});

// A typed skill cannot be called by another, so a step that is another skill's names that skill's file to read.
test('every skill file a plugin\'s text names is one the plugin ships', () => {
  const named = shipped.flatMap((name) => files(path.join(plugins, name))
    .filter((file) => file.endsWith('.md') && /\/(skills|agents|references)\//.test(file))
    .flatMap((file) => [...fs.readFileSync(file, 'utf-8').matchAll(/skills\/([\w-]+)\/SKILL\.md/g)].map((m) => ({ name, skill: m[1]!, file: path.relative(plugins, file) }))));
  expect([...new Set(named.map(({ name, skill }) => `${name}:${skill}`))]).toEqual(expect.arrayContaining(['lean:close', 'lean:review', 'lean:plan', 'flow:build', 'ds:adopt']));
  expect(named.filter(({ name, skill }) => !skillsOf(name).includes(skill)).map(({ file, skill }) => `${file}: ${skill}`)).toEqual([]);
});

// The writers read facts in order to write facts: the gate the round before, ingest the answers it has not taken.
// Every other module reads the pass through its view.
const FOLDS = ['run/record.mts', 'run/view.mts', 'run/drive-view.mts', 'run/drive-design.mts', 'gate.mts', 'run/ingest.mts'];

test('a reader of a run reads its view, never the record\'s events', () => {
  const scripts = path.join(plugin, 'scripts');
  const folding = files(scripts).filter((file) => file.endsWith('.mts') && !FOLDS.includes(path.relative(scripts, file)))
    .filter((file) => /\.(?:of|last|pass)\(|\.events\b/.test(fs.readFileSync(file, 'utf-8')))
    .map((file) => path.relative(scripts, file));
  expect(folding).toEqual([]);
});

test('only one module spells the names of a run folder\'s files', () => {
  const owner = path.join(plugin, 'scripts', 'run', 'record.mts');
  const names = [...fs.readFileSync(owner, 'utf-8').matchAll(/path\.join\(\w+(?:\(folder\)\.\w+)?, [`'](.+?)[`']\)/g)].map((m) => m[1]!.replace(/\$\{.*?\}/g, '').replace(/^\.+|\.+$/g, ''));
  expect(names).toEqual(expect.arrayContaining(['record.jsonl', 'brief.md', 'plan.md', 'handoff.md']));
  const spelled = files(path.join(plugin, 'scripts')).filter((file) => file !== owner).flatMap((file) => {
    const text = fs.readFileSync(file, 'utf-8');
    return names.filter((name) => name.includes('.') && new RegExp(`['\`/]${name.replace(/\./g, '\\.')}`).test(text)).map((name) => `${path.relative(plugin, file)}: ${name}`);
  });
  expect(spelled).toEqual([]);
});

// Each kind of IO that more than one caller needs has one module that spells it. A command spelled in the shell
// form (`git worktree`) or as an argument list (`'worktree'`) anywhere else is a second writer of the same act;
// the guard names these commands only to refuse them.
function spelledOutside(owner: string, patterns: RegExp[]): string[] {
  const roots = [path.join(plugin, 'scripts'), path.join(plugin, 'workflows', 'src')];
  return roots.flatMap((root) => files(root)).filter((file) => file.endsWith('.mts') && file !== owner && path.basename(file) !== 'guard.mts')
    .filter((file) => patterns.some((pattern) => pattern.test(fs.readFileSync(file, 'utf-8'))))
    .map((file) => path.relative(plugin, file));
}

const quoted = (word: string) => `['"\`]${word}['"\`]`;

test('only the workspace seam spells a worktree command', () => {
  const owner = path.join(plugin, 'scripts', 'run', 'workspace.mts');
  expect(fs.existsSync(owner)).toBe(true);
  expect(spelledOutside(owner, [/\bgit\s+(?:-\S+\s+\S+\s+)*worktree\b/, new RegExp(quoted('worktree'))])).toEqual([]);
});

test('only the forge seam spells a pull request command', () => {
  const owner = path.join(plugin, 'scripts', 'run', 'forge-write.mts');
  expect(fs.existsSync(owner)).toBe(true);
  expect(spelledOutside(owner, [/\bgh\s+pr\s+(?:create|merge)\b/, new RegExp(`${quoted('pr')},\\s*${quoted('(?:create|merge)')}`)])).toEqual([]);
});

test('only the git seam spells a push to a branch', () => {
  const owner = path.join(plugin, 'scripts', 'run', 'git.mts');
  expect(spelledOutside(owner, [/\bgit\s+(?:-\S+\s+\S+\s+)*push\b/, new RegExp(quoted('push')), /refs\/heads\//])).toEqual([]);
});

test('no file but the content module spells the git commands that take a content id', () => {
  const owner = path.join(plugin, 'scripts', 'run', 'content.mts');
  expect(fs.existsSync(owner)).toBe(true);
  expect(spelledOutside(owner, [/\bwrite-tree\b/, /\bGIT_INDEX_FILE\b/, new RegExp(`${quoted('add')},\\s*${quoted('-A')}`), /\bgit\s+(?:-\S+\s+\S+\s+)*add\s+-A\b/])).toEqual([]);
});

test('no code but publish decides whether a commit is publish\'s', () => {
  const owner = path.join(plugin, 'scripts', 'run', 'publish.mts');
  const roots = [path.join(plugin, 'scripts'), path.join(plugin, 'workflows', 'src')];
  const reading = roots.flatMap((root) => files(root)).filter((file) => file.endsWith('.mts') && /\.committed\b/.test(fs.readFileSync(file, 'utf-8')));
  expect(reading.map((file) => path.relative(plugin, file))).toEqual([path.relative(plugin, owner)]);
});
