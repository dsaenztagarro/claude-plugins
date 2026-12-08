// Which ticket of a drive may start: the queue is the tracker's sub-issue
// order, epics then tickets, and a ticket is ready when it is open, not yet
// merged in this drive, and every ticket that blocks it is closed or merged
// in this drive.
//
// A blocker that sits in a later epic than the ticket it blocks can never
// clear before that ticket's epic is done, so it is an order conflict, not a
// wait: the drive stops on it. A blocker outside the roadmap is waited on
// until the tracker shows it closed.

export interface QueueTicket {
  id: string;
  /** The epic's place in the queue, from 0. */
  epic: number;
  state: 'open' | 'closed';
  blockers: { id: string; state: 'open' | 'closed' }[];
}

export interface Readiness {
  ready: boolean;
  /** The blockers still open and not merged in this drive. */
  waitingOn: string[];
  /** Set when a blocker sits in a later epic. */
  conflict: string | null;
}

export function readiness(tickets: QueueTicket[], merged: ReadonlySet<string>): Record<string, Readiness> {
  const epicOf = new Map(tickets.map((t) => [t.id, t.epic]));
  return Object.fromEntries(tickets.map((ticket) => {
    const open = ticket.blockers.filter((b) => b.state !== 'closed' && !merged.has(b.id));
    const later = open.find((b) => (epicOf.get(b.id) ?? -1) > ticket.epic);
    const conflict = later ? `${ticket.id} is blocked by ${later.id}, which sits in a later epic` : null;
    const waitingOn = open.map((b) => b.id);
    return [ticket.id, { ready: ticket.state === 'open' && !merged.has(ticket.id) && waitingOn.length === 0, waitingOn, conflict }];
  }));
}
