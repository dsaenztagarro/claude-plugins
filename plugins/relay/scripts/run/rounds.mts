// When a fix round may run, for the gate and for a checking node. The record
// asks it over its events, to say whether a fix leg is due; the workflow asks
// it over its agents' answers, to say whether a leg runs another round. Both
// read the same facts, rounds spent, what the last round moved and fixed, so
// the run stops where the record says it stops. The workflow is bundled from
// it, so it imports nothing.

/** The gate as a fix round sees it. */
export interface GateState {
  /** A step is red on the change and green on its base: one a fixer can mend. */
  fixable: boolean;
  /** Fix rounds the gate has had. */
  rounds: number;
  /** The gate's last fix round moved nothing. */
  stalled: boolean;
}

/** A checking node as a fix round sees it. */
export interface NodeState {
  /** Upheld findings still open. */
  open: number;
  /** Fix rounds the node has had. */
  rounds: number;
  /** Its last fix round fixed some of its findings, or has not shown it fixed none. */
  progressed: boolean;
}

export const mayFixGate = (gate: GateState, cap: number): boolean => gate.fixable && !gate.stalled && gate.rounds < cap;

export const mayFixNode = (node: NodeState, cap: number): boolean => node.open > 0 && node.progressed && node.rounds < cap;

/** Whether a gate fix round stalls the gate: only a round whose gate ran and moved nothing does. */
export const stalls = (moved: boolean | null): boolean => moved === false;

/**
 * Whether a node's fix round showed progress. `fixed` is how many of its findings the recheck answered fixed, null
 * while no recheck answered: a round cut short has not shown it fixed none. A fix counts only when the content moved.
 */
export const progressed = (moved: boolean | null, fixed: number | null): boolean => fixed === null || (moved === true && fixed > 0);
