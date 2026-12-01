// Which checking agents a change makes due, from the kinds of file it touches:
// an agent with nothing to check does no work. The gate round records the
// files the change touches and which of them are tests, and the triage is read
// from the latest round. An agent no triage answers for is due, so a missing
// triage errs towards running the check. The workflow is bundled from it, so
// it imports nothing but the run's vocabulary.

import { ALL_REPOSITORIES, NODE_AGENTS, PER_REPOSITORY, type CheckNode } from '../model.mts';

export interface Due { due: boolean; why: string }
export type Triage = Record<string, Due>;
export type Kind = 'test' | 'docs' | 'ui' | 'style' | 'config' | 'source';

/** Whether `agent` is due by `triage`: unless the triage says it is not. */
export const isDue = (triage: Triage | null | undefined, agent: string): boolean => triage?.[agent]?.due !== false;

const DOCS = /(^|\/)docs?\/|\.(md|mdx|txt|adoc|rst)$/i;
const STYLE = /\.(css|scss|sass|less)$/;
const UI = /\.(tsx|jsx|vue|svelte|html?|hbs|ejs|ftl|mustache|njk)$|(^|\/)(i18n|locales?)\//;
const CONFIG = /\.(ya?ml|json|properties|toml|xml|gradle|kts|conf|ini|env)$|(^|\/)(Dockerfile|Jenkinsfile|Makefile)$/;

/** A test by its name or folder, for a repository whose contract declares no test files: a guess that decides only which
 *  checks run, and errs towards running them. */
const LOOKS_LIKE_TEST = /(^|\/)(test|tests|__tests__|spec|specs|e2e|src\/test)\/|\.(test|spec)\.[cm]?[jt]sx?$|(Test|Tests|IT)\.(kt|java)$|(^|\/)test_[^/]*\.py$|_test\.py$|\.feature$/;
export const byConvention = (file: string): boolean => LOOKS_LIKE_TEST.test(file);

/** What a changed file is, for deciding which checks it calls for: tests and docs first, since they hold code and markup
 *  that ships nowhere. `isTest` is the repository's rule for its tests. */
export function kindOf(file: string, isTest: (file: string) => boolean = byConvention): Kind {
  if (isTest(file)) return 'test';
  if (DOCS.test(file)) return 'docs';
  if (STYLE.test(file)) return 'style';
  if (UI.test(file)) return 'ui';
  if (CONFIG.test(file)) return 'config';
  return 'source';
}

/** Each checking agent, due or not for a change of these kinds, with why. The reviewer, the Judge and the prover check
 *  every change; the rules agent answers for itself whether a repository rule applies. */
export function dueFor(kinds: Set<Kind>): Triage {
  const has = (...k: Kind[]) => k.some((x) => kinds.has(x));
  const decided: Triage = {
    reviewer: { due: true, why: 'every change' },
    rules: { due: true, why: 'it answers for itself whether a repository rule applies' },
    security: has('source', 'ui', 'config') ? { due: true, why: 'it changes code or configuration that ships' } : { due: false, why: 'it changes only tests, docs or styles' },
    judge: { due: true, why: 'every change' },
    prover: { due: true, why: 'every change' },
  };
  return Object.fromEntries(Object.values(NODE_AGENTS).flat().map((agent) => [agent, decided[agent] ?? { due: true, why: 'every change' }]));
}

/** The triage of a gate round: the files it found changed in each repository, and those its contract names as tests. */
export function triageOf(round: { changed?: Record<string, string[]>; tests?: Record<string, string[]> } | null | undefined): Triage | undefined {
  if (!round?.changed) return undefined;
  const kinds = Object.entries(round.changed).flatMap(([repo, files]) => {
    const tests = new Set(round.tests?.[repo] ?? []);
    return files.map((file) => kindOf(file, (f) => tests.has(f)));
  });
  return dueFor(new Set(kinds));
}

/** The agents due in a checking node by `triage`, each with the repository it is dispatched for. */
export function dueIn(node: CheckNode, repos: string[], triage?: Triage): { agent: string; repo: string }[] {
  return NODE_AGENTS[node].filter((agent) => isDue(triage, agent)).flatMap((agent) =>
    (PER_REPOSITORY.includes(agent) ? repos : [ALL_REPOSITORIES]).map((repo) => ({ agent, repo })));
}

/** The agents a triage says are not due: what a gate round tells the workflow, which reads no file. */
export const notDue = (triage: Triage | undefined): string[] => Object.entries(triage ?? {}).filter(([, d]) => !d.due).map(([agent]) => agent);

/** The triage a workflow takes from the agents a gate round said are not due. The record reads the round's own file, so
 *  a gate agent that misreports costs a launch, never a check. */
export const triageFrom = (notDueAgents: readonly string[]): Triage =>
  Object.fromEntries(notDueAgents.map((agent) => [agent, { due: false, why: 'the gate round found nothing for it to check' }]));
