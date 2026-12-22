// The vocabulary of a run: its checking nodes, and which agent answers for
// which node; the grammar of the labels its agents' answers carry is
// labels.mts's, and the order its steps run in is the flow's alone. The
// record and the workflow both read it here, so neither keeps a copy. The
// workflow is bundled from it and runs where no Node module loads, so it
// imports nothing.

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

export type Checkpoint = 'plan' | 'findings';
/** Who answered at a checkpoint: a person through the command line, or a drive's decider through the drive's ingest alone. */
export type By = 'developer' | 'relay:decider';
/** Who approved a run's live lines: the developer through the command line, or the drive that posted them. */
export type Approver = 'developer' | `relay:drive ${string}`;

export const NODE_AGENTS: Record<CheckNode, readonly string[]> = {
  review: ['reviewer', 'rules', 'security'],
  judge: ['judge'],
  prove: ['prover'],
  live: ['live-checker'],
};
/** The agent that answers a node's findings again after a fix round: the verifier reads the code, and a proof or a live line is taken again by its own agent. */
export const NODE_RECHECKER: Record<CheckNode, string> = { review: 'verifier', judge: 'verifier', prove: 'prover', live: 'live-checker' };
/** The agents dispatched once per repository; every other one reads the change whole. */
export const PER_REPOSITORY: readonly string[] = ['reviewer'];
export const ALL_REPOSITORIES = 'all';
export const SEVERITIES = ['high', 'medium', 'low'] as const;

export const isCheckNode = (node: string): node is CheckNode => (CHECK_NODES as readonly string[]).includes(node);
