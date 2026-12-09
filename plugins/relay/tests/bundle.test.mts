// The committed workflow script. A Workflow script cannot import, so the one
// relay ships is a bundle of its sources, and the sources are what the tests
// hold to the rules. A bundle edited by hand, or left behind by a change to
// the sources, would run an order no test covers, so it must equal a fresh
// build, and run with nothing but the globals the Workflow runtime gives it.
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { stale, target } from '../dev/build.mts';
import { DRIVE_WORKFLOW } from '../scripts/run/drive-contract.mts';
import { WORKFLOW } from '../scripts/run/model.mts';
import { driveInputs, inputFor, runtime } from './workflow-harness.mts';

test('the committed bundle equals a fresh build of its sources', async () => {
  expect(await stale()).toEqual([]);
});

test('the bundle runs the flow with only the Workflow runtime\'s globals (wiring, not a rule)', async () => {
  const script = fs.readFileSync(target(WORKFLOW), 'utf-8');
  expect(script).toMatch(/^export const meta = \{/);
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const body = script.replace(/^export const meta/, 'const meta');
  const played = runtime(() => ({ summary: 'one step', steps: [{ agent: 'implementer', repo: 'api', step: 'add the total' }] }));
  const result = await new AsyncFunction('agent', 'parallel', 'log', 'args', body)(played.rt.agent, played.rt.parallel, played.rt.log, inputFor({ straight: false }));
  expect(result).toEqual({ key: '12', launch: 'L1', asked: ['plan:1'], done: false, next: [], read: [], wait: 'plan' });
  expect(played.calls[0]!.options).toMatchObject({ label: 'plan:1', agentType: 'relay:planner', phase: 'Plan' });
});

test('the drive-nodes bundle runs the drive\'s flow with only the Workflow runtime\'s globals (wiring, not a rule)', async () => {
  const script = fs.readFileSync(target(DRIVE_WORKFLOW), 'utf-8');
  expect(script).toMatch(/^export const meta = \{/);
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const played = runtime(() => ({}));
  const result = await new AsyncFunction('agent', 'parallel', 'log', 'args', script.replace(/^export const meta/, 'const meta'))(played.rt.agent, played.rt.parallel, played.rt.log, driveInputs.clarify);
  expect(result).toEqual({ launch: 'L1', asked: ['clarify'], done: true, next: [] });
  expect(played.calls[0]!.options).toMatchObject({ label: 'clarify', agentType: 'relay:clarifier', phase: 'Clarify' });
});
