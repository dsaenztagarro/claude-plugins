// The answer contract: one JSON Schema per label kind, which the workflow
// hands each agent and ingest holds each answer to, and the one statement of
// the type its readers use, derived from it. Two copies of an answer's shape,
// one per end, drift until an answer the agent was asked for is refused, or
// one it was not asked for is recorded; a reader that takes an answer untyped
// keeps reading a field the schema renamed until a run meets it.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { SCHEMAS, SENTENCE, conforms } from '../scripts/run/answer-contract.mts';
import { MAX_NOTES } from '../scripts/run/model.mts';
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
  expect(source).toMatch(/answerIn\(e, SCHEMAS\[label\.kind\]\)/);
  expect(source).not.toMatch(/typeof out\b|Array\.isArray\(out/);
});

test('a sentence a person reads has its length, and the notes their cap, in the schema the agent answers in', () => {
  const envelope = { label: 'check:judge:judge:all:1', launch: 'a1', outcome: 'ran' };
  const note = { where: 'a.rb:1', what: 'a note' };
  expect(conforms(SCHEMAS.check, { ...envelope, notes: Array(MAX_NOTES).fill(note) })).toBeNull();
  expect(conforms(SCHEMAS.check, { ...envelope, notes: Array(MAX_NOTES + 1).fill(note) })).toBe(`notes holds more than ${MAX_NOTES}`);
  expect(conforms(SCHEMAS.check, { ...envelope, findings: [{ severity: 'high', where: 'a.rb:1', what: 'x'.repeat(SENTENCE + 1) }] })).toBe(`findings[0].what is longer than ${SENTENCE} characters`);
  expect(conforms(SCHEMAS.plan, { label: 'plan:1', launch: 'a1', summary: 'x'.repeat(SENTENCE + 1), text: 'the plan' })).toBe(`summary is longer than ${SENTENCE} characters`);
});

test('no reader of an answer reads it untyped', () => {
  const plugin = path.resolve(import.meta.dirname, '..');
  const sources = ['scripts', path.join('workflows', 'src')].flatMap((dir) => fs.readdirSync(path.join(plugin, dir), { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.mts')).map((file) => path.join(dir, file)));
  const code = (file: string) => fs.readFileSync(path.join(plugin, file), 'utf-8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const contract = path.join('scripts', 'run', 'answer-contract.mts');
  // An answer event's output is read by the contract alone, which holds it to its kind's schema and hands it on in the type derived from it.
  expect(sources.filter((file) => file !== contract && /\.output\b/.test(code(file)))).toEqual([]);
  // A module that takes an answer, by its type or from its reader, types nothing `any` and casts nothing to a shape written in place.
  const readers = sources.filter((file) => /from '[./]+(?:scripts\/run\/)?(?:answer-contract|drive-contract)\.mts'|from '[./]+(?:workflows\/src\/)?(?:flow|args)\.mts'/.test(code(file)));
  expect(readers).toEqual(expect.arrayContaining([path.join('scripts', 'run', 'view.mts'), path.join('workflows', 'src', 'flow.mts'), path.join('scripts', 'run', 'drive-design.mts')]));
  expect(readers.filter((file) => /(?:[:<|,]\s*|\bas\s+)any\b|\bas\s+\{/.test(code(file)))).toEqual([]);
});
