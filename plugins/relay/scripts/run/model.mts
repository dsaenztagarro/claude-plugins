// The vocabulary of a run: its nodes and their order, the legs a workflow runs
// them in, and which agent answers for which node; the grammar of the labels
// its agents' answers carry is labels.mts's. The record and the workflow both
// read it here, so neither keeps a copy. The workflow is bundled from it and
// runs where no Node module loads, so it imports nothing.

export const PLUGIN = 'relay';
export const RUNS = '.relay/runs';
export const DRIVES = '.relay/drives';
export const WORKFLOW = 'build-nodes';

/**
 * A word as a command line must spell it to pass it unchanged: a ticket's key such as `#12` or `owner/repo#12` starts a
 * comment or a glob in a shell, so every command printed for a person or an agent names a key through this.
 */
export const shellWord = (word: string): string => (/^[\w.,:/@%+=-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

export const KINDS = ['story', 'bug'] as const;
export type Kind = typeof KINDS[number];

export const DEFAULT_FIX_ROUNDS = 2;
export const DEFAULT_MAX_FAILURES = 2;
export const ROUNDS_CAP = 9;
export const MAX_NOTES = 3;

/** The nodes whose agents judge the change, in the order their findings are listed. `live` is due only when the design has live checks. */
export const CHECK_NODES = ['review', 'judge', 'prove', 'live'] as const;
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
/** Who answered at a checkpoint: a person through the command line, or a drive's decider through ingest alone. */
export type By = 'developer' | 'relay:decider';
/** Who approved a run's live lines: the developer through the command line, or the drive that posted them. */
export type Approver = 'developer' | `relay:drive ${string}`;
/** The checkpoint a person is stopped at once a leg is in the record. */
export const CHECKPOINT_AFTER: Partial<Record<Leg, Checkpoint>> = { plan: 'plan', build: 'findings' };

export const NODE_AGENTS: Record<CheckNode, readonly string[]> = {
  review: ['reviewer', 'rules', 'security'],
  judge: ['judge'],
  prove: ['prover'],
  live: ['live-checker'],
};
/** The agent that answers a node's findings again after a fix round. */
export const NODE_RECHECKER: Record<CheckNode, string> = { review: 'reviewer', judge: 'judge', prove: 'prover', live: 'live-checker' };
/** The agents dispatched once per repository; every other one reads the change whole. */
export const PER_REPOSITORY: readonly string[] = ['reviewer'];
export const ALL_REPOSITORIES = 'all';
export const SEVERITIES = ['high', 'medium', 'low'] as const;

export const isCheckNode = (node: string): node is CheckNode => (CHECK_NODES as readonly string[]).includes(node);
