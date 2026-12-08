// What a proof stands on: the content it ran on, by repository. A gate round,
// a live line's run and a check's answer each name it, and every judgement
// about whether one still holds compares two contents:
//
//   moved   a gate round's content is not the round before's
//   stale   the prover answered on content the gate no longer runs on, so the
//           pull request would publish content nobody proved
//   holds   a live line's run was on the content the gate last ran on
//
// The record passes content ids. The workflow reads no file, so it names the
// content by how many of its own gate rounds found it moved.

/** Whether two contents, by repository, are the same. */
export const sameContent = (a: Record<string, string>, b: Record<string, string>): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((repo) => a[repo] === b[repo]);

/** Whether the proof is taken again; `provedOn` is null when the prover was never asked, `gatedOn` when no gate round ran. */
export const proofStale = (provedOn: Record<string, string> | null, gatedOn: Record<string, string> | null): boolean =>
  provedOn !== null && gatedOn !== null && !sameContent(provedOn, gatedOn);
