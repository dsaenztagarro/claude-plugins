// How a drive's work joins a branch. A ticket joins its epic's branch by a
// fast-forward push of the commit its run published, once the merge rule says
// so in every repository; an epic joins the default branch through its pull
// requests, once the epic rule says so. Nothing else here decides a merge: the
// rules in rules/merge.mts do, and this module hands them facts and does what
// they answer.
import fs from 'node:fs';
import { driveView, type EpicView } from './drive-view.mts';
import type { Deps } from './drive.mts';
import { findEpicPull, mergeApproved, open as openPullRequest, pullState } from './forge-write.mts';
import { GitFailure, defaultBranch, pushTo, remoteTip } from './git.mts';
import { Refused } from './lifecycle.mts';
import { blocking } from './rules/blocking.mts';
import { epicMerge, sameHeads, ticketMerge } from './rules/merge.mts';
import { lineState } from './rules/live.mts';
import { cloneDir, epicBodyFile, epicLiveFile, epicWorktree, driveLayout, type DriveRecord } from './record.mts';
import { execution, type Site } from '../live.mts';
import { view as runView } from './view.mts';
import { cutDetached, remove } from './workspace.mts';
import { contentOf } from './content.mts';
import { holds } from './rules/proof.mts';

/** Join a ticket to its epic branch in every repository it touched, or say why it may not. */
export function mergeTicket(drive: DriveRecord, id: string): string[] {
  const v = driveView(drive);
  const ticket = v.tickets.find((t) => t.id === id);
  if (!ticket) throw new Refused(`${id} is no ticket of ${drive.roadmap}`);
  if (ticket.state !== 'published') throw new Refused(`${id} is ${ticket.state}${ticket.why ? ` (${ticket.why})` : ''}, and only a published ticket merges`);
  const record = drive.run(ticket.runKey!)!;
  const rv = runView(record);
  const epicBranches = v.epics.find((e) => e.id === ticket.epic)!.branches;
  const repos = rv.repos.map((repo) => {
    const published = rv.published.find((p) => p.repo === repo.name);
    const clone = cloneDir(drive.folder, repo.name);
    const branch = epicBranches[repo.name] ?? '';
    return {
      repo,
      clone,
      branch,
      facts: {
        placed: branch !== '' && record.sources[repo.name] === clone && record.baseBranches[repo.name] === branch,
        name: repo.name, published: published?.commit ?? null, content: published?.content ?? null, draft: published?.draft ?? false,
        gate: rv.latest?.contents?.[repo.name] ?? null, gateGreen: rv.latest?.green === true, base: repo.base,
        tip: branch === '' ? null : remoteTip(clone, branch),
      },
    };
  });
  const decision = ticketMerge({
    driven: record.drive === drive.roadmap,
    started: ticket.repos,
    roadmap: drive.roadmap,
    posted: ticket.posted?.digest ?? null,
    approval: rv.live.approval ? { digest: rv.live.approval.digest, by: rv.live.approval.by } : null,
    closed: rv.ended === 'closed',
    repos: repos.map((r) => r.facts),
    liveGreen: rv.live.settled && rv.live.lines.every((l) => rv.live.state[l.id] === 'green'),
    blocking: rv.findings.filter((f) => f.open && blocking(f)).map((f) => f.id),
  });
  if (decision.verdict !== 'merge') {
    drive.append('blocked', { ticket: id, why: decision.reasons.join('; ') });
    if (decision.verdict === 'conflict') drive.append('stopped', { why: `an order conflict merging ${id}: ${decision.reasons.join('; ')}` });
    throw new Refused(`${id} is not merged: ${decision.reasons.join('; ')}`);
  }
  for (const r of repos.filter((x) => decision.push.includes(x.repo.name))) pushTo(r.clone, r.facts.published!, r.branch);
  drive.append('merged', { ticket: id, epic: ticket.epic, heads: Object.fromEntries(repos.map((r) => [r.repo.name, r.facts.published])) });
  const left: string[] = [];
  for (const r of repos) {
    if (!fs.existsSync(r.repo.worktree)) continue;
    try {
      // The agents leave their work uncommitted: a worktree that holds the content merged holds nothing to lose.
      const merged = holds({ [r.repo.name]: contentOf(r.repo.worktree) }, { [r.repo.name]: r.facts.content! });
      remove(r.repo.worktree, merged);
    } catch (error) {
      if (!(error instanceof GitFailure)) throw error;
      left.push(`${r.repo.worktree} is left in place: ${error.message}`);
    }
  }
  return left;
}

const epicHeads = (drive: DriveRecord, epic: EpicView): Record<string, string> =>
  Object.fromEntries(Object.entries(epic.branches).map(([repo, branch]) => [repo, remoteTip(cloneDir(drive.folder, repo), branch) ?? '']));

/**
 * Open one pull request per repository from the epic's branch, each carrying `Closes` for the tickets that touched it,
 * then run the epic head's live lines again with no agent: each merged ticket's lines as its run approved them, in a
 * detached worktree of the head. A line red holds the epic and stops the drive.
 */
export function epicPr(drive: DriveRecord, epicId: string, deps: Deps): string[] {
  const v = driveView(drive);
  const epic = v.epics.find((e) => e.id === epicId);
  if (!epic) throw new Refused(`${epicId} is no epic of ${drive.roadmap}`);
  const open = epic.counted.filter((t) => t.state !== 'merged' && t.state !== 'done');
  if (open.length) throw new Refused(`${epicId} is not complete: ${open.map((t) => `${t.id} is ${t.state}`).join(', ')}`);
  const heads = epicHeads(drive, epic);
  const next = v.epics[epic.index + 1];
  const before = v.epics[epic.index - 1];
  fs.mkdirSync(driveLayout(drive.folder).results, { recursive: true });
  const out: string[] = [];
  for (const repo of Object.keys(epic.branches)) {
    const clone = cloneDir(drive.folder, repo);
    const branch = epic.branches[repo]!;
    const body = [
      '## Sequence', '',
      `- Epic: ${epic.id}`,
      `- Previous: ${before ? Object.values(before.pulls).map((p) => p.url).join(' ') || before.id : 'none'}`,
      `- Next: ${next ? next.id : 'none'}`, '',
      ...epic.tickets.filter((t) => t.merged && t.repos.includes(repo)).map((t) => `Closes ${t.id}`), '',
    ].join('\n');
    const file = epicBodyFile(drive.folder, epic.id, repo);
    fs.writeFileSync(file, body);
    const into = defaultBranch(clone);
    const url = findEpicPull(deps.gh, clone, branch, into) || openPullRequest(deps.gh, clone, { branch, title: `feat: ${epic.title}`, bodyFile: file, base: into });
    out.push(`${repo}: ${url}`);
    const known = epic.pulls[repo];
    if (!known || known.url !== url || !sameHeads(known.heads, heads)) drive.append('epic-pr', { epic: epic.id, repo, url, heads });
  }

  const fresh = driveView(drive).epics[epic.index]!;
  let n = driveView(drive).liveRuns;
  const ran = new Set<string>();
  for (const { ticket, line } of fresh.lines) {
    const record = drive.run(fresh.tickets.find((t) => t.id === ticket)!.runKey!)!;
    const sites: Site[] = record.repos().map((r) => {
      const dir = epicWorktree(drive.folder, r.name);
      if (!ran.has(r.name)) {
        cutDetached(cloneDir(drive.folder, r.name), dir, heads[r.name]!);
        ran.add(r.name);
      }
      return { name: r.name, dir, base: r.base, contractFrom: cloneDir(drive.folder, r.name) };
    });
    const { run, steps } = execution(line, sites, () => undefined, deps.env);
    n += 1;
    fs.writeFileSync(epicLiveFile(drive.folder, n), `${JSON.stringify({ n, ticket, line: line.id, heads, ...run, steps }, null, 2)}\n`);
    drive.append('epic-live', { epic: epic.id, ticket, line: line.id, n, heads });
    out.push(`${ticket} ${line.id}: ${lineState(line, run, heads, heads)}`);
  }
  const red = driveView(drive).epics[epic.index]!.redLive;
  if (red.length) {
    drive.append('stopped', { why: `${epic.id} has a live line red on its head: ${red.join(', ')}` });
    throw new Refused(`${epic.id} is held: a live line is red on its head: ${red.join(', ')}\n${out.join('\n')}`);
  }
  return out;
}

/** Merge an epic's pull requests, each at the head the reviewer approved, and read each back: one the forge left unmerged stops the drive. */
export function mergeEpic(drive: DriveRecord, epicId: string, deps: Deps): string[] {
  const v = driveView(drive);
  const epic = v.epics.find((e) => e.id === epicId);
  if (!epic) throw new Refused(`${epicId} is no epic of ${drive.roadmap}`);
  const heads = epicHeads(drive, epic);
  const pending = Object.entries(epic.pulls).flatMap(([repo, pull]) => {
    const pr = pullState(deps.gh, cloneDir(drive.folder, repo), pull.url);
    if (pr.state === 'MERGED') {
      drive.append('epic-merged', { epic: epic.id, repo, url: pull.url, head: pr.head });
      return [];
    }
    return [{ repo, url: pull.url, pr }];
  });
  const decision = epicMerge({
    mergeEpics: v.terms.mergeEpics,
    tickets: epic.counted.map((t) => ({ id: t.id, merged: t.state === 'merged' || t.state === 'done' })),
    heads, live: { expected: epic.lines.length, green: epic.liveGreen(heads) },
    review: epic.review,
    pulls: pending.map((p) => ({ repo: p.repo, head: p.pr.head, clean: p.pr.clean, checksGreen: p.pr.checksGreen, crossRepository: p.pr.crossRepository, base: p.pr.base, defaultBranch: defaultBranch(cloneDir(drive.folder, p.repo)) })),
  });
  if (!decision.merge) throw new Refused(`${epicId} is not merged: ${decision.reasons.join('; ')}`);
  const out: string[] = [];
  for (const p of pending) {
    const clone = cloneDir(drive.folder, p.repo);
    let why: string | null = null;
    try {
      mergeApproved(deps.gh, clone, p.url, heads[p.repo]!);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      why = error.message;
    }
    const after = pullState(deps.gh, clone, p.url);
    if (after.state !== 'MERGED') {
      const reason = `the forge left ${p.url} ${after.state === 'OPEN' ? 'unmerged (queued, auto-merge enabled, or merge commits not allowed)' : 'closed'}${why ? `: ${why}` : ''}`;
      drive.append('stopped', { why: reason });
      throw new Refused(`${epicId}: ${reason}; a person takes it from here`);
    }
    drive.append('epic-merged', { epic: epic.id, repo: p.repo, url: p.url, head: heads[p.repo] });
    out.push(`${p.repo}: ${p.url} merged`);
  }
  return out;
}
