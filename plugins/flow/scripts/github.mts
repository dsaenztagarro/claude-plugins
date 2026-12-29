// The GitHub adapter, through the `gh` CLI. GitHub is both ports: its issues
// are a tracker, whose ticket id is `owner/repo#12`, and its pull requests are
// the forge every tracker's tickets are built on.
import { execFileSync } from 'node:child_process';
import type { Actor, Blocker, Child, Forge, Place, Ticket, Tracker } from './ports.mts';

/** git@github.com:o/r.git, ssh://git@github.com/o/r, https://github.com/o/r[.git] */
const ORIGIN = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/;
const URL_ITEM = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/;
const ID = /^([\w.-]+\/[\w.-]+)#(\d+)$/;
/** An issue number a branch name starts a segment with (`91-slug`, `feat/91-slug`, `worktree-issue-91`), never a key's (`SHOP-41-slug`). */
const BRANCH_NUMBERS = /(?:^|[/_-])(?:issue-|gh-)?(?<![A-Z][A-Z0-9]*-)(\d+)(?=[-_/]|$)/g;
/** Another tracker's key, as a pull request carries it: `PROJ-123`. */
const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
/** The verbs are any case, the key upper case only, so "fixes utf-8" names no ticket. */
const KEYS_CLOSED = /\b(?:[Cc]lose[sd]?|[Ff]ix(?:e[sd])?|[Rr]esolve[sd]?|[Pp]art of)\s+([A-Z][A-Z0-9]+-\d+)\b/g;
const VERBS = '(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|part of)';
/** How many pull requests a search reads: `gh` returns 30 by default, and a low ticket number appears in many bodies. */
const SEARCH_LIMIT = 1000;

export type Gh = (args: string[]) => string;

function realGh(args: string[]): string {
  try {
    return execFileSync('gh', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr?.trim();
    throw new Error(stderr || (err as Error).message);
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const place = (id: string): Place | null => {
  const match = ID.exec(id);
  return match ? { repo: match[1]!, number: Number(match[2]) } : null;
};

interface Listed { number: number; title: string; state: Ticket['state']; body?: string | null; labels?: { name: string }[]; repository_url: string }

const fullId = (item: Listed) => `${item.repository_url.replace(/^.*\/repos\//, '')}#${item.number}`;

/** An issue's author and the editor of each edit of its body, a page of a hundred at a time. */
const EDITS = 'query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){issue(number:$number){author{login __typename} userContentEdits(first:100,after:$cursor){nodes{editor{login __typename}} pageInfo{hasNextPage endCursor}}}}}';
interface Who { login: string; __typename: string }
interface EditsPage { author: Who | null; userContentEdits: { nodes: { editor: Who | null }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }

/** A person is a `User`, an app a `Bot`; anything else, and nobody, cannot be judged. */
const actorOf = (who: Who | null): Actor => {
  if (!who) return { id: '', kind: 'unknown' };
  return { id: who.login, kind: who.__typename === 'User' ? 'user' : who.__typename === 'Bot' ? 'bot' : 'unknown' };
};

export function github(gh: Gh = realGh): Tracker & Forge {
  const json = <T,>(args: string[]) => JSON.parse(gh(args)) as T;
  /** Every item of a list endpoint: `gh` refuses `--slurp` with `--jq`, so the pages are flattened here. */
  const listed = (path: string) => json<Listed[][]>(['api', '--paginate', '--slurp', `${path}?per_page=100`]).flat();
  return {
    name: 'GitHub',
    forms: ['https://github.com/owner/repo/issues/12, or /pull/12'],

    parse(arg) {
      const url = URL_ITEM.exec(arg);
      if (url) return `${url[1]}/${url[2]}#${url[3]}`;
      return ID.test(arg) ? arg : null;
    },

    inBranch(branch) {
      return [...new Set([...branch.matchAll(BRANCH_NUMBERS)].map((m) => `#${m[1]}`))];
    },

    place,

    project: () => null,

    async lookup(id) {
      const { repo, number } = place(id)!;
      try {
        const item = json<{ state: Ticket['state']; body?: string | null; pull_request?: unknown }>(['api', `repos/${repo}/issues/${number}`]);
        return { kind: item.pull_request ? 'pr' : 'issue', state: item.state, body: item.body ?? '' };
      } catch (err) {
        if (/HTTP 404|Not Found/.test((err as Error).message)) return null;
        throw err;
      }
    },

    async children(id): Promise<Child[]> {
      const { repo, number } = place(id)!;
      return listed(`repos/${repo}/issues/${number}/sub_issues`).map((child) => ({
        id: fullId(child), title: child.title, body: child.body ?? '', state: child.state, labels: (child.labels ?? []).map((label) => label.name),
      }));
    },

    async blockedBy(id): Promise<Blocker[]> {
      const { repo, number } = place(id)!;
      return listed(`repos/${repo}/issues/${number}/dependencies/blocked_by`).map((blocker) => ({ id: fullId(blocker), title: blocker.title, state: blocker.state }));
    },

    async actors(id) {
      const { repo, number } = place(id)!;
      const [owner, name] = repo.split('/');
      const found: Actor[] = [];
      let cursor: string | null = null;
      for (let first = true; first || cursor !== null; first = false) {
        const page: EditsPage = json<{ data: { repository: { issue: EditsPage } } }>([
          'api', 'graphql', '-f', `query=${EDITS}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${number}`,
          ...(cursor === null ? [] : ['-f', `cursor=${cursor}`]),
        ]).data.repository.issue;
        if (first) found.push(actorOf(page.author));
        found.push(...page.userContentEdits.nodes.map((edit) => actorOf(edit.editor)));
        cursor = page.userContentEdits.pageInfo.hasNextPage ? page.userContentEdits.pageInfo.endCursor : null;
      }
      return found.filter((actor, at) => found.findIndex((other) => other.id === actor.id && other.kind === actor.kind) === at);
    },

    async mayWrite(_id, actor, repos) {
      for (const repo of repos) {
        try {
          const { permission } = json<{ permission: string }>(['api', `repos/${repo}/collaborators/${encodeURIComponent(actor)}/permission`]);
          if (permission !== 'admin' && permission !== 'write') return false;
        } catch (err) {
          if (/HTTP 404|Not Found/.test((err as Error).message)) return false;
          throw err;
        }
      }
      return true;
    },

    repoOf(origin) {
      const match = ORIGIN.exec(origin);
      return match ? `${match[1]}/${match[2]}` : null;
    },

    async closes({ repo, number }) {
      const pr = json<{ body?: string; closingIssuesReferences: { number: number; repository: { name: string; owner: { login: string } } }[] }>(
        ['pr', 'view', String(number), '-R', repo, '--json', 'closingIssuesReferences,body']);
      const issues = pr.closingIssuesReferences.map((ref) => `${ref.repository.owner.login}/${ref.repository.name}#${ref.number}`);
      const keys = [...(pr.body ?? '').matchAll(KEYS_CLOSED)].map((m) => m[1]!);
      return [...new Set([...issues, ...keys])];
    },

    // The search matches any mention, a `## Sequence` neighbour included, so each body is read for a line that closes
    // or carries the ticket: by reference or URL for a GitHub issue, by key for another tracker's ticket.
    async pullRequests(ticket, repo, state) {
      const issue = place(ticket);
      let search: string;
      let reference: string;
      if (issue) {
        const named = `(?:https://github\\.com/${escape(issue.repo)}/issues/|${escape(issue.repo)}#)${issue.number}`;
        search = String(issue.number);
        reference = repo === issue.repo ? `(?:${named}|#${issue.number})(?!\\d)` : `${named}(?!\\d)`;
      } else if (KEY.test(ticket)) {
        search = ticket;
        reference = `${escape(ticket)}\\b`;
      } else {
        return [];
      }
      const carries = new RegExp(`\\b${VERBS}\\s+${reference}`, 'i');
      const prs = json<{ number: number; body: string }[]>(['pr', 'list', '-R', repo, '--state', state, '--search', `${search} in:body`,
        '--limit', String(SEARCH_LIMIT), '--json', 'number,body']);
      return prs.filter((pr) => carries.test(pr.body)).map((pr) => pr.number);
    },
  };
}
