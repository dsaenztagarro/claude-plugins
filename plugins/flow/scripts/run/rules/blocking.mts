// Which findings block the work: high or medium severity. A low one is a note
// for the pull request. A blocking finding is the fix rounds' to fix as its
// check reported it, unless the check marked it as a question no fix can
// answer without a decision, which waits for one. The workflow is bundled
// from it, so it imports nothing.

/** The severities a fixer takes. */
export const BLOCKING: readonly string[] = ['high', 'medium'];

interface Judged { open: boolean; severity: string; question?: string; decision?: string }

export const blocking = (f: { severity: string }): boolean => BLOCKING.includes(f.severity);

/** Open, and a question its check asked that no decision has answered yet. */
export const asks = (f: Judged): boolean => f.open && f.question !== undefined && f.decision === undefined;

/** Open, blocking, and no question waiting for a decision. */
export const fixable = (f: Judged): boolean => f.open && blocking(f) && !asks(f);
