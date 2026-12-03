// The grammar of the label each agent's answer carries, and of a finding's
// place in the check that reported it. The workflow builds labels and ingest
// reads them back, so both import the grammar from here. Bundled into the
// workflow, so it imports nothing but the run's vocabulary.
//
//   plan | replan                            the plan, or the plan asked for again
//   implement:<step>:<agent>:<repo>          one step of the plan
//   gate:<round>                             one gate round
//   fix:<node>:<round>                       one fix round of a node, or of the gate's loop
//   check:<node>:<agent>:<repo>              one checking agent on the change
//   recheck:<node>:<agent>:<repo>:<round>    a node's findings answered again after a fix round
//   verdict:<pass>                           the verifier on the new blocking findings

import { PLUGIN } from './model.mts';

export const LABEL_PARTS = {
  plan: [],
  replan: [],
  implement: ['step', 'agent', 'repo'],
  gate: ['round'],
  fix: ['node', 'round'],
  check: ['node', 'agent', 'repo'],
  recheck: ['node', 'agent', 'repo', 'round'],
  verdict: ['pass'],
} as const;
export type LabelKind = keyof typeof LABEL_PARTS;
/** The agent that answers a label of a kind whose label does not name one. */
export const KIND_AGENT: Partial<Record<LabelKind, string>> = { plan: 'planner', replan: 'planner', gate: 'gate', fix: 'fixer', verdict: 'verifier' };

export interface Label { kind: LabelKind; parts: Record<string, string> }

export function labelOf(kind: LabelKind, parts: Record<string, string | number> = {}): string {
  return [kind, ...LABEL_PARTS[kind].map((part) => String(parts[part]))].join(':');
}

/** The label's kind and parts, or null when it follows no grammar here. */
export function parseLabel(label: string): Label | null {
  const [kind, ...values] = label.split(':');
  if (!kind || !(kind in LABEL_PARTS)) return null;
  const names = LABEL_PARTS[kind as LabelKind];
  if (values.length !== names.length || values.some((value) => !value)) return null;
  return { kind: kind as LabelKind, parts: Object.fromEntries(names.map((name, i) => [name, values[i]!])) };
}

/** The agent type whose answer a label takes: the one it names, else its kind's. */
export function agentTypeOf(label: Label): string {
  return `${PLUGIN}:${label.parts.agent ?? KIND_AGENT[label.kind]}`;
}

/** A finding's place in the check that reported it: how a verdict names it before ingest has given it an id. */
export const placeOf = (parts: { node: string; agent: string; repo: string; index: number }) =>
  [parts.node, parts.agent, parts.repo, parts.index].join(':');
