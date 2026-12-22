// The answer contract: one JSON Schema per label kind, which the workflow
// hands each agent and ingest holds each answer to. Two copies of an answer's
// shape, one per end, drift until an answer the agent was asked for is
// refused, or one it was not asked for is recorded.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { SCHEMAS, conforms } from '../scripts/run/answer-contract.mts';
import { LABEL_PARTS } from '../scripts/run/labels.mts';

test('every label of a run has one answer shape in the contract', () => {
  expect(Object.keys(SCHEMAS).sort()).toEqual(Object.keys(LABEL_PARTS).sort());
});

test('every answer carries the label and the launch it was asked for', () => {
  for (const schema of Object.values(SCHEMAS)) expect(schema).toMatchObject({ type: 'object', required: expect.arrayContaining(['label', 'launch']) });
});

test('the contract is plain JSON a workflow can hand an agent as its schema', () => {
  expect(JSON.parse(JSON.stringify(SCHEMAS))).toEqual(SCHEMAS);
});

test('an answer that breaks its shape is told where, in words', () => {
  const check = SCHEMAS.check;
  const envelope = { label: 'check:judge:judge:all', launch: 'a1', outcome: 'ran' };
  expect(conforms(check, { ...envelope, findings: [] })).toBeNull();
  expect(conforms(check, { ...envelope, findings: {} })).toBe('findings is not a list');
  expect(conforms(check, { ...envelope, findings: [{ severity: 'low', where: 'a.rb:1' }] })).toBe('findings[0].what is missing');
  expect(conforms(check, { launch: 'a1' })).toBe('label is missing');
  expect(conforms(check, [])).toBe('the answer is not an object');
});

test('the record reads an answer\'s shape from the contract alone', () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'scripts', 'run', 'view.mts'), 'utf-8');
  expect(source).toMatch(/conforms\(SCHEMAS\[label\.kind\], e\.output\)/);
  expect(source).not.toMatch(/typeof out\b|Array\.isArray\(out/);
});
