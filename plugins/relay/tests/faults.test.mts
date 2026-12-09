// A start whose agent stops part-way, at any point. An agent can die on an
// API error or be skipped by the person watching, and the start then ends;
// the starts that follow must finish its work from what the record holds.
// Contract: whichever agent stops, the run still reaches the end with every
// rule held: no agent that answered asked again, no round past the cap, no
// blocking finding left without a verdict, and a proof made after the last
// fix that moved the code. Without it, each fact only the stopped workflow
// held was lost, one review finding at a time.
import { describe, expect, test } from 'vitest';
import { state } from '../scripts/run/lifecycle.mts';
import { CHECK_NODES } from '../scripts/run/model.mts';
import { view } from '../scripts/run/view.mts';
import { FINDING, run as started, type Run } from './run-fixture.mts';
import { startRun, world, type Answerer } from './workflow-harness.mts';

const reviewed: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' ? [FINDING] : [], notes: [] });

/** Answers as `base`, except that the agent asked k-th, counting from 0, gives no answer. */
const stopping = (base: Answerer, k: number): Answerer => {
  let asked = 0;
  return (label, prompt) => (asked++ === k ? null : base(label, prompt));
};

/** Start the run again until its flow runs to its end; at most `limit` starts. */
async function converge(r: Run, limit = 8): Promise<void> {
  for (let i = 0; i < limit && !view(r.record).progress.done; i++) await startRun(r, world(r, { check: reviewed }));
}

function expectHeld(r: Run): void {
  const v = view(r.record);
  expect(state(r.record)).toBe('finished');
  const reported = v.findings.map((f) => `${f.node}:${f.agent}:${f.where}:${f.what}`);
  expect(new Set(reported).size).toBe(reported.length);
  expect(v.findings.filter((f) => f.open && f.verdict === undefined)).toEqual([]);
  for (const node of ['verify', ...CHECK_NODES]) expect(v.rounds(node)).toBeLessThanOrEqual(v.terms.rounds);
  const answers = r.record.pass().flatMap((e) => (e.event === 'answer' ? [String(e.output?.label)] : []));
  expect(new Set(answers).size, 'no agent that answered was asked again').toBe(answers.length);
  // Read from the answers themselves, not the view: the proof came after the last fix, which moved the code here.
  expect(answers.findLastIndex((l) => l.startsWith('check:prove:'))).toBeGreaterThan(answers.findLastIndex((l) => l.startsWith('fix:')));
}

describe('an agent that stops', () => {
  test('a start whose agent stops at any point is finished by the starts that follow, with every rule held', async () => {
    const whole = started({ straight: true });
    const agents = (await startRun(whole, world(whole, { check: reviewed }))).calls.length;
    expect(agents).toBeGreaterThan(10);
    for (let k = 0; k < agents; k++) {
      const r = started({ straight: true });
      const cut = await startRun(r, stopping(world(r, { check: reviewed }), k));
      expect(cut.result.done, `agent ${k}`).toBe(false);
      await converge(r);
      expectHeld(r);
    }
  }, 240_000);
});
