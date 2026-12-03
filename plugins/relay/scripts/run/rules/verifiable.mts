// When an epic may build: only when every live line of the tickets still to
// build is autonomous, and every line of the epic's done-when is mapped to a
// ticket's live line.
//
// A line is autonomous only when its structure is complete (a role, a command
// and an oracle), the probe the drive recorded for it is green, and the
// auditor judged it autonomous. The probe is the drive's own fact: the
// auditor's answer carries none and is never read for one.
//
// A failing line is re-adapted as a decision point, and stays failing until its
// digest changes (an amendment or a redesign) or its ticket is superseded. An
// enabling ticket that blocks the line's ticket holds the failure off only
// while it is unbuilt: once it is built the line is probed and audited again.
// A step that names no command or oracle is never held off, since no ticket can
// supply what the signed-off design lacks. A point decided without a re-plan
// that does one of these, or refused, leaves the line failing and stops the
// drive at the epic, since no decision made it autonomous.
import crypto from 'node:crypto';
import type { LiveLine } from './live.mts';
import { enablersOf } from './replan.mts';

export interface Probe { ok: boolean; problems: string[] }
export interface Remaining { ticket: string; line: string; digest: string; title: string; probe: Probe | null; /** The line itself, for the drive to probe. */ live?: LiveLine }
export interface Judged { ticket: string; line: string; digest: string; autonomous: boolean; why: string }
export interface Coverage { done: string; covered: { ticket: string; line: string }[] }

export interface AuditFacts {
  epic: string;
  /** The live lines of the tickets still to build, each with the probe the drive recorded for it, if any. */
  remaining: Remaining[];
  /** Live steps of those tickets that state no command or no oracle: someone would have to look. */
  incomplete: { ticket: string; what: string }[];
  /** Every live line of every ticket of the epic that is not superseded. */
  lines: { ticket: string; line: string }[];
  doneWhen: string[];
  /** The ticket a done-when line is attached to as a point, or null. */
  anchor: string | null;
  /** The auditor's latest answer, or null when none stands: none yet, or a re-plan since. */
  audit: { judged: Judged[]; coverage: Coverage[] } | null;
  /** The raw points a decision point already covers, and those whose point was decided with a re-plan the tracker holds. */
  covered: ReadonlySet<string>;
  adapted: ReadonlySet<string>;
}

export interface Failing { key: string; ticket: string; what: string }

export type AuditStep =
  | { do: 'proceed' }
  | { do: 'probe'; lines: Remaining[] }
  | { do: 'audit' }
  | { do: 'readapt'; failing: Failing[] }
  | { do: 'stop'; why: string };

const short = (text: string) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 8);

export const lineKey = (ticket: string, line: string, digest: string) => `${ticket}:live:${line}@${digest.slice(0, 8)}`;
export const openKey = (ticket: string, what: string) => `${ticket}:live:open@${short(what)}`;
export const doneKey = (epic: string, done: string) => `${epic}:done:${short(done)}`;

/** What a raw point's id ends in when it is an audit finding. */
export const AUDIT_RAW = /:(?:live:[\w-]+@\w+|done:\w+)$/;

/** The ticket an audit finding is about, or null for a done-when line. */
export const ticketOf = (key: string): string | null => /^(.+?):live:/.exec(key)?.[1] ?? null;

/** Whether an enabling ticket can make a finding pass: a line's probe or judgement, never a step that states no command or oracle. */
export const adaptable = (key: string): boolean => ticketOf(key) !== null && !/:live:open@\w+$/.test(key);

const stands = (f: AuditFacts): boolean =>
  f.audit !== null && f.remaining.every((l) => f.audit!.judged.some((j) => j.ticket === l.ticket && j.line === l.line && j.digest === l.digest));

/** Where the epic's lines fail, in the order the audit finds them. */
function failures(f: AuditFacts): Failing[] {
  const found: Failing[] = f.incomplete.map((i) => ({ key: openKey(i.ticket, i.what), ticket: i.ticket, what: i.what }));
  for (const l of f.remaining) {
    if (l.probe && !l.probe.ok) found.push({ key: lineKey(l.ticket, l.line, l.digest), ticket: l.ticket, what: `${l.line} of ${l.ticket} (${l.title}) fails its probe: ${l.probe.problems.join('; ')}` });
  }
  const a = stands(f) ? f.audit! : null;
  if (!a) return found;
  for (const l of f.remaining) {
    const judged = a.judged.find((j) => j.ticket === l.ticket && j.line === l.line && j.digest === l.digest);
    if (judged && !judged.autonomous) found.push({ key: lineKey(l.ticket, l.line, l.digest), ticket: l.ticket, what: `${l.line} of ${l.ticket} (${l.title}) needs more than a command: ${judged.why}` });
  }
  for (const done of f.doneWhen) {
    const entry = a.coverage.find((c) => c.done === done);
    const mapped = entry?.covered.some((c) => f.lines.some((l) => l.ticket === c.ticket && l.line === c.line));
    if (!mapped) found.push({ key: doneKey(f.epic, done), ticket: f.anchor ?? '', what: `the done-when line "${done}" is mapped to no ticket's live line` });
  }
  return found;
}

/** Every failing item not yet adapted, whether or not a point covers it: what the drive raises as raw points. */
export const failing = (f: AuditFacts): Failing[] =>
  f.remaining.some((l) => l.probe === null) ? [] : failures(f).filter((x) => !f.adapted.has(x.key));

/** What the epic is waiting on before a ticket of it may build. */
export function audit(f: AuditFacts): AuditStep {
  const unprobed = f.remaining.filter((l) => l.probe === null);
  if (unprobed.length) return { do: 'probe', lines: unprobed };
  if (!f.remaining.length && !f.incomplete.length && !f.doneWhen.length) return { do: 'proceed' };
  const found = failing(f);
  if (found.length) {
    const open = found.filter((x) => !f.covered.has(x.key));
    if (open.length) return { do: 'readapt', failing: open };
    return { do: 'stop', why: `no decision made ${found.map((x) => x.what).join('; ')} autonomous: ${[...new Set(found.map((x) => x.ticket))].join(' ')} stay blocked` };
  }
  return stands(f) ? { do: 'proceed' } : { do: 'audit' };
}

/**
 * Which failing findings a posted re-plan adapted, and when each ticket was last enabled.
 * A finding is adapted while an enabler of its ticket is unbuilt (`builtAt` gives -1); once every enabler is built the ticket is enabled at the latest of them, and its line is probed and audited again.
 */
export function enabling(
  replans: { source: string; writes: { kind: string; blocks?: string[]; created?: string | null; posted: boolean }[] }[],
  points: { id: string; state: string; from: string[] }[],
  builtAt: (ticket: string) => number,
): { adapted: Set<string>; enabledAt: Map<string, number> } {
  const adapted = new Set<string>();
  const enabledAt = new Map<string, number>();
  for (const r of replans.filter((x) => x.writes.every((w) => w.posted))) {
    for (const key of points.filter((p) => p.id === r.source && p.state === 'decided').flatMap((p) => p.from.filter(adaptable))) {
      const ticket = ticketOf(key)!;
      const built = enablersOf(r.writes, ticket).map(builtAt);
      if (!built.length) continue;
      if (built.includes(-1)) adapted.add(key);
      else enabledAt.set(ticket, Math.max(enabledAt.get(ticket) ?? -1, ...built));
    }
  }
  return { adapted, enabledAt };
}
