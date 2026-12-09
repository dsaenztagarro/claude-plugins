// What a proof stands on: the content it ran on, by repository. A gate round,
// a live line's run and a check's answer each name it, and whether a recorded
// proof still holds for a content is decided here and nowhere else:
//
//   a gate round   taken again for the content it ran on, when it was green;
//                  a round moved when the round before does not hold for it
//   the proof      stale once the gate last ran on content the prover did not
//                  answer on, so the pull request would publish content
//                  nobody proved
//   a live line    counts only for a run on the content the gate last ran on
//
// A record that names no content holds for none: a check whose content could
// not be read is never taken as current.
//
// The record passes content ids. The workflow reads no file, so it names the
// content by how many of its own gate rounds found it moved.

type Content = Record<string, string> | null | undefined;

/** Whether a record that ran on `ranOn` holds for `now`: both are named, and every repository holds the same content. */
export function holds(ranOn: Content, now: Content): boolean {
  if (!ranOn || !now) return false;
  const repos = Object.keys(ranOn);
  return repos.length === Object.keys(now).length && repos.every((repo) => ranOn[repo] === now[repo]);
}
