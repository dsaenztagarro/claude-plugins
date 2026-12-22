// Findings as the pull request and the developer read them. Where each one
// stands is the pass's view; this module reads it and writes it out.
import { ALL_REPOSITORIES } from './model.mts';
import type { RunRecord } from './record.mts';
import { view, type Finding } from './view.mts';

export type { Finding };

export const findings = (record: RunRecord): Finding[] => view(record).findings;
export const open = (record: RunRecord, node?: string): Finding[] => view(record).open(node);
export const fixable = (record: RunRecord, node?: string): Finding[] => view(record).fixable(node);

export const line = (f: Finding) =>
  `- ${f.id} [${f.severity}] ${f.node}: ${f.where}: ${f.what}`
  + `${f.dismissed === undefined ? '' : ` — dismissed: ${f.dismissed}`}${f.question === undefined ? '' : ` — needs design: ${f.question}`}${f.decision === undefined ? '' : ` — decided: ${f.decision}`}`;

/** The pull request's Still open: the open findings, then the dismissed ones with their reason, then what was not checked. */
export function stillOpen(record: RunRecord): string {
  const v = view(record);
  const lines = [
    ...[...v.open(), ...v.findings.filter((f) => f.dismissed !== undefined)].map(line),
    ...v.live.environment.map((e) => `- ${e.line.id} [live] ${e.line.title}: red by its environment, no fixer is sent: ${e.fault.detail}`),
    ...v.live.openPoints.map((point) => `- open point: ${point}`),
    ...v.progress.notRun.map((n) => `- ${n.node}: ${n.agent}${n.repo === ALL_REPOSITORIES ? '' : ` in ${n.repo}`} did not run: ${n.why}`),
    ...(v.proofHalt ? [`- proof: not taken again, since the prover moved the content ${v.proofHalt.times} times, last by ${v.proofHalt.files.join(', ') || 'files the gate found unchanged'}: no proof holds for the content published; make the repository ignore what the checks write, then build again`] : []),
  ];
  return lines.length ? lines.join('\n') : 'No finding is open.';
}

export const notes = (record: RunRecord) => view(record).noteFindings.map((n) => `- ${n.node}: ${n.where}: ${n.what}`);
