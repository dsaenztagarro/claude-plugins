// When an autonomous decision stands, what a point carries, and which tickets
// a point is attached to.
//
// A decision stands only with a rationale and at least one source: a
// `path:line`, a decision-record path or an `https://` URL. Anything less is
// refused, and a refused point blocks only the tickets it names.
//
// A point names the code it touches, each as `path:line`, and the theme: the
// file name of one of the adopter's decision records, or `none`.
//
// The clarifier merges raw points, and every ticket a raw point came from is
// named by the one point that covers it.

/** A `path:line` (or `path:from-to`), a decision-record path, or an https URL. */
export const SOURCE = /^(?:https:\/\/\S+|[\w./@-]+:\d+(?:-\d+)?|[\w./-]+\.md)$/;
export const PATH_LINE = /^[\w./@-]+:\d+$/;
export const THEME = /^(?:none|[\w.-]+\.md)$/;

export interface Decision { decision: string; rationale: string; sources: string[] }

/** Why a decider's answer is no decision, or null when it stands. */
export function standing(d: Decision): string | null {
  if (!d.decision?.trim()) return 'the answer states no decision';
  if (!d.rationale?.trim()) return 'the decision has no rationale';
  if (!d.sources?.length) return 'the decision has no source';
  const bad = d.sources.filter((s) => !SOURCE.test(s));
  return bad.length ? `${bad.join(', ')} is not a source: a path:line, a decision-record path or an https:// URL` : null;
}

export interface PointShape { question: string; tickets: string[]; paths: string[]; theme?: string }

/** Where a point breaks its shape, in words. */
export function pointProblems(p: PointShape, known: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  if (!p.tickets.length) problems.push('the point names no ticket it affects');
  for (const t of p.tickets) if (!known.has(t)) problems.push(`${t} is no ticket of this drive`);
  for (const path of p.paths) if (!PATH_LINE.test(path)) problems.push(`${path} is not a path:line`);
  if (typeof p.theme !== 'string' || !THEME.test(p.theme)) problems.push('the theme is the file name of a decision record, or none');
  return problems;
}

export interface Raw { id: string; ticket: string }

/** Where the clarifier's points leave a raw point unattached: each is covered by one point that names its ticket. */
export function attachProblems(raw: readonly Raw[], points: readonly { from: string[]; tickets: string[] }[]): string[] {
  const problems: string[] = [];
  const ids = new Set(raw.map((r) => r.id));
  for (const p of points) for (const id of p.from) if (!ids.has(id)) problems.push(`${id} is no raw point handed to the clarifier`);
  for (const r of raw) {
    const covering = points.filter((p) => p.from.includes(r.id));
    if (!covering.length) problems.push(`${r.id} (${r.ticket}) is covered by no point`);
    else if (covering.length > 1) problems.push(`${r.id} is covered by more than one point`);
    else if (!covering[0]!.tickets.includes(r.ticket)) problems.push(`${r.id} came from ${r.ticket}, which its point leaves not attached`);
  }
  return problems;
}
