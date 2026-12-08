// Publishing a run: in each repository, one commit of the content the gate
// proved, written over the commit the worktree was cut from, pushed to the
// origin it was cut with, and one pull request opened with the description
// the record renders. It is the only writer of a run's commits: the agents
// leave their work in the worktrees, committed or not, and whatever they
// committed is folded into the one commit. And it is the only way a run's
// work leaves the machine: the guard refuses a raw push or pull request from
// the session while a run is open, so the order the record keeps cannot be
// skipped by a command spelled some other way.
import fs from 'node:fs';
import path from 'node:path';
import { contentAt, contentOf, contents } from './content.mts';
import { holds } from './rules/proof.mts';
import { notes, stillOpen } from './findings.mts';
import { type Gh, describe, findOpen, gh, isDraft, open as openPullRequest, setDraft } from './forge-write.mts';
import { GitFailure, commitAt, originOf, push as pushBranch, remoteTip } from './git.mts';
import { Refused, publicationOf, publishRefusal, pushRefusal } from './lifecycle.mts';
import { shellWord } from './model.mts';
import { descriptionFile, type Repo, type RunRecord } from './record.mts';
import { status } from './status.mts';
import { view, type View } from './view.mts';

export type { Gh };

export interface Publishing {
  /** The pull requests' Conventional Commit title, which is also each commit's message. */
  title: string;
  /** What the change does, compared with the base branch: the one part of the description the record cannot know. */
  summary: string;
}

export interface Published { repo: string; branch: string; url: string; opened: boolean; commit: string; draft?: boolean }

/** A pull request's description, rendered from the record as it stands, with the session's summary. */
export function description(record: RunRecord, repo: string, summary: string): string {
  const v = view(record);
  const others = v.repos.filter((r) => r.name !== repo).map((r) => `- ${r.name}: ${v.unchanged.includes(r.name) ? 'holds no change from its base, so it has no pull request' : v.published.find((p) => p.repo === r.name)?.url ?? `its pull request from ${record.branch}, opened by the same publish`}`);
  const gate = v.latest;
  return [
    '## Sequence', '',
    `- Ticket: ${record.key}`,
    ...others,
    '', '## Summary', '',
    summary.trim(),
    '', '## Gate', '',
    gate ? `Round ${gate.round} ran on the content this pull request holds: ${gate.green ? 'green' : 'red'}.` : 'No gate round ran.',
    '', '## Still open', '',
    stillOpen(record),
    '', '## Notes', '',
    notes(record).join('\n') || 'No notes.',
    '', '## Run', '',
    status(record),
    ...(v.repos.filter((r) => !v.unchanged.includes(r.name)).at(-1)?.name === repo ? ['', `Closes ${record.key}`] : []),
    '',
  ].join('\n');
}

/** The hooks `git commit` runs. */
const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg'];

function executable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether the record says publish wrote `commit` in `repo`, for `content` when one is given. Publish records each
 * commit it writes before it pushes it, so a retry knows its own commits from an agent's or a stranger's; this is the
 * only place that decides it.
 */
const publishWrote = (v: View, repo: string, commit: string | null, content?: string): boolean =>
  commit !== null && v.committed.some((c) => c.repo === repo && c.commit === commit && (content === undefined || c.content === content));

/** What a person does after a commit the hooks refused or changed, in the order the record accepts it. */
const remedy = (record: RunRecord) =>
  `fix what they say in the worktree, then \`gate.mts round ${shellWord(record.key)}\`, then do what \`run-record.mts next ${shellWord(record.key)}\` names until it says to publish, and publish again`;

/**
 * The commit that carries a repository's proven content: the one publish wrote for this content, when the record says
 * so, else a new one of the content over the base, made in the agents' worktree, where the hooks recorded when it was
 * cut find what they need. Whatever git state an agent left there is set aside by plumbing, and no file is touched; the
 * worktree's files are checked to be the proven content before the commit, and the commit's tree after it. A commit it
 * writes is recorded before anything pushes it.
 */
function oneCommit(record: RunRecord, v: View, repo: Repo, branch: string, content: string, message: string, hooks: string): string {
  const written = v.committed.findLast((c) => c.repo === repo.name && c.content === content);
  if (written && publishWrote(v, repo.name, written.commit, content)) return written.commit;
  const moved = (files: string, when: string) => {
    if (!holds({ [repo.name]: files }, { [repo.name]: content })) {
      throw new Refused(`${repo.name}'s files are not the content the gate proved ${when}, and nothing is pushed. To go on: ${remedy(record)}`);
    }
  };
  moved(contentOf(repo.worktree), 'as publish begins its commit');
  let commit: string;
  try {
    commit = commitAt(repo.worktree, branch, repo.base, content, message, hooks);
  } catch (error) {
    if (!(error instanceof GitFailure)) throw error;
    const by = COMMIT_HOOKS.some((hook) => executable(path.join(hooks, hook))) ? `${repo.name}'s hooks or git refused its commit` : `git refused ${repo.name}'s commit`;
    throw new Refused(`${by}, so nothing is pushed and the work stays in its worktree:\n${error.message}\nTo go on: ${remedy(record)}`);
  }
  moved(contentAt(repo.worktree, commit), 'once its hooks ran: they changed the files of its commit');
  record.append('committed', { repo: repo.name, branch, commit, content });
  return commit;
}

/**
 * Commit, push and open each repository's pull request, or find the one already open for its branch. A pull request
 * opens against the base branch the run recorded for its repository. Refused, with nothing committed or pushed, while
 * the gate has not proved the worktrees' content, a check before publish has not finished, or an origin no longer
 * fetches and pushes where the run recorded it; opened as a draft while the gate is red with no fix round left for it.
 */
export function publish(record: RunRecord, publishing: Publishing, run: Gh = gh): Published[] {
  const v = view(record);
  if (v.ended) throw new Refused(`${record.key} is ${v.ended}: nothing is published from it, and building the ticket again is a new pass, which a person decides on`);
  if (!publishing.title.trim()) throw new Refused('a pull request needs its title: --title "<Conventional Commit title>"');
  if (!publishing.summary.trim()) throw new Refused('a pull request needs the change\'s summary: --summary "<what the change does, compared with the base branch>"');

  const now = contents(v.repos);
  const draft = publicationOf(record, now).publish === 'draft';
  const push = pushRefusal(record, now);
  if (push) throw new Refused(`${record.key} may not be published yet: ${push}`);
  const open = publishRefusal(record);
  if (open) throw new Refused(`${record.key}'s pull requests may not be opened yet: ${open}`);
  const cuts = record.cuts();
  const moved = v.repos.filter((r) => {
    const cut = cuts[r.name];
    const origin = originOf(r.worktree);
    return !cut || origin.fetch !== cut.origin.fetch || origin.push !== cut.origin.push;
  }).map((r) => r.name);
  if (moved.length) {
    throw new Refused(`the origin of ${moved.join(', ')} no longer fetches and pushes where the run recorded it when its worktree was cut, so nothing is committed or pushed; to point it back: ${moved.map((name) => {
      const worktree = v.repos.find((r) => r.name === name)!.worktree;
      const { fetch, push } = cuts[name]!.origin;
      return `\`git -C ${shellWord(worktree)} remote set-url origin ${shellWord(fetch)}\` and \`git -C ${shellWord(worktree)} remote set-url --push origin ${shellWord(push)}\``;
    }).join('; ')}`);
  }
  // A repository that holds no change from its base gets no commit, no push and no pull request.
  const changing = v.repos.filter((r) => !v.unchanged.includes(r.name));
  if (changing.length) for (const repo of v.unchanged.filter((name) => !v.noChange.includes(name))) record.append('unchanged', { repo });
  if (!changing.length) throw new Refused(`no repository of ${record.key} holds a change from the commit its worktree was cut from: there is nothing to publish, and \`run-record.mts abandon ${shellWord(record.key)} "<why>"\` ends the run`);
  const branches = Object.fromEntries(changing.map((r) => [r.name, record.branch]));

  // Publish is the only writer of a run's branch: origin may hold it at a commit publish wrote, and nothing else.
  const tips = Object.fromEntries(changing.map((repo) => [repo.name, remoteTip(repo.worktree, branches[repo.name]!)]));
  const foreign = changing.filter((repo) => tips[repo.name] !== null && !publishWrote(v, repo.name, tips[repo.name]!));
  if (foreign.length) {
    throw new Refused(foreign.map((repo) => `${branches[repo.name]} at ${repo.name}'s origin is at ${tips[repo.name]}, a commit the run never wrote: someone else moved it, and nothing is replaced: a person decides what becomes of that commit`).join('\n'));
  }
  const commits: Record<string, string> = {};
  for (const repo of changing) commits[repo.name] = oneCommit(record, v, repo, branches[repo.name]!, now[repo.name]!, publishing.title, cuts[repo.name]!.hooks);
  for (const repo of changing) {
    if (tips[repo.name] !== commits[repo.name]) pushBranch(repo.worktree, commits[repo.name]!, branches[repo.name]!, cuts[repo.name]!.hooks, tips[repo.name] ?? null);
  }

  return changing.map((repo) => {
    const branch = branches[repo.name]!;
    const found = findOpen(run, repo.worktree, branch);
    const file = descriptionFile(record.folder, repo.name);
    fs.writeFileSync(file, description(record, repo.name, publishing.summary));
    const url = found || openPullRequest(run, repo.worktree, { branch, title: publishing.title, bodyFile: file, base: record.baseBranches[repo.name], draft });
    if (found) {
      // A pull request already open shows what the record renders now: this round's description and draft state.
      describe(run, repo.worktree, found, file);
      const held = v.published.find((p) => p.url === found)?.draft ?? isDraft(run, repo.worktree, found);
      if (held !== draft) setDraft(run, repo.worktree, found, draft);
    }
    record.append('published', { repo: repo.name, branch, url, commit: commits[repo.name], content: now[repo.name], ...(draft ? { draft } : {}) });
    return { repo: repo.name, branch, url, opened: !found, commit: commits[repo.name]!, ...(draft ? { draft } : {}) };
  });
}
