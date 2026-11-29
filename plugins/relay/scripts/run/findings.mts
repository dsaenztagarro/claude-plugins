// What the record says about findings: each one's id, where it stands, and
// which a fixer may take. A finding is open until a recheck answers it fixed,
// the verifier refutes it with the code that refutes it, or the developer
// dismisses it. Only one the verifier upheld reaches a fixer.
import type { RunRecord } from './record.mts';

/** A path and a line: a name with an extension, or a path with a folder, never a time, a port or a URL. */
export const LOCATION = /(?<![\w/:.-])\/?(?:(?:[\w.-]+\/)+[\w.-]+|[\w-]+(?:\.[\w-]+)*\.[A-Za-z]\w*):\d+/;

export interface Finding {
  id: string; node: string; agent: string; repo: string; severity: string; where: string; what: string;
  open: boolean;
  /** The verifier's answer, when it gave one. */
  verdict?: 'holds' | 'refuted' | 'needs-design';
  question?: string;
  dismissed?: string;
}

export function findings(record: RunRecord): Finding[] {
  const verdicts = new Map(record.of('verdict').map((e) => [e.id as string, e]));
  const fixed = new Set(record.of('recheck').filter((e) => e.status === 'fixed').map((e) => e.id as string));
  const dismissed = new Map(record.of('dismissed').map((e) => [e.id as string, e.why as string]));
  return record.of('finding').map((e) => {
    const verdict = verdicts.get(e.id);
    const open = !fixed.has(e.id) && !dismissed.has(e.id) && verdict?.verdict !== 'refuted';
    return {
      id: e.id, node: e.node, agent: e.agent, repo: e.repo, severity: e.severity, where: e.where, what: e.what, open,
      ...(verdict ? { verdict: verdict.verdict } : {}),
      ...(open && verdict?.verdict === 'needs-design' ? { question: verdict.question as string } : {}),
      ...(dismissed.has(e.id) ? { dismissed: dismissed.get(e.id) } : {}),
    };
  });
}

export const open = (record: RunRecord, node?: string) =>
  findings(record).filter((f) => f.open && (node === undefined || f.node === node));

/** The open findings a fixer may take: the verifier upheld each, and none is a question for the developer. */
export const fixable = (record: RunRecord, node?: string) => open(record, node).filter((f) => f.verdict === 'holds');

export const rounds = (record: RunRecord, node: string) => record.of('fix-round').filter((e) => e.node === node).length;

/** Whether the node's last fix round fixed any of its findings; true before its first. */
export function progressed(record: RunRecord, node: string): boolean {
  const pass = record.pass();
  const last = pass.findLastIndex((e) => e.event === 'fix-round' && e.node === node);
  if (last < 0) return true;
  const ids = new Set(record.of('finding').filter((e) => e.node === node).map((e) => e.id));
  return pass.slice(last).some((e) => e.event === 'recheck' && e.status === 'fixed' && ids.has(e.id));
}

/** The nodes with a finding to fix, a round left, and a last round that fixed something. */
export const nodesToFix = (record: RunRecord) =>
  [...new Set(fixable(record).map((f) => f.node))].filter((node) => rounds(record, node) < record.terms.rounds && progressed(record, node));

export const line = (f: Finding) =>
  `- ${f.id} [${f.severity}] ${f.node}: ${f.where}: ${f.what}`
  + `${f.dismissed === undefined ? '' : ` — dismissed: ${f.dismissed}`}${f.question === undefined ? '' : ` — needs design: ${f.question}`}`;

/** The pull request's Still open: the open findings, then the dismissed ones with their reason. */
export function stillOpen(record: RunRecord): string {
  const lines = [...open(record), ...findings(record).filter((f) => f.dismissed !== undefined)].map(line);
  return lines.length ? lines.join('\n') : 'No finding is open.';
}

export const notes = (record: RunRecord) => record.of('note-finding').map((e) => `- ${e.node}: ${e.where}: ${e.what}`);
