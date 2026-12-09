// The plugin's boundaries, held on its source rather than on a behaviour.
// It installs on a stranger's machine, so nothing it ships names a home
// folder, a forge other than GitHub, a tracker's site or an owner. Its
// tracker and forge adapters are the sdlc plugin's, which a plugin cannot
// import, so the copies are held equal. And one module owns the names of a
// run folder's files, so a renamed file is renamed once.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

const plugin = path.resolve(import.meta.dirname, '..');
const sdlc = path.resolve(plugin, '..', 'sdlc');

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
  [/dsaenztagarro(?!\/claude-plugins\b)(?<!@dsaenztagarro)/, 'an owner'],
];

test('nothing shipped names a home folder, another forge, a tracker site or an owner', () => {
  const shipped = files(plugin).filter((file) => !/\/tests\/[^/]+\.mts$/.test(file));
  const found = shipped.flatMap((file) => {
    const text = fs.readFileSync(file, 'utf-8');
    return FORBIDDEN.filter(([pattern]) => pattern.test(text)).map(([, what]) => `${path.relative(plugin, file)}: ${what}`);
  });
  expect(found).toEqual([]);
});

test('the tracker and forge adapters are byte-identical to sdlc\'s', () => {
  for (const name of ['ports.mts', 'github.mts', 'jira.mts']) {
    expect(fs.readFileSync(path.join(plugin, 'scripts', name), 'utf-8'), name).toBe(fs.readFileSync(path.join(sdlc, 'scripts', name), 'utf-8'));
  }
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
