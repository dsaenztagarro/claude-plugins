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
import { argsFor, runtime } from './workflow-harness.mts';

test('the committed bundle equals a fresh build of its sources', async () => {
  expect(await stale()).toEqual([]);
});

test('the bundle runs a leg with only the Workflow runtime\'s globals (wiring, not a rule)', async () => {
  const script = fs.readFileSync(target(WORKFLOW), 'utf-8');
  expect(script).toMatch(/^export const meta = \{/);
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const body = script.replace(/^export const meta/, 'const meta');
  const played = runtime(() => ({ summary: 'one step', steps: [{ agent: 'implementer', repo: 'api', step: 'add the total' }] }));
  const result = await new AsyncFunction('agent', 'parallel', 'log', 'args', body)(played.rt.agent, played.rt.parallel, played.rt.log, argsFor());
  expect(result).toEqual({ key: '12', launch: 'L1', leg: 'plan', asked: ['plan'] });
  expect(played.calls[0]!.options).toMatchObject({ label: 'plan', agentType: 'relay:planner', phase: 'Plan' });
});

test('the drive-nodes bundle runs a leg with only the Workflow runtime\'s globals (wiring, not a rule)', async () => {
  const script = fs.readFileSync(target(DRIVE_WORKFLOW), 'utf-8');
  expect(script).toMatch(/^export const meta = \{/);
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const played = runtime(() => ({}));
  const args = { launch: 'L1', leg: 'clarify', roadmap: 'acme/api#1', folder: '/d', scripts: '/s', tickets: [], known: ['acme/api#4'], points: [], epic: null, audit: null, navigate: null, raw: [{ id: 'r1', ticket: 'acme/api#4', source: 'design', what: 'x', paths: [] }] };
  const result = await new AsyncFunction('agent', 'parallel', 'log', 'args', script.replace(/^export const meta/, 'const meta'))(played.rt.agent, played.rt.parallel, played.rt.log, args);
  expect(result).toEqual({ launch: 'L1', leg: 'clarify', asked: ['clarify'] });
  expect(played.calls[0]!.options).toMatchObject({ label: 'clarify', agentType: 'relay:clarifier', phase: 'Clarify' });
});
