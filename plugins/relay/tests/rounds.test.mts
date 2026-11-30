// When a fix round may run. The record asks these rules to say whether a fix
// leg is due, and the workflow asks them to say whether a leg runs another
// round. While each side kept its own copy, every rule one learned and the
// other lacked sent a fixer the record would not have sent, or ended a run the
// record still meant to fix.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { mayFixGate, mayFixNode, progressed, stalls } from '../scripts/run/rounds.mts';

const plugin = path.resolve(import.meta.dirname, '..');

test('the gate gets a fix round only while a step is red on the change, its last round moved something, and rounds are left', () => {
  const gate = { fixable: true, rounds: 1, stalled: false };
  expect(mayFixGate(gate, 2)).toBe(true);
  expect(mayFixGate({ ...gate, fixable: false }, 2)).toBe(false);
  expect(mayFixGate({ ...gate, stalled: true }, 2)).toBe(false);
  expect(mayFixGate({ ...gate, rounds: 2 }, 2)).toBe(false);
  expect([stalls(false), stalls(true), stalls(null)]).toEqual([true, false, false]);
});

test('a node gets a fix round only while an upheld finding is open, its last round showed progress, and rounds are left', () => {
  const node = { open: 1, rounds: 1, progressed: true };
  expect(mayFixNode(node, 2)).toBe(true);
  expect(mayFixNode({ ...node, open: 0 }, 2)).toBe(false);
  expect(mayFixNode({ ...node, progressed: false }, 2)).toBe(false);
  expect(mayFixNode({ ...node, rounds: 2 }, 2)).toBe(false);
});

test('a round shows progress when its content moved and its recheck answered a fix, and a round never rechecked has not shown otherwise', () => {
  expect(progressed(true, 1)).toBe(true);
  expect(progressed(true, 0)).toBe(false);
  expect(progressed(false, 1)).toBe(false);
  expect(progressed(null, 1)).toBe(false);
  expect(progressed(false, null)).toBe(true);
});

test('only the rules module compares a run\'s rounds with its cap', () => {
  const sources = ['scripts', path.join('workflows', 'src')].flatMap((dir) => fs.readdirSync(path.join(plugin, dir), { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.mts')).map((file) => path.join(dir, file)));
  const comparing = sources.filter((file) => file !== path.join('scripts', 'run', 'rounds.mts'))
    .filter((file) => /\.rounds!?\s*[<>]|[<>]=?\s*[A-Za-z_.!]+\.rounds\b/.test(fs.readFileSync(path.join(plugin, file), 'utf-8')));
  expect(comparing).toEqual([]);
});
