// The drive-nodes workflow: the drive's agents run from the top over what the
// drive hands a start and the answers its launch already holds. Contract: it
// asks only the agents the drive contract names, each with its kind's schema
// and the label and launch pinned, asks no agent its launch already holds an
// answer of, and ends where an agent answers nothing. Without it, an agent
// could be dispatched that no file defines, or asked twice when a start that
// stopped is started again.
import { expect, test } from 'vitest';
import { DRIVE_SCHEMAS, parseDriveLabel } from '../scripts/run/drive-contract.mts';
import { startDrive } from '../workflows/src/drive-flow.mts';
import { decide } from '../scripts/guard.mts';
import { ROADMAP, SESSION, beginDrive, call } from './drive-fixture.mts';
import { driveInputs as inputs, runtime } from './workflow-harness.mts';

test('each kind of agent is asked with the kind\'s schema, the label and the launch pinned', async () => {
  const played = runtime(() => ({}));
  const result = await startDrive(inputs.decide, played.rt);
  expect(result).toEqual({ launch: 'L1', asked: ['decide:D1', 'decide:D2'], done: true, next: [] });
  for (const c of played.calls) {
    expect(parseDriveLabel(c.label)).toMatchObject({ kind: 'decide' });
    expect(c.options).toMatchObject({ agentType: 'relay:decider', phase: 'Decide' });
    const schema = c.options.schema as any;
    expect(schema.properties.label).toEqual({ type: 'string', const: c.label });
    expect(schema.properties.launch).toEqual({ type: 'string', const: 'L1' });
    expect(schema.required).toEqual(DRIVE_SCHEMAS.decide.type === 'object' ? DRIVE_SCHEMAS.decide.required : []);
  }
  expect((await startDrive(inputs.design, runtime(() => ({})).rt)).asked).toEqual(['design:acme/api#4', 'design:acme/api#5']);
  expect((await startDrive(inputs.review, runtime(() => ({})).rt)).asked).toEqual(['review:acme/api#2']);
  const audit = runtime(() => ({}));
  expect((await startDrive(inputs.audit, audit.rt)).asked).toEqual(['audit:acme/api#2']);
  expect(audit.calls[0]!.options).toMatchObject({ agentType: 'relay:verification-auditor', phase: 'Audit' });
  const navigate = runtime(() => ({}));
  expect((await startDrive(inputs.navigate, navigate.rt)).asked).toEqual(['navigate:acme/api#2']);
  expect(navigate.calls[0]!.options).toMatchObject({ agentType: 'relay:navigator', phase: 'Navigate' });
});

test('an agent that answers nothing ends the start, and arguments missing or malformed are refused', async () => {
  const silent = await startDrive(inputs.clarify, runtime(() => null).rt);
  expect(silent).toMatchObject({ done: false, next: ['clarify'] });
  await expect(startDrive({ ...inputs.decide, points: [{ id: 'D1' }] }, runtime(() => ({})).rt)).rejects.toThrow(/not as the record prints points/);
  await expect(startDrive({ ...inputs.audit, audit: { epic: 'x' } }, runtime(() => ({})).rt)).rejects.toThrow(/not as the record prints audit/);
  const { handed: _, ...missing } = inputs.design;
  await expect(startDrive(missing, runtime(() => ({})).rt)).rejects.toThrow(/missing handed/);
  await expect(startDrive(null, runtime(() => ({})).rt)).rejects.toThrow(/given none/);
});

test('a drive\'s workflow runs from the top over the answers its record holds', async () => {
  const two = { epics: [{ id: 'acme/api#2', tickets: [{ id: 'acme/api#4', body: 'a ticket nobody designed' }, { id: 'acme/api#5', body: 'another one' }] }] };
  const b = await beginDrive(two);
  const printed = JSON.parse((await call(['args', ROADMAP], b.s.session, b.deps)).out);
  const designer = (ticket: string) => ({ kind: 'story', decisions: ['x'], repositories: ['acme/api'], acceptance: ['it totals'], cause: '', live: [], open: [], label: `design:${ticket}`, launch: printed.launch });
  const first = runtime(() => null);
  first.rt.agent = async (_prompt, options) => {
    if (options.label === 'design:acme/api#5') return null;
    const answer = designer(options.label.split(':').slice(1).join(':'));
    decide({ hook_event_name: 'PostToolUse', tool_name: 'StructuredOutput', session_id: SESSION, cwd: b.s.session, agent_id: 'a', agent_type: options.agentType, tool_input: answer });
    return answer;
  };
  expect(await startDrive(printed, first.rt)).toMatchObject({ done: false, next: ['design:acme/api#5'] });

  const again = JSON.parse((await call(['args', ROADMAP], b.s.session, b.deps)).out);
  expect(again.launch).toBe(printed.launch);
  expect(again.handed).toEqual([{ label: 'design:acme/api#4' }]);
  const second = runtime(() => ({}));
  expect(await startDrive(again, second.rt)).toMatchObject({ done: true, asked: ['design:acme/api#5'] });
});
