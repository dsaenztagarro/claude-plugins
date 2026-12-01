// Which findings block the work: high or medium severity. A low one is a note
// for the pull request. A blocking finding awaits the verifier's verdict, and
// once upheld it is the fix rounds' to fix. The workflow is bundled from it,
// so it imports nothing.

/** The severities a fixer takes. */
export const BLOCKING: readonly string[] = ['high', 'medium'];

interface Judged { open: boolean; verdict?: string; severity: string }

export const blocking = (f: { severity: string }): boolean => BLOCKING.includes(f.severity);

/** Open, blocking, and upheld by the verifier: a finding the verifier sent back as a question for the developer is not. */
export const fixable = (f: Judged): boolean => f.open && f.verdict === 'holds' && blocking(f);

/** Open, blocking, and not yet answered by the verifier. */
export const awaitsVerdict = (f: Judged): boolean => f.open && f.verdict === undefined && blocking(f);
