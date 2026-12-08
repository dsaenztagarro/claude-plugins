// How a ticket's run ended, and when the drive stops.
//
// A run's outcome, read through the run's own view:
//   building     the run is open
//   failed       abandoned; or a draft red on its change; or closed with a
//                blocking finding open; or closed and never published
//   unverified   a draft that no change of its own caused: live lines red by
//                their environment or not run, or a gate red on the base too
//   published    closed, published and not a draft
// A ticket a rule refused is `blocked`, which the drive records itself.
//
// `failed` and `unverified` count toward the failure limit, `blocked` does
// not, and a merge resets the count. The drive stops when nothing is ready,
// at the failure limit, at the ticket cap, on an order conflict, and never
// goes on to the next epic while the current one has a ticket that is not
// merged, or a live line red on its head.

export type Outcome = 'building' | 'published' | 'failed' | 'unverified';
export type TicketState = 'superseded' | 'planned' | 'designing' | 'deferred-on-decision' | 'building' | 'published' | 'merged' | 'unverified' | 'failed' | 'blocked' | 'done';

export interface RunFacts {
  abandoned: boolean;
  closed: boolean;
  published: boolean;
  draft: boolean;
  /** The gate or a live line is red by the change's own doing. */
  redOnChange: boolean;
  /** Blocking findings still open, a decided question included. */
  blocking: number;
}

export function outcomeOf(f: RunFacts): Outcome {
  if (f.abandoned) return 'failed';
  if (!f.closed) return 'building';
  if (f.blocking > 0 || !f.published) return 'failed';
  if (f.draft) return f.redOnChange ? 'failed' : 'unverified';
  return 'published';
}

export interface Terms { maxTickets: number | null; maxFailures: number }

/** The tickets settled since the drive was last resumed, in order: how many failed or went unverified in a row at the end. */
export function consecutiveFailures(settled: ('merged' | 'failed' | 'unverified')[]): number {
  const lastMerge = settled.lastIndexOf('merged');
  return settled.length - 1 - lastMerge;
}

export interface BeforeStart {
  settled: ('merged' | 'failed' | 'unverified')[];
  /** Tickets started since the drive was last resumed. */
  started: number;
  terms: Terms;
  conflicts: string[];
}

/** Why no ticket may start now, or null. */
export function beforeStart(f: BeforeStart): string | null {
  if (f.conflicts.length) return `an order conflict: ${f.conflicts.join('; ')}`;
  const failures = consecutiveFailures(f.settled);
  if (failures >= f.terms.maxFailures) return `${failures} tickets in a row ended unverified or failed, the limit is ${f.terms.maxFailures}`;
  if (f.terms.maxTickets !== null && f.started >= f.terms.maxTickets) return `${f.started} tickets were started, the cap is ${f.terms.maxTickets}`;
  return null;
}

export interface EpicHold {
  id: string;
  tickets: { id: string; state: TicketState }[];
  /** `<ticket> <line>` of each live line red on the epic's head. */
  redLive: string[];
}

/** Why the drive may not leave an epic for the next one, or null when every ticket is merged and no live line is red. */
export function leaveEpic(e: EpicHold): string | null {
  const named = (state: TicketState) => e.tickets.filter((t) => t.state === state).map((t) => t.id).join(' ');
  if (named('failed')) return `${e.id} has a failed ticket: ${named('failed')}`;
  if (named('unverified')) return `${e.id} has an unverified ticket: ${named('unverified')}`;
  if (e.redLive.length) return `${e.id} has a live line red on its head: ${e.redLive.join(', ')}`;
  if (named('blocked')) return `${e.id} has a blocked ticket: ${named('blocked')}`;
  const left = e.tickets.filter((t) => !['merged', 'done', 'superseded'].includes(t.state)).map((t) => t.id).join(' ');
  return left ? `nothing in ${e.id} is ready: ${left}` : null;
}
