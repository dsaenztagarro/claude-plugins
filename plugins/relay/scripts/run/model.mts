// The vocabulary of a run: its nodes and their order, the legs a workflow runs
// them in, which agent answers for which node, and the grammar of the label
// each agent's answer carries. The record and the workflow both read it here,
// so neither keeps a copy. The workflow is bundled from it and runs where no
// Node module loads, so it imports nothing.

export const PLUGIN = 'relay';
export const RUNS = '.relay/runs';
export const WORKFLOW = 'build-nodes';

/**
 * A word as a command line must spell it to pass it unchanged: a ticket's key such as `#12` or `owner/repo#12` starts a
 * comment or a glob in a shell, so every command printed for a person or an agent names a key through this.
 */
export const shellWord = (word: string): string => (/^[\w.,:/@%+=-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

export const KINDS = ['story', 'bug'] as const;
export type Kind = typeof KINDS[number];

export const DEFAULT_FIX_ROUNDS = 2;
export const ROUNDS_CAP = 9;
export const MAX_NOTES = 3;

/** The nodes whose agents judge the change, in the order their findings are listed. */
export const CHECK_NODES = ['review', 'judge', 'prove'] as const;
export type CheckNode = typeof CHECK_NODES[number];

export const ORDER = ['clone', 'plan', 'implement', 'verify', ...CHECK_NODES, 'publish'] as const;
export type Node = typeof ORDER[number];
/** The nodes the session runs itself; a workflow runs every other one. */
export const SESSION_NODES: readonly Node[] = ['clone', 'publish'];

export const LEGS = ['plan', 'build', 'fix'] as const;
export type Leg = typeof LEGS[number];
/** What each leg may run. `fix` is no node: it is the fix rounds of the nodes before it. */
export const LEG_NODES: Record<Leg, readonly string[]> = {
  plan: ['plan'],
  build: ['implement', 'verify', ...CHECK_NODES],
  fix: ['fix'],
};
export type Checkpoint = 'plan' | 'findings';
/** The checkpoint a person is stopped at once a leg is in the record. */
export const CHECKPOINT_AFTER: Partial<Record<Leg, Checkpoint>> = { plan: 'plan', build: 'findings' };

export const NODE_AGENTS: Record<CheckNode, readonly string[]> = {
  review: ['reviewer', 'rules', 'security'],
  judge: ['judge'],
  prove: ['prover'],
};
/** The agent that answers a node's findings again after a fix round. */
export const NODE_RECHECKER: Record<CheckNode, string> = { review: 'reviewer', judge: 'judge', prove: 'prover' };
/** The agents dispatched once per repository; every other one reads the change whole. */
export const PER_REPOSITORY: readonly string[] = ['reviewer'];
export const ALL_REPOSITORIES = 'all';
export const SEVERITIES = ['high', 'medium', 'low'] as const;
/** The severities a fixer takes; a low finding is a note. */
export const BLOCKING = ['high', 'medium'] as const;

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
const KIND_AGENT: Partial<Record<LabelKind, string>> = { plan: 'planner', replan: 'planner', gate: 'gate', fix: 'fixer', verdict: 'verifier' };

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

/** The agents due in a checking node, each with the repository it is dispatched for. */
export function dueIn(node: CheckNode, repos: string[]): { agent: string; repo: string }[] {
  return NODE_AGENTS[node].flatMap((agent) =>
    (PER_REPOSITORY.includes(agent) ? repos : [ALL_REPOSITORIES]).map((repo) => ({ agent, repo })));
}

export const isCheckNode = (node: string): node is CheckNode => (CHECK_NODES as readonly string[]).includes(node);
