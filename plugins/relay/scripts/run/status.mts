// What a run posts on its ticket when it closes: the measure two pipelines
// are compared on. Each node's wall-clock, the fix rounds each node took and
// why a loop stopped with something open, and what became of every finding
// raised.
import { CHECK_NODES } from './model.mts';
import type { RunRecord } from './record.mts';
import { GATE_LOOP } from './rules/rounds.mts';
import { view } from './view.mts';

function duration(total: number): string {
  const minutes = Math.floor(total / 60);
  return minutes ? `${minutes}m ${total % 60}s` : `${total}s`;
}

export function status(record: RunRecord): string {
  const v = view(record);
  const nodes = v.wallClock.map((n) => `| ${n.node} | ${duration(n.seconds)} |`);
  const loops = [GATE_LOOP, ...CHECK_NODES.filter((node) => node !== 'live' || v.live.lines.length > 0)];
  const rounds = loops.map((loop) => `${loop} ${v.rounds(loop)}`).join(', ');
  const why = { limit: 'its rounds spent', 'no-progress': 'its last round showed no progress' } as const;
  const stopped = loops.flatMap((loop) => {
    const stop = v.stop(loop);
    return stop ? [`${loop}, ${why[stop]}`] : [];
  });
  const outcome = (f: (typeof v.findings)[number]) =>
    f.dismissed !== undefined ? 'dismissed' : f.open ? 'open' : 'fixed';
  const count = (which: string) => v.findings.filter((f) => outcome(f) === which).length;
  return [
    `### relay run ${record.key}: ${v.state}`,
    '',
    '| node | wall-clock |',
    '|---|---|',
    ...(nodes.length ? nodes : ['| none | |']),
    '',
    ...v.unchanged.map((repo) => `No change in ${repo}.`),
    `Fix rounds: ${rounds}.`,
    ...(stopped.length ? [`Stopped with something open: ${stopped.join('; ')}.`] : []),
    ...(v.progress.notRun.length ? [`Not run: ${v.progress.notRun.map((n) => `${n.node} ${n.agent}`).join(', ')}.`] : []),
    ...(v.proofHalt ? [`The proof was not taken again: the prover moved the content ${v.proofHalt.times} times.`] : []),
    `Findings: ${v.findings.length} raised: ${['fixed', 'dismissed', 'open'].map((w) => `${count(w)} ${w}`).join(', ')}.`,
  ].join('\n');
}
