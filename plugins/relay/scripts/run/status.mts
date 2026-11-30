// What a run posts on its ticket when it closes: the measure two pipelines
// are compared on. Its legs with their wall-clock, the fix rounds each node
// took, and what became of every finding raised.
import { CHECK_NODES } from './model.mts';
import type { RunRecord } from './record.mts';
import { view } from './view.mts';

function duration(from: string, to: string | null): string {
  if (to === null) return 'not ingested';
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function status(record: RunRecord): string {
  const v = view(record);
  const legs = v.launches.map((l) => `| ${l.leg} | ${l.id} | ${l.started === null ? 'not started' : duration(l.started, l.ingested)} |`);
  const rounds = ['verify', ...CHECK_NODES].map((node) => `${node} ${v.rounds(node)}`).join(', ');
  const outcome = (f: (typeof v.findings)[number]) =>
    f.dismissed !== undefined ? 'dismissed' : f.verdict === 'refuted' ? 'refuted' : f.open ? 'open' : 'fixed';
  const count = (which: string) => v.findings.filter((f) => outcome(f) === which).length;
  return [
    `### relay run ${record.key}: ${v.state}`,
    '',
    '| leg | launch | wall-clock |',
    '|---|---|---|',
    ...(legs.length ? legs : ['| none | | |']),
    '',
    `Fix rounds: ${rounds}.`,
    `Findings: ${v.findings.length} raised: ${['fixed', 'refuted', 'dismissed', 'open'].map((w) => `${count(w)} ${w}`).join(', ')}.`,
  ].join('\n');
}
