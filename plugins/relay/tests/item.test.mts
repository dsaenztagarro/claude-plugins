// relay's intake: what the two skills take from the user, through the tracker
// and forge ports. Contract: relay works on one open ticket at a time, and
// builds only from a design a person signed off in its description; every
// refusal names the relay command that applies instead. An argument takes the
// forms sdlc's does, from one checkout or a workspace of checkouts, and the
// resolver is relay's own copy, so its forms are held here too. The ports here
// are in-memory fakes of a forge-native tracker, "Hub".
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import { main } from '../scripts/item.mts';
import type { Forge, Tracker } from '../scripts/ports.mts';
import { check, design, fromBranch, parse, repositories, resolve, type Ports } from '../scripts/resolver.mts';
import { liveDigest } from '../scripts/run/rules/live.mts';
import { folder } from './run-fixture.mts';

interface Remote { kind: 'issue' | 'pr'; state?: 'open' | 'closed'; body?: string; closes?: string[]; children?: string[] }

const SIGNED = (more = '') => `Spans two.\n\n<!-- design:start -->\n## Design\n\n**Kind:** bug\n${more}\n### Acceptance\n- the total adds up\n\n**Signed off:** dev, 2026-11-30\n<!-- design:end -->\n`;

const REMOTE: Record<string, Remote> = {
  'acme/api#12': { kind: 'issue', body: SIGNED('\n### Repositories\n- acme/api\n- acme/web\n') },
  'acme/api#13': { kind: 'issue', body: '## Design\n\n**Kind:** story\n\n### Acceptance\n- the list sorts\n' },
  'acme/api#14': { kind: 'issue', body: 'No design yet.\n\n**Signed off:** not in a design section\n' },
  'acme/api#20': { kind: 'pr', closes: ['acme/api#12', 'acme/web#3'] },
  'acme/api#7': { kind: 'issue', state: 'closed', body: SIGNED() },
  'acme/api#50': { kind: 'issue', children: ['acme/api#12', 'acme/api#13'] },
  'acme/web#12': { kind: 'issue', body: SIGNED() },
};

function hub(): Ports {
  const fake: Tracker & Forge = {
    name: 'Hub',
    forms: ['https://hub.test/owner/repo/12'],
    parse: (arg) => (/^[\w.-]+\/[\w.-]+#\d+$/.test(arg) ? arg : null),
    inBranch: (branch) => [...branch.matchAll(/(?:^|\/)(\d+)(?=[-_/]|$)/g)].map((m) => `#${m[1]}`),
    place: (id) => {
      const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(id);
      return match ? { repo: match[1]!, number: Number(match[2]) } : null;
    },
    project: () => null,
    lookup: async (id) => (REMOTE[id] ? { kind: REMOTE[id].kind, state: REMOTE[id].state ?? 'open', body: REMOTE[id].body ?? '' } : null),
    children: async (id) => (REMOTE[id]?.children ?? []).map((child) => ({ id: child, title: '', body: REMOTE[child]?.body ?? '', state: REMOTE[child]?.state ?? 'open', labels: [] })),
    blockedBy: async () => [],
    actors: async () => [],
    mayWrite: async () => false,
    repoOf: (origin) => /[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin)?.[1] ?? null,
    closes: async ({ repo, number }) => REMOTE[`${repo}#${number}`]?.closes ?? [],
    pullRequests: async () => [],
  };
  return { trackers: [fake], forge: fake };
}

let workspace: string;
let api: string;
function checkout(name: string): string {
  const dir = path.join(workspace, name);
  fs.mkdirSync(dir);
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', `git@hub.test:acme/${name}.git`]);
  return dir;
}
beforeAll(() => {
  workspace = folder();
  api = checkout('api');
  checkout('web');
});
const at = (purpose: 'build' | 'design') => ({ cwd: api, ...hub(), for: purpose });

test('a ticket with a signed-off design resolves for build with its kind and its repositories', async () => {
  expect(await resolve('#12', at('build'))).toMatchObject({
    ref: '#12', kind: 'issue', repositories: ['acme/api', 'acme/web'], design: { signedOff: 'dev, 2026-11-30', kind: 'bug' },
  });
});

test('build refuses a ticket with no signed-off design and names relay:design, which takes it', async () => {
  for (const ticket of ['#13', '#14']) {
    await expect(resolve(ticket, at('build'))).rejects.toThrow(`${ticket} has no signed-off design: /relay:design ${ticket} writes one, and a person signs it off`);
    expect(await resolve(ticket, at('design'))).toMatchObject({ design: { signedOff: null } });
  }
  expect(design(REMOTE['acme/api#13']!.body!)).toEqual({ signedOff: null, autonomous: null, kind: 'story', live: [], openPoints: [] });
});

test('a pull request, an epic or a closed ticket is refused, naming the relay command that applies', async () => {
  await expect(resolve('#20', at('build'))).rejects.toThrow('#20 is a pull request, and relay works on a ticket: /relay:build #12 or /relay:build acme/web#3');
  await expect(resolve('#50', at('design'))).rejects.toThrow('#50 is an epic, and relay takes one ticket at a time: /relay:design #12, /relay:design #13');
  await expect(resolve('#7', at('build'))).rejects.toThrow('#7 is closed: nothing to build');
});

test('the brief a run hands its agents is the ticket\'s description as resolved', async () => {
  const brief = path.join(folder(), 'brief.md');
  const write = process.stdout.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    expect(await main(['resolve', '--for', 'build', '#12', '--brief', brief], api, hub())).toBe(0);
  } finally {
    process.stdout.write = write;
  }
  expect(fs.readFileSync(brief, 'utf-8')).toBe(REMOTE['acme/api#12']!.body);
});

test('a Repositories line names its repository by its leading owner/repo, whatever comment follows', () => {
  const body = SIGNED('\n### Repositories\n- acme/api, the endpoint\n- `acme/web`: the view\n* acme/docs (the guide)\n- acme/api\n- not a repository\n');
  expect(repositories('acme/api', body)).toEqual(['acme/api', 'acme/web', 'acme/docs']);
});

test('an argument in no accepted form is refused with every one of them', () => {
  expect(parse('#12', hub())).toEqual({ number: 12 });
  expect(parse('web#12', hub())).toEqual({ folder: 'web', number: 12 });
  for (const arg of ['foo', 'api#', '12a']) expect(() => parse(arg, hub()), arg).toThrow(/<folder>#12[\s\S]*owner\/repo#12[\s\S]*hub\.test/);
});

test('in a workspace, folder#N names that checkout\'s ticket, and a bare number held by two is refused naming both', async () => {
  expect(await resolve('web#12', { ...at('build'), cwd: workspace })).toMatchObject({ id: 'acme/web#12', ref: 'web#12' });
  await expect(resolve('#12', { ...at('build'), cwd: workspace })).rejects.toThrow(/api#12 \(issue\), web#12 \(issue\)/);
});

test('the session\'s folder must hold every repository the ticket touches', () => {
  const { forge } = hub();
  expect(() => check(api, ['acme/api'], forge)).not.toThrow();
  expect(() => check(api, ['acme/web'], forge)).toThrow(/runs in acme\/api, and the ticket touches acme\/web: start the session in its checkout/);
  expect(() => check(workspace, ['acme/api', 'acme/web'], forge)).not.toThrow();
  expect(() => check(workspace, ['acme/api', 'acme/docs'], forge)).toThrow(/not in .*: acme\/docs/);
});

test('a branch that names one ticket proposes it, and one naming none or several asks', () => {
  expect(fromBranch('relay/12', hub().trackers)).toBe('#12');
  expect(() => fromBranch('release/v2', hub().trackers)).toThrow(/names no ticket; say which/);
  expect(() => fromBranch('12/13-both', hub().trackers)).toThrow(/#12, #13; say which/);
});

test('the live checks a person is asked to approve print every command verbatim, with the digest a run is held to', async () => {
  const brief = path.join(folder(), 'brief.md');
  fs.writeFileSync(brief, '## Design\n\n**Signed off:** dev, today\n\n### Live checks\n- the total\n  - role: staging\n  - access: read\n  - run: curl -s "$STAGING/total" | tee out\n  - run: grep ok out\n  - expect: exit 0, stdout /ok/\n');
  const printed: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((chunk: string) => (printed.push(chunk), true)) as typeof process.stdout.write;
  try {
    expect(await main(['live', '--brief', brief], api, hub())).toBe(0);
  } finally {
    process.stdout.write = write;
  }
  const text = printed.join('');
  expect(text).toContain('  run: curl -s "$STAGING/total" | tee out\n  run: grep ok out\n');
  expect(text).toContain(`digest: ${liveDigest(design(fs.readFileSync(brief, 'utf-8')).live)}`);
});
