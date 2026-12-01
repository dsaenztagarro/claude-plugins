// When the proof is taken again: a fix round moved the code after the prover
// was last asked, so the pull request would publish a HEAD nobody proved.
//
// Each side passes the fix rounds it knows moved the code. The record passes
// those the first gate round after them found moved; the workflow those of
// its own launch whose gate said they moved, with the prover asked before the
// launch, since a fix leg starts only once the build leg's proof answered.

/** Positions are on the caller's own timeline; `askedAt` is null when the prover was never asked. */
export const proofStale = (askedAt: number | null, movedAt: Iterable<number>): boolean =>
  askedAt !== null && [...movedAt].some((at) => at > askedAt);
