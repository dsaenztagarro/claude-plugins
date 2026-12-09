// What a run posts on its ticket when it closes: the measure two pipelines
// are compared on. Its legs with their wall-clock, the fix rounds each node
// took and why a loop stopped with something open, and what became of every
// finding raised.
import { CHECK_NODES } from './model.mts';
import type { RunRecord } from './record.mts';
import { GATE_LOOP } from './rules/rounds.mts';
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
  const loops = [GATE_LOOP, ...CHECK_NODES.filter((node) => node !== 'live' || v.live.lines.length > 0)];
  const rounds = loops.map((loop) => `${loop} ${v.rounds(loop)}`).join(', ');
  const why = { limit: 'its rounds spent', 'no-progress': 'its last round showed no progress' } as const;
  const stopped = loops.flatMap((loop) => {
    const stop = v.stop(loop);
    return stop ? [`${loop}, ${why[stop]}`] : [];
  });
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
    ...v.unchanged.map((repo) => `No change in ${repo}.`),
    `Fix rounds: ${rounds}.`,
    ...(stopped.length ? [`Stopped with something open: ${stopped.join('; ')}.`] : []),
    `Findings: ${v.findings.length} raised: ${['fixed', 'refuted', 'dismissed', 'open'].map((w) => `${count(w)} ${w}`).join(', ')}.`,
  ].join('\n');
}
