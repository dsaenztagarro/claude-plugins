// A leg whose agent stops part-way, at any point. An agent can die on an API
// error or be skipped by the person watching, and the leg then stops; the
// launches that follow must finish its work from what the record holds.
// Contract: whichever agent stops, the run still reaches the end with every
// rule held: no check asked twice on the same code, no round past the cap,
// no blocking finding left without a verdict, and a proof made after the last
// fix that moved the code. Without it, each fact only the stopped workflow
// held was lost, one review finding at a time.
import { describe, expect, test } from 'vitest';
import { state } from '../scripts/run/lifecycle.mts';
import { CHECK_NODES } from '../scripts/run/model.mts';
import { view } from '../scripts/run/view.mts';
import { FINDING, run as started, type Run } from './run-fixture.mts';
import { leg, world, type Answerer } from './workflow-harness.mts';

const reviewed: Answerer = (label) => ({ findings: label.parts.agent === 'reviewer' ? [FINDING] : [], notes: [] });

/** Answers as `base`, except that the agent asked k-th, counting from 0, gives no answer. */
const stopping = (base: Answerer, k: number): Answerer => {
  let asked = 0;
  return (label, prompt) => (asked++ === k ? null : base(label, prompt));
};

/** How many agents a leg asks when none stops. */
async function agentsOf(prepare: (r: Run) => Promise<void>): Promise<number> {
  const r = started({ straight: true });
  await prepare(r);
  return (await leg(r, world(r, { check: reviewed }))).calls.length;
}

/** Launch the legs the record asks for until it asks for none; at most `limit`. */
async function converge(r: Run, limit = 8): Promise<void> {
  for (let i = 0; i < limit && view(r.record).nextLeg !== null; i++) await leg(r, world(r, { check: reviewed }));
}

function expectHeld(r: Run): void {
  const v = view(r.record);
  expect(state(r.record)).toBe('finished');
  const reported = v.findings.map((f) => `${f.node}:${f.agent}:${f.where}:${f.what}`);
  expect(new Set(reported).size).toBe(reported.length);
  expect(v.findings.filter((f) => f.open && f.verdict === undefined)).toEqual([]);
  for (const node of ['verify', ...CHECK_NODES]) expect(v.rounds(node)).toBeLessThanOrEqual(v.terms.rounds);
  // Read from the answers themselves, not the view: the proof came after the last fix, which moved the code here.
  const answers = r.record.pass().map((e) => (e.event === 'answer' ? String(e.output?.label) : ''));
  expect(answers.findLastIndex((l) => l.startsWith('check:prove:'))).toBeGreaterThan(answers.findLastIndex((l) => l.startsWith('fix:')));
}

const planned = async (r: Run) => {
  await leg(r, world(r));
};
const built = async (r: Run) => {
  await planned(r);
  await leg(r, world(r, { check: reviewed }));
};

describe('an agent that stops', () => {
  test('a leg whose agent stops at any point is finished by the launches that follow, with every rule held', async () => {
    for (const [name, prepare] of [['build', planned], ['fix', built]] as const) {
      const agents = await agentsOf(prepare);
      expect(agents, `${name} asks agents`).toBeGreaterThan(2);
      for (let k = 0; k < agents; k++) {
        const r = started({ straight: true });
        await prepare(r);
        const cut = await leg(r, stopping(world(r, { check: reviewed }), k));
        expect(cut.result.stopped, `${name} leg, agent ${k}`).toBeDefined();
        await converge(r);
        expectHeld(r);
      }
    }
  }, 120_000);
});
