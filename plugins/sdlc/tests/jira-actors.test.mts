// Who wrote a Jira ticket's description, and whether they may edit it: the facts a drive's intake rule judges.
// Contract: the creator comes first and then the author of each changelog entry that changed the description, over
// every page of the changelog; an app is a bot, and a creator, an author or an account type Jira does not name is
// `unknown`; write access is Jira's Edit Issues permission on the issue, read from the users who hold it; a refused
// read (401, 403) throws with the status, which the caller stops on.
import { expect, test } from 'vitest';
import { jira, type JiraSettings } from '../scripts/jira.mts';

const SITE: JiraSettings = { baseUrl: 'https://acme.atlassian.net', email: 'dev@example.com', token: 'not-a-real-token' };
const person = (accountId: string, accountType = 'atlassian') => ({ accountId, accountType });
const entry = (author: object | undefined, field = 'description') => ({ ...(author ? { author } : {}), items: [{ field }] });

const CREATOR: Record<string, object | null> = { 'SHOP-50': person('u-dev'), 'SHOP-51': person('u-dev'), 'SHOP-52': null, 'SHOP-53': person('app-1', 'app') };
const CHANGELOG: Record<string, object[]> = {
  'SHOP-50': [entry(person('u-dev'))],
  'SHOP-51': [entry(person('u-dev')), entry(person('u-ops'), 'summary'), entry(person('u-ops')), entry(person('u-late'))],
  'SHOP-52': [entry(undefined)],
  'SHOP-53': [entry(person('app-1', 'app')), entry(person('c-1', 'customer'))],
};
const EDITORS = ['u-dev', 'u-ops'];

function fakeFetch(seen: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    seen.push(url.pathname + url.search);
    const issue = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(url.pathname);
    if (issue) return new Response(JSON.stringify({ key: issue[1], fields: { creator: CREATOR[issue[1]!] } }));
    const log = /^\/rest\/api\/3\/issue\/([^/]+)\/changelog$/.exec(url.pathname);
    if (log) {
      const all = CHANGELOG[log[1]!]!;
      const startAt = Number(url.searchParams.get('startAt') ?? 0);
      const values = all.slice(startAt, startAt + 2);
      return new Response(JSON.stringify({ values, startAt, maxResults: 2, total: all.length, isLast: startAt + 2 >= all.length }));
    }
    if (url.pathname === '/rest/api/3/user/permission/search') {
      const account = url.searchParams.get('accountId')!;
      if (account === 'locked') return new Response('{}', { status: 403 });
      expect(url.searchParams.get('permissions')).toBe('EDIT_ISSUES');
      return new Response(JSON.stringify(EDITORS.includes(account) ? [{ accountId: account }] : []));
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

test("a ticket's actors are its creator, then the author of each description edit across every page of the changelog", async () => {
  const seen: string[] = [];
  expect(await jira(SITE, fakeFetch(seen)).actors('SHOP-51')).toEqual([{ id: 'u-dev', kind: 'user' }, { id: 'u-ops', kind: 'user' }, { id: 'u-late', kind: 'user' }]);
  expect(seen.filter((url) => url.includes('/changelog')), 'both pages are read').toHaveLength(2);
});

test('an app is a bot, and a missing creator, a changelog entry with no author or an unnamed account type cannot be judged', async () => {
  expect(await jira(SITE, fakeFetch()).actors('SHOP-53')).toEqual([{ id: 'app-1', kind: 'bot' }, { id: 'c-1', kind: 'unknown' }]);
  expect(await jira(SITE, fakeFetch()).actors('SHOP-52')).toEqual([{ id: '', kind: 'unknown' }]);
});

test('a user may write when Jira lists them among those who may edit the issue, whatever repositories are asked', async () => {
  const tickets = jira(SITE, fakeFetch());
  expect(await tickets.mayWrite('SHOP-50', 'u-dev', [])).toBe(true);
  expect(await tickets.mayWrite('SHOP-50', 'u-dev', ['acme/shop'])).toBe(true);
  expect(await tickets.mayWrite('SHOP-50', 'u-late', [])).toBe(false);
});

test("a refused permission read throws Jira's status", async () => {
  await expect(jira(SITE, fakeFetch()).mayWrite('SHOP-50', 'locked', [])).rejects.toThrow(/403/);
});
