// Who wrote a GitHub ticket's body, and whether they may write: the facts a drive's intake rule judges, read through
// two Tracker reads. Contract: the author comes first and then each editor of the body over every page of its edit
// history; an actor GitHub cannot name is `unknown`, never a user; write access is `admin` or `write` on every
// repository asked; a refused read throws GitHub's own reason, which the caller stops on. Without the whole history,
// an edit by a person without write access stood behind a page of the owner's own.
import { expect, test } from 'vitest';
import { github } from '../scripts/github.mts';

type Who = { login: string; type: 'User' | 'Bot' | 'Organization' } | null;
const PEOPLE: Record<string, { author: Who; editors: Who[] }> = {
  'acme/api#30': { author: { login: 'dev', type: 'User' }, editors: [{ login: 'dev', type: 'User' }] },
  'acme/api#31': { author: { login: 'dev', type: 'User' }, editors: [{ login: 'dev', type: 'User' }, { login: 'ops', type: 'User' }, { login: 'late', type: 'User' }] },
  'acme/api#32': { author: null, editors: [null] },
  'acme/api#33': { author: { login: 'robot[bot]', type: 'Bot' }, editors: [{ login: 'robot[bot]', type: 'Bot' }, { login: 'acme', type: 'Organization' }] },
};
const PERMISSION: Record<string, string> = { 'acme/api:dev': 'admin', 'acme/web:dev': 'write', 'acme/api:ops': 'write', 'acme/web:ops': 'read', 'acme/api:late': 'read' };

const calls: string[][] = [];
const people = github((args) => {
  calls.push(args);
  if (args[0] === 'api' && args[1] === 'graphql') {
    const field = (name: string) => args.find((a, i) => a.startsWith(`${name}=`) && ['-f', '-F'].includes(args[i - 1]!))?.split('=')[1];
    const entry = PEOPLE[`${field('owner')}/${field('name')}#${field('number')}`]!;
    const start = field('cursor') ? Number(field('cursor')) : 0;
    const page = entry.editors.slice(start, start + 2);
    const edit = (editor: Who) => ({ editor: editor && { login: editor.login, __typename: editor.type } });
    return JSON.stringify({ data: { repository: { issue: {
      author: entry.author && { login: entry.author.login, __typename: entry.author.type },
      userContentEdits: { nodes: page.map(edit), pageInfo: { hasNextPage: start + 2 < entry.editors.length, endCursor: String(start + 2) } },
    } } } });
  }
  const permission = /^repos\/([^/]+\/[^/]+)\/collaborators\/([^/]+)\/permission$/.exec(args[1] ?? '');
  if (args[0] === 'api' && permission) {
    if (permission[2] === 'gone') throw new Error('gh: Not Found (HTTP 404)');
    if (permission[2] === 'locked') throw new Error('gh: Resource not accessible by personal access token (HTTP 403)');
    return JSON.stringify({ permission: PERMISSION[`${permission[1]}:${permission[2]}`] ?? 'none' });
  }
  throw new Error(`unexpected gh ${args.join(' ')}`);
});

test("a ticket's actors are its author, then each editor of its body across every page of edits", async () => {
  expect(await people.actors('acme/api#31')).toEqual([{ id: 'dev', kind: 'user' }, { id: 'ops', kind: 'user' }, { id: 'late', kind: 'user' }]);
  expect(calls.filter((c) => c[1] === 'graphql' && c.some((a) => a.startsWith('cursor='))), 'the second page of edits is read').toHaveLength(1);
});

test('a bot is a bot, and an organization, a missing author or a missing editor cannot be named', async () => {
  expect(await people.actors('acme/api#33')).toEqual([{ id: 'robot[bot]', kind: 'bot' }, { id: 'acme', kind: 'unknown' }]);
  expect(await people.actors('acme/api#32')).toEqual([{ id: '', kind: 'unknown' }]);
});

test('a user may write where the permission is admin or write on every repository, and nowhere less', async () => {
  expect(await people.mayWrite('acme/api#30', 'dev', ['acme/api', 'acme/web'])).toBe(true);
  expect(await people.mayWrite('acme/api#30', 'ops', ['acme/api'])).toBe(true);
  expect(await people.mayWrite('acme/api#30', 'ops', ['acme/api', 'acme/web']), 'read on one repository').toBe(false);
  expect(await people.mayWrite('acme/api#30', 'late', ['acme/api'])).toBe(false);
  expect(await people.mayWrite('acme/api#30', 'stranger', ['acme/api'])).toBe(false);
});

test("a user the forge does not know may not write, and a refused permission read throws the forge's reason", async () => {
  expect(await people.mayWrite('acme/api#30', 'gone', ['acme/api'])).toBe(false);
  await expect(people.mayWrite('acme/api#30', 'locked', ['acme/api'])).rejects.toThrow(/Resource not accessible.*403/);
});
