// The decision rule: what a decider's answer needs to stand, what a point
// carries, and which tickets a point is attached to.
// Contract: a decision with no rationale or no source is no decision, a refused
// point blocks only the tickets it names, and a point names the code and the
// decision-record theme it touches so a later look across the epic can count
// them. Without it a drive builds on a guess nobody can trace to a reason.
import { describe, expect, test } from 'vitest';
import { attachProblems, pointProblems, standing } from '../scripts/run/rules/decision.mts';

const decided = { decision: 'keep the cap', rationale: 'the record already refuses a second round', sources: ['docs/adr/workflow-runs.md:40'] };

describe('a decision', () => {
  test('a decision stands only with a rationale and a source', () => {
    expect(standing(decided)).toBeNull();
    expect(standing({ ...decided, sources: ['https://example.test/spec', 'docs/adr/workflow-runs.md', 'a.rb:3-9'] })).toBeNull();
    expect(standing({ ...decided, sources: [] })).toMatch(/no source/);
    expect(standing({ ...decided, rationale: '  ' })).toMatch(/no rationale/);
    expect(standing({ ...decided, decision: '' })).toMatch(/states no decision/);
    expect(standing({ ...decided, sources: ['it is obvious'] })).toMatch(/not a source/);
    expect(standing({ ...decided, sources: ['http://example.test/spec'] })).toMatch(/not a source/);
  });
});

describe('a point', () => {
  const known = new Set(['acme/api#4', 'acme/api#5']);
  const point = { question: 'which cap?', tickets: ['acme/api#4'], paths: ['scripts/run/lifecycle.mts:12'], theme: 'workflow-runs.md' };

  test('a point names the paths and the decision-record theme it touches', () => {
    expect(pointProblems(point, known)).toEqual([]);
    expect(pointProblems({ ...point, paths: [], theme: 'none' }, known)).toEqual([]);
    expect(pointProblems({ ...point, paths: ['scripts/run/lifecycle.mts'] }, known)).toEqual([expect.stringMatching(/path:line/)]);
    expect(pointProblems({ ...point, theme: 'the rounds' }, known)).toEqual([expect.stringMatching(/theme/)]);
    expect(pointProblems({ ...point, theme: 'docs/adr/workflow-runs.md' }, known)).toEqual([expect.stringMatching(/theme/)]);
    expect(pointProblems({ ...point, theme: undefined }, known)).toEqual([expect.stringMatching(/theme/)]);
    expect(pointProblems({ ...point, tickets: [] }, known)).toEqual([expect.stringMatching(/no ticket/)]);
    expect(pointProblems({ ...point, tickets: ['acme/api#9'] }, known)).toEqual([expect.stringMatching(/acme\/api#9 is no ticket of this drive/)]);
  });
});

describe('gathering points', () => {
  const raw = [{ id: 'r1', ticket: 'acme/api#4' }, { id: 'r2', ticket: 'acme/api#5' }, { id: 'r3', ticket: 'acme/api#5' }];

  test('the clarifier attaches one point to every ticket it affects', () => {
    const merged = [{ from: ['r1', 'r2'], tickets: ['acme/api#4', 'acme/api#5'] }, { from: ['r3'], tickets: ['acme/api#5'] }];
    expect(attachProblems(raw, merged)).toEqual([]);
    expect(attachProblems(raw, [{ from: ['r1', 'r2'], tickets: ['acme/api#4'] }, merged[1]!])).toEqual([expect.stringMatching(/r2 .*acme\/api#5.*not attached/)]);
    expect(attachProblems(raw, [merged[0]!])).toEqual([expect.stringMatching(/r3 .*no point/)]);
    expect(attachProblems(raw, [...merged, { from: ['r3'], tickets: ['acme/api#5'] }])).toEqual([expect.stringMatching(/r3 .*more than one point/)]);
    expect(attachProblems(raw, [...merged, { from: ['r9'], tickets: ['acme/api#5'] }])).toEqual([expect.stringMatching(/r9 .*no raw point/)]);
  });
});
