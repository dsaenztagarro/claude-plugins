// The drive-nodes workflow: one leg of a drive, run as code from the arguments
// the drive printed. Contract: it asks only the agents the drive contract names,
// each with its kind's schema and the label and launch pinned, and refuses
// arguments the drive did not print. Without it, an agent could be dispatched
// that no file defines, or a leg run on arguments nobody drew.
import { expect, test } from 'vitest';
import { DRIVE_SCHEMAS, parseDriveLabel } from '../scripts/run/drive-contract.mts';
import { run } from '../workflows/src/drive-legs.mts';
import { driveLegs as legs, runtime } from './workflow-harness.mts';

test('each leg asks its agents with the kind\'s schema, the label and the launch pinned', async () => {
  const played = runtime(() => ({}));
  const result = await run(legs.decide, played.rt);
  expect(result).toEqual({ launch: 'L1', leg: 'decide', asked: ['decide:D1', 'decide:D2'] });
  for (const call of played.calls) {
    expect(parseDriveLabel(call.label)).toMatchObject({ kind: 'decide' });
    expect(call.options).toMatchObject({ agentType: 'relay:decider', phase: 'Decide' });
    const schema = call.options.schema as any;
    expect(schema.properties.label).toEqual({ type: 'string', const: call.label });
    expect(schema.properties.launch).toEqual({ type: 'string', const: 'L1' });
    expect(schema.required).toEqual(DRIVE_SCHEMAS.decide.type === 'object' ? DRIVE_SCHEMAS.decide.required : []);
  }
  expect((await run(legs.design, runtime(() => ({})).rt)).asked).toEqual(['design:acme/api#4', 'design:acme/api#5']);
  expect((await run(legs.review, runtime(() => ({})).rt)).asked).toEqual(['review:acme/api#2']);
  const audit = runtime(() => ({}));
  expect((await run(legs.audit, audit.rt)).asked).toEqual(['audit:acme/api#2']);
  expect(audit.calls[0]!.options).toMatchObject({ agentType: 'relay:verification-auditor', phase: 'Audit' });
  const navigate = runtime(() => ({}));
  expect((await run(legs.navigate, navigate.rt)).asked).toEqual(['navigate:acme/api#2']);
  expect(navigate.calls[0]!.options).toMatchObject({ agentType: 'relay:navigator', phase: 'Navigate' });
});

test('a leg whose agent gives no answer stops, and arguments the drive did not print are refused', async () => {
  const silent = await run(legs.clarify, runtime(() => null).rt);
  expect(silent.stopped).toMatch(/clarify gave no answer/);
  await expect(run({ ...legs.clarify, extra: 1 }, runtime(() => ({})).rt)).rejects.toThrow(/unknown extra/);
  await expect(run({ ...legs.decide, points: [] }, runtime(() => ({})).rt)).rejects.toThrow(/not as the record prints points/);
  await expect(run({ ...legs.audit, audit: null }, runtime(() => ({})).rt)).rejects.toThrow(/not as the record prints audit/);
  await expect(run(null, runtime(() => ({})).rt)).rejects.toThrow(/given none/);
});
