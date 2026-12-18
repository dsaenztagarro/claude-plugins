// The grammar of the label each agent's answer carries, and of a finding's
// place in the check that reported it. The flow builds labels and the record
// reads them back, so both import the grammar from here. Bundled into the
// workflow, so it imports nothing but the run's vocabulary.
//
//   plan:<attempt>                                 the plan, asked again after a note
//   test                                           the test-author, across every worktree
//   implement                                      the implementer, across every worktree
//   gate:<round>                                   one gate round of the flow
//   fix:<node>:<round>                             one fix round of a node, or of the gate's loop
//   check:<node>:<agent>:<repo>:<pass>             one checking agent on the change
//   recheck:<node>:<agent>:<repo>:<round>          a node's findings answered again after a fix round
//   verdict:<pass>                                 the verifier on the new blocking findings

import { PLUGIN } from './model.mts';

export const LABEL_PARTS = {
  plan: ['attempt'],
  test: [],
  implement: [],
  gate: ['round'],
  fix: ['node', 'round'],
  check: ['node', 'agent', 'repo', 'pass'],
  recheck: ['node', 'agent', 'repo', 'round'],
  verdict: ['pass'],
} as const;
export type LabelKind = keyof typeof LABEL_PARTS;
/** The agent that answers a label of a kind whose label does not name one. */
export const KIND_AGENT: Partial<Record<LabelKind, string>> = { plan: 'planner', test: 'test-author', implement: 'implementer', gate: 'gate', fix: 'fixer', verdict: 'verifier' };

export interface Label { kind: LabelKind; parts: Record<string, string> }

export function labelOf(kind: LabelKind, parts: Record<string, string | number> = {}): string {
  return [kind, ...LABEL_PARTS[kind].map((part) => String(parts[part]))].join(':');
}

/** The label's kind and parts, or null when it follows no grammar here. */
export function parseLabel(label: string): Label | null {
  const [kind, ...values] = label.split(':');
  if (!kind || !Object.hasOwn(LABEL_PARTS, kind)) return null;
  const names = LABEL_PARTS[kind as LabelKind];
  if (values.length !== names.length || values.some((value) => !value)) return null;
  return { kind: kind as LabelKind, parts: Object.fromEntries(names.map((name, i) => [name, values[i]!])) };
}

/** The agent type whose answer a label takes: the one it names, else its kind's. */
export function agentTypeOf(label: Label): string {
  return `${PLUGIN}:${label.parts.agent ?? KIND_AGENT[label.kind]}`;
}

/**
 * Whether the record takes a step's result from a file the plugin's scripts wrote, never from its agent's answer: the
 * gate's round, and a live line's recorded run. The flow ends a start once an agent answered such a step, so a start
 * never acts on an answer the record reads otherwise.
 */
export const readFromFile = (label: Label): boolean => label.kind === 'gate' || ((label.kind === 'check' || label.kind === 'recheck') && label.parts.node === 'live');

/** A finding's place in the check that reported it: how a verdict names it before the flow has given it an id. */
export const placeOf = (parts: { node: string; agent: string; repo: string; index: number }) =>
  [parts.node, parts.agent, parts.repo, parts.index].join(':');

/** A path and a line: a name with an extension, or a path with a folder, never a time, a port or a URL. */
export const LOCATION = /(?<![\w/:.-])\/?(?:(?:[\w.-]+\/)+[\w.-]+|[\w-]+(?:\.[\w-]+)*\.[A-Za-z]\w*):\d+/;
