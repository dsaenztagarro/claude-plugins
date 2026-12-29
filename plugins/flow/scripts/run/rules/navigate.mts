// When the navigator looks across an epic, and what its answer is worth.
//
// It runs after a merge only when a count crossed its threshold since the
// last time it ran, once at the epic's midpoint, and before the epic merges.
// An answer with no evidence is `continue`, whatever it says.

import { sameHeads } from './merge.mts';

/** Whether the navigator has yet to look at the epic as it stands before it merges: once per head it is merged at. */
export const beforeMerge = (ran: { heads: Record<string, string> }[], heads: Record<string, string>): boolean => !ran.some((r) => sameHeads(r.heads, heads));

/** A file in findings from this many tickets, and a theme decided this many times. */
export const FILE_TICKETS = 3;
export const THEME_DECISIONS = 2;

export interface Counts { files: Record<string, string[]>; themes: Record<string, string[]> }

/** The thresholds a count has reached, as `file:<path>` and `theme:<record>`. */
export const crossed = (c: Counts): string[] => [
  ...Object.entries(c.files).filter(([, tickets]) => tickets.length >= FILE_TICKETS).map(([file]) => `file:${file}`),
  ...Object.entries(c.themes).filter(([theme, points]) => theme !== 'none' && points.length >= THEME_DECISIONS).map(([theme]) => `theme:${theme}`),
].sort();

export interface Due {
  /** Tickets merged and tickets in the epic as last synced, a superseded ticket in neither. */
  merged: number;
  total: number;
  crossed: string[];
  /** The thresholds reached when the navigator last ran, or null when it has not. */
  last: string[] | null;
  /** Whether it already ran at this epic's midpoint. */
  midpoint: boolean;
}

/** Why the navigator runs now, between tickets, or null. */
export function navigateDue(f: Due): 'crossing' | 'midpoint' | null {
  if (f.merged === 0) return null;
  const seen = new Set(f.last ?? []);
  if (f.crossed.some((key) => !seen.has(key))) return 'crossing';
  if (!f.midpoint && f.merged < f.total && f.merged * 2 >= f.total) return 'midpoint';
  return null;
}

export type Verdict = 'continue' | 'amend' | 'insert' | 'redirect';

/** The navigator's verdict as it counts: one with no evidence is `continue`. */
export const verdictOf = (answer: { verdict: string; evidence: string[] }): Verdict =>
  answer.evidence.some((e) => e.trim()) && ['amend', 'insert', 'redirect'].includes(answer.verdict) ? answer.verdict as Verdict : 'continue';
