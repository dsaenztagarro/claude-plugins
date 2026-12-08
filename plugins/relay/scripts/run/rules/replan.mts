// What a re-plan may do to the tickets of a drive. It may create tickets,
// order them, and amend or close a ticket the drive designed itself; it never
// edits, supersedes or closes a ticket whose design carries a person's
// sign-off, never touches a merged or superseded ticket, and never writes a
// sign-off of its own. A repository is cloned and its environment set up from a
// ticket's `Repositories` section, so a plan names no repository the tickets of
// the roadmap do not already touch, and an amendment keeps its ticket's.
import { repositories } from '../../resolver.mts';
import { ticketOf } from './verifiable.mts';

export interface Create { title: string; body: string; blockedBy: string[]; blocks: string[] }
export interface Supersede { ticket: string; replacement: string }
export interface Amend { ticket: string; body: string }
export interface Replan { create: Create[]; supersede: Supersede[]; amend: Amend[] }

/** What a re-plan knows of a ticket: its state, the repositories it touches and the repository it lives in. */
export interface PlanTicket { signedOff: boolean; merged: boolean; superseded: boolean; repos: string[]; home: string | null }

export type Write =
  | { id: string; kind: 'create'; title: string; body: string; parent: string; blockedBy: string[]; blocks: string[] }
  | { id: string; kind: 'supersede'; ticket: string; replacement: string }
  | { id: string; kind: 'amend'; ticket: string; body: string };

const REPLACEMENT = /^create:(\d+)$/;

/** A re-plan as an answer gave it, with what it left out as nothing. */
export function normalise(raw: unknown): Replan {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Replan>;
  return { create: r.create ?? [], supersede: r.supersede ?? [], amend: r.amend ?? [] };
}

export const isEmpty = (p: Replan) => !p.create.length && !p.supersede.length && !p.amend.length;

/** Every existing ticket the plan edits, closes or orders. */
export const touched = (p: Replan): string[] => [...new Set([...p.supersede.map((s) => s.ticket), ...p.amend.map((a) => a.ticket), ...p.create.flatMap((c) => [...c.blockedBy, ...c.blocks])])];

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** A title is printed into a command the session runs: one line, with nothing a shell expands. */
const UNSAFE_TITLE = /[\u0000-\u001f\u007f`$]/;

const FORGED = /\*\*Signed off:\*\*/;

/** Where the plan breaks a rule, in words. */
export function replanProblems(p: Replan, tickets: ReadonlyMap<string, PlanTicket>): string[] {
  const problems: string[] = [];
  const touching = new Set([...tickets.values()].flatMap((t) => t.repos));
  const known = (id: string) => {
    const t = tickets.get(id);
    if (!t) problems.push(`${id} is no ticket of this drive`);
    return t;
  };
  const edited = (id: string) => {
    const t = known(id);
    if (!t) return;
    if (t.signedOff) problems.push(`${id} carries a design a person signed off, which a re-plan never edits, supersedes or closes`);
    else if (t.merged) problems.push(`${id} is merged, which a re-plan never reverts`);
    else if (t.superseded) problems.push(`${id} is superseded already`);
  };
  for (const s of p.supersede) {
    edited(s.ticket);
    const made = REPLACEMENT.exec(s.replacement);
    if (made ? Number(made[1]) >= p.create.length : !tickets.has(s.replacement)) problems.push(`the replacement ${s.replacement} of ${s.ticket} is neither a ticket of this drive nor a create:<n> of this plan`);
    else if (s.replacement === s.ticket) problems.push(`the replacement of ${s.ticket} is itself`);
  }
  for (const a of p.amend) {
    edited(a.ticket);
    if (FORGED.test(a.body)) problems.push(`the body for ${a.ticket} holds a sign-off line, which only a person writes`);
    const t = tickets.get(a.ticket);
    if (t && !sameSet(repositories(t.home, a.body), t.repos)) problems.push(`${a.ticket} would touch other repositories than ${t.repos.join(', ')}, which a re-plan never changes`);
  }
  for (const c of p.create) {
    if (UNSAFE_TITLE.test(c.title)) problems.push(`the title ${JSON.stringify(c.title)} holds a control character, a backtick or a $, which a title never does`);
    if (FORGED.test(c.body)) problems.push(`the ticket "${c.title}" holds a sign-off line, which only a person writes`);
    for (const repo of repositories(null, c.body)) if (!touching.has(repo)) problems.push(`the ticket "${c.title}" names ${repo}, which no ticket of this roadmap touches`);
    for (const id of c.blocks) {
      const t = known(id);
      if (t?.merged) problems.push(`${id} is merged, which a re-plan never reverts`);
      else if (t?.superseded) problems.push(`${id} is superseded already`);
    }
    for (const id of c.blockedBy) known(id);
  }
  return problems;
}

/** The tickets a plan creates, once the tracker holds them, to come before `ticket`. */
export const enablersOf = (writes: { kind: string; blocks?: string[]; created?: string | null }[], ticket: string): string[] =>
  writes.flatMap((w) => (w.kind === 'create' && w.blocks?.includes(ticket) && w.created ? [w.created] : []));

/** Where a plan decided for failing audit findings touches none of what they are about, in words. */
export function auditPlanProblems(p: Replan, keys: string[]): string[] {
  const problems: string[] = [];
  for (const key of keys) {
    const ticket = ticketOf(key);
    if (ticket === null) {
      if (!p.create.length && !p.amend.length) problems.push('a done-when line mapped to no live line is answered by a ticket that creates one, or an amended ticket: this plan does neither');
    } else if (!p.amend.some((a) => a.ticket === ticket) && !p.supersede.some((s) => s.ticket === ticket) && !p.create.some((c) => c.blocks.includes(ticket))) {
      problems.push(`the plan neither amends nor supersedes ${ticket} nor creates a ticket that blocks it, so its failing live line is no better off`);
    }
  }
  return problems;
}

/** The writes a plan asks the session to make, in the order to make them: creations, then closings, then amendments. */
export function writesOf(replan: string, p: Replan, parent: string): Write[] {
  const id = (n: number) => `${replan}.${n}`;
  const creates = p.create.map((c, i): Write => ({ id: id(i + 1), kind: 'create', title: c.title, body: c.body, parent, blockedBy: c.blockedBy, blocks: c.blocks }));
  const closes = p.supersede.map((s, i): Write => ({ id: id(creates.length + i + 1), kind: 'supersede', ticket: s.ticket, replacement: REPLACEMENT.test(s.replacement) ? id(Number(REPLACEMENT.exec(s.replacement)![1]) + 1) : s.replacement }));
  const amends = p.amend.map((a, i): Write => ({ id: id(creates.length + closes.length + i + 1), kind: 'amend', ticket: a.ticket, body: a.body }));
  return [...creates, ...closes, ...amends];
}
