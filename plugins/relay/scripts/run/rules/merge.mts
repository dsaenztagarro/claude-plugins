// When work joins an epic branch, and when an epic joins the default branch.
//
// A ticket merges into the epic branch, by a fast-forward push of the commit
// it was published at, only when
//   - its run is closed and every repository was published, not as a draft;
//   - the gate ran green on the published commit, and the worktree is still
//     at it;
//   - every live line is green on it, and no blocking finding is open;
//   - the epic branch's tip is the commit the run was cut from.
// A tip that is already the published commit counts as merged there, so a
// retry finishes a merge a crash cut short; a tip anywhere else is an order
// conflict, and the ticket is never rebuilt on a guess.
//
// An epic merges into the default branch only with --merge-epics, with every
// ticket merged, its live lines green again on the epic's head, the
// reviewer's approval of that very head, and the forge reporting each pull
// request clean with its checks green.

export interface RepoFacts {
  name: string;
  /** The commit the run published, or null when it never did. */
  published: string | null;
  draft: boolean;
  /** Where the worktree is now. */
  current: string;
  /** The commit the gate's latest round ran on, and whether it was green. */
  gate: string | null;
  gateGreen: boolean;
  /** The commit the run was cut from. */
  base: string;
  /** The epic branch's tip now. */
  tip: string | null;
}

export interface TicketFacts {
  closed: boolean;
  repos: RepoFacts[];
  /** Every live line has a green run on the commits the gate last ran on. */
  liveGreen: boolean;
  /** The blocking findings still open. */
  blocking: string[];
}

export type TicketMerge =
  | { verdict: 'merge'; push: string[]; merged: string[] }
  | { verdict: 'refuse'; reasons: string[] }
  | { verdict: 'conflict'; reasons: string[] };

export function ticketMerge(f: TicketFacts): TicketMerge {
  const reasons: string[] = [];
  if (!f.closed) reasons.push('its run is not closed');
  for (const r of f.repos) {
    if (r.published === null) reasons.push(`${r.name} was never published`);
    else if (r.draft) reasons.push(`${r.name} was published as a draft`);
    else if (r.current !== r.published) reasons.push(`${r.name} moved after it was published`);
    else if (r.gate !== r.published || !r.gateGreen) reasons.push(`the gate is not green on ${r.name}'s published commit`);
  }
  if (!f.liveGreen) reasons.push('a live line is not green on the published commits');
  if (f.blocking.length) reasons.push(`a blocking finding is open: ${f.blocking.join(' ')}`);
  if (reasons.length) return { verdict: 'refuse', reasons };

  const conflicts = f.repos.filter((r) => r.tip !== r.published && r.tip !== r.base).map((r) => `${r.name}: the epic branch is at ${r.tip ?? 'nothing'}, not at ${r.base} the run was cut from`);
  if (conflicts.length) return { verdict: 'conflict', reasons: conflicts };
  return {
    verdict: 'merge',
    push: f.repos.filter((r) => r.tip !== r.published).map((r) => r.name),
    merged: f.repos.filter((r) => r.tip === r.published).map((r) => r.name),
  };
}

export interface EpicFacts {
  mergeEpics: boolean;
  tickets: { id: string; merged: boolean }[];
  /** The epic's head in each repository now. */
  heads: Record<string, string>;
  /** Live lines to run again on the epic's head, and how many are green on exactly these heads. */
  live: { expected: number; green: number };
  /** The reviewer's latest answer. */
  review: { approved: boolean; heads: Record<string, string> } | null;
  pulls: { repo: string; head: string; clean: boolean; checksGreen: boolean }[];
}

export function epicMerge(f: EpicFacts): { merge: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!f.mergeEpics) reasons.push('the drive was started without --merge-epics: a person merges the epic');
  const open = f.tickets.filter((t) => !t.merged).map((t) => t.id);
  if (open.length) reasons.push(`tickets not merged: ${open.join(' ')}`);
  if (f.live.green < f.live.expected) reasons.push(`${f.live.expected - f.live.green} live line(s) are not green on the epic's head`);
  const same = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  if (!f.review?.approved || !same(f.review.heads, f.heads)) reasons.push('the reviewer has not approved the epic\'s current head');
  for (const p of f.pulls) {
    if (p.head !== f.heads[p.repo]) reasons.push(`${p.repo}'s pull request is at another head than the epic branch`);
    else if (!p.clean) reasons.push(`${p.repo}'s pull request is not clean`);
    else if (!p.checksGreen) reasons.push(`${p.repo}'s required checks are not green`);
  }
  return { merge: reasons.length === 0, reasons };
}
