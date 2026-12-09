// When work joins an epic branch, and when an epic joins the default branch.
//
// A ticket merges into the epic branch, by a fast-forward push of the commit
// publish wrote, only when
//   - its run is the drive's: started for the drive, on the repositories the
//     drive started it on, each on the drive's clone and the epic's branch;
//   - its run is closed and every repository was published, not as a draft,
//     but one publish recorded as holding no change, which needs nothing;
//   - the gate's latest round ran green on the content of that commit, so
//     what merges is what the gate proved;
//   - every live line is green on it, no blocking finding is open, and when
//     the drive posted live lines for it, the run holds the drive's approval
//     of exactly that digest;
//   - the epic branch's tip is the commit the run was cut from.
// A tip that is already the published commit counts as merged there, so a
// retry finishes a merge a crash cut short; a tip anywhere else is an order
// conflict, and the ticket is never rebuilt on a guess.
//
// An epic merges into the default branch only with --merge-epics, with every
// ticket merged, its live lines green again on the epic's head, the
// reviewer's approval of that very head, and the forge reporting each pull
// request clean with its checks green, from this repository into the default
// branch.
//
// Whether two sets of heads are the same commits, and so whether the
// reviewer's answer covers the epic's current heads, is decided here and
// nowhere else.

/** Whether two sets of heads, by repository, name the same commits. */
export const sameHeads = (a: Record<string, string>, b: Record<string, string>): boolean =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

export interface Review { approved: boolean; heads: Record<string, string> }

/** Whether the reviewer's latest answer is about the heads the epic has now, and whether it approves them. */
export const reviewCovers = (review: Review | null, heads: Record<string, string>): { covers: boolean; approved: boolean } =>
  review !== null && sameHeads(review.heads, heads) ? { covers: true, approved: review.approved } : { covers: false, approved: false };

export interface RepoFacts {
  name: string;
  /** Publish recorded the repository as holding no change: it needs no commit, push or merge. */
  noChange: boolean;
  /** The commit publish wrote, and the content it holds, or null when it never published. */
  published: string | null;
  content: string | null;
  draft: boolean;
  /** The content the gate's latest round ran on, and whether it was green. */
  gate: string | null;
  gateGreen: boolean;
  /** The commit the run was cut from. */
  base: string;
  /** The epic branch's tip now. */
  tip: string | null;
  /** The run's source clone and base branch are the drive's clone and the epic's branch here. */
  placed: boolean;
}

export interface TicketFacts {
  /** The run says it belongs to this drive. */
  driven: boolean;
  /** The repositories the drive started the run on. */
  started: string[];
  closed: boolean;
  repos: RepoFacts[];
  /** The drive this is a run of, the digest of the live lines it posted for the ticket, and the approval the run holds. */
  roadmap: string;
  posted: string | null;
  approval: { digest: string; by: string } | null;
  /** Every live line has a green run on the content the gate last ran on. */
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
  if (!f.driven) reasons.push('its run is not a run of this drive');
  const names = f.repos.map((r) => r.name).sort().join(' ');
  if (names !== [...f.started].sort().join(' ')) reasons.push(`its run's repositories (${names}) are not those the drive started it on (${[...f.started].sort().join(' ')})`);
  if (!f.closed) reasons.push('its run is not closed');
  for (const r of f.repos) {
    if (!r.placed) reasons.push(`${r.name} is not on the epic branch and clone the drive prepared`);
    if (r.noChange) continue;
    if (r.published === null) reasons.push(`${r.name} was never published`);
    else if (r.draft) reasons.push(`${r.name} was published as a draft`);
    else if (r.content === null || r.gate !== r.content || !r.gateGreen) reasons.push(`the gate did not prove green the content of the commit ${r.name} published`);
  }
  if (f.posted !== null && (f.approval?.digest !== f.posted || f.approval.by !== `relay:drive ${f.roadmap}`)) reasons.push('the live lines the drive posted are not approved on its run');
  if (!f.liveGreen) reasons.push('a live line is not green on the published content');
  if (f.blocking.length) reasons.push(`a blocking finding is open: ${f.blocking.join(' ')}`);
  if (reasons.length) return { verdict: 'refuse', reasons };

  const changed = f.repos.filter((r) => !r.noChange);
  if (!changed.length) return { verdict: 'refuse', reasons: ['no repository of its run holds a change'] };
  const conflicts = changed.filter((r) => r.tip !== r.published && r.tip !== r.base).map((r) => `${r.name}: the epic branch is at ${r.tip ?? 'nothing'}, not at ${r.base} the run was cut from`);
  if (conflicts.length) return { verdict: 'conflict', reasons: conflicts };
  return {
    verdict: 'merge',
    push: changed.filter((r) => r.tip !== r.published).map((r) => r.name),
    merged: changed.filter((r) => r.tip === r.published).map((r) => r.name),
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
  review: Review | null;
  pulls: {
    repo: string; head: string; clean: boolean; checksGreen: boolean;
    /** Whether it comes from a fork, the branch it merges into, and the repository's default branch. */
    crossRepository: boolean; base: string; defaultBranch: string;
  }[];
}

export function epicMerge(f: EpicFacts): { merge: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!f.mergeEpics) reasons.push('the drive was started without --merge-epics: a person merges the epic');
  const open = f.tickets.filter((t) => !t.merged).map((t) => t.id);
  if (open.length) reasons.push(`tickets not merged: ${open.join(' ')}`);
  if (f.live.green < f.live.expected) reasons.push(`${f.live.expected - f.live.green} live line(s) are not green on the epic's head`);
  if (!reviewCovers(f.review, f.heads).approved) reasons.push('the reviewer has not approved the epic\'s current head');
  for (const p of f.pulls) {
    if (p.crossRepository) reasons.push(`${p.repo}'s pull request comes from another repository`);
    else if (p.base !== p.defaultBranch) reasons.push(`${p.repo}'s pull request merges into ${p.base}, not ${p.defaultBranch}`);
    else if (p.head !== f.heads[p.repo]) reasons.push(`${p.repo}'s pull request is at another head than the epic branch`);
    else if (!p.clean) reasons.push(`${p.repo}'s pull request is not clean`);
    else if (!p.checksGreen) reasons.push(`${p.repo}'s required checks are not green`);
  }
  return { merge: reasons.length === 0, reasons };
}
