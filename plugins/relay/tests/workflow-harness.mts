// The Workflow runtime, played by the tests: each agent answers from a script
// of the test's own, and, when a run is given, its answer goes through the
// hook into the record exactly as Claude Code hands it over, so ingest reads
// what a real launch would have left.
import { round } from '../scripts/gate.mts';
import { decide } from '../scripts/guard.mts';
import { args } from '../scripts/run/lifecycle.mts';
import { PLUGIN, WORKFLOW } from '../scripts/run/model.mts';
import { parseLabel, type Label } from '../scripts/run/labels.mts';
import { RunRecord } from '../scripts/run/record.mts';
import { notNeeded, triageOf } from '../scripts/run/rules/triage.mts';
import { NO_ROUND } from '../scripts/run/rules/rounds.mts';
import type { Args } from '../workflows/src/args.mts';
import { run as conduct, type Result } from '../workflows/src/legs.mts';
import { run as conductDrive } from '../workflows/src/drive-legs.mts';
import type { AgentOptions, Runtime } from '../workflows/src/runtime.mts';
import { STEP, take, write, type Run } from './run-fixture.mts';

export type Answerer = (label: Label, prompt: string) => Record<string, unknown> | null;

export interface Call { label: string; prompt: string; options: AgentOptions }

export const SESSION = 'session-1';

/** The hook, as Claude Code calls it; the run's record is read again after it, as the next command would. */
export function hook(r: Run, event: Record<string, unknown>) {
  const decision = decide({ session_id: SESSION, cwd: r.record.folder, ...event });
  r.record = new RunRecord(r.record.folder);
  return decision;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A runtime whose agents answer from `answerer`; `timeline` holds each agent's start and end in order. */
export function runtime(answerer: Answerer, r: Run | null = null) {
  const calls: Call[] = [];
  const timeline: string[] = [];
  const rt: Runtime = {
    async agent(prompt, options) {
      calls.push({ label: options.label, prompt, options });
      timeline.push(`start ${options.label}`);
      await tick();
      const out = answerer(parseLabel(options.label)!, prompt);
      timeline.push(`end ${options.label}`);
      if (out === null) return null;
      const launch = (options.schema as any).properties.launch.const;
      const answer = { ...out, label: options.label, launch };
      if (r) {
        hook(r, {
          hook_event_name: 'PostToolUse', tool_name: 'StructuredOutput', agent_id: `agent-${calls.length}`,
          agent_type: options.agentType, tool_input: answer, tool_response: 'Structured output provided successfully',
        });
      }
      return answer;
    },
    parallel: (thunks) => Promise.all(thunks.map((thunk) => thunk().catch(() => null))),
    log: () => {},
  };
  return { rt, calls, timeline };
}

const places = (prompt: string) => [...prompt.matchAll(/^- (\S+:\S+:\S+:\d+|F\d+) \(/gm)].map((m) => m[1]!);
const ids = (prompt: string) => [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => m[1]!);

/**
 * A run where every agent does its job: one step that changes `a.rb`, the gate run for real, no finding unless
 * `overrides` reports one, every finding upheld, and every fix taking.
 */
let edits = 1;

export function world(r: Run, overrides: Partial<Record<Label['kind'], Answerer>> = {}): Answerer {
  const change = () => write(r.worktree, { 'a.rb': `total = ${++edits}\n` });
  const base: Record<Label['kind'], Answerer> = {
    plan: () => ({ summary: 'one step', steps: [STEP] }),
    replan: () => ({ summary: 'one step', steps: [STEP] }),
    implement: () => (change(), { summary: 'done' }),
    gate: () => {
      const g = round(r.record);
      return { summary: g.green ? 'green' : 'red', green: g.green, moved: g.moved, fixable: g.problems.length > 0, notNeeded: notNeeded(triageOf(g)) };
    },
    check: () => ({ findings: [], notes: [] }),
    verdict: (_, prompt) => ({ verdicts: Object.fromEntries(places(prompt).map((place) => [place, {}])) }),
    fix: () => (change(), { summary: 'fixed' }),
    recheck: (_, prompt) => ({ answers: ids(prompt).map((id) => ({ id, status: 'fixed' })) }),
  };
  return (label, prompt) => (overrides[label.kind] ?? base[label.kind])(label, prompt);
}

/** Print the next launch's arguments, start the shipped workflow on them through the hook, run the leg, and ingest it. */
export async function leg(r: Run, answerer: Answerer) {
  const printed = args(r.record, '/plugin/scripts');
  hook(r, {
    hook_event_name: 'PostToolUse', tool_name: 'Workflow',
    tool_input: { name: `${PLUGIN}:${WORKFLOW}`, args: printed, script: 'export const meta = {}\n' },
    tool_response: { status: 'async_launched', runId: 'wf_1' },
  });
  const played = runtime(answerer, r);
  const result: Result = await conduct(printed, played.rt);
  return { printed, result, calls: played.calls, ingested: take(r) };
}

/** Every loop before its first fix round: nothing is known of a last round. */
export const NO_ROUNDS = { verify: NO_ROUND, review: NO_ROUND, judge: NO_ROUND, prove: NO_ROUND, live: NO_ROUND };

/** Arguments of a launch as the record prints them, for a run that is not on disk. */
export function argsFor(overrides: Partial<Args> = {}): Args {
  return {
    key: '12', launch: 'L1', leg: 'plan', nodes: ['plan'], kind: 'story', rounds: 2,
    folder: '/runs/12', scripts: '/plugin/scripts',
    repos: [{ name: 'api', worktree: '/runs/12/ws/api', base: 'b0' }],
    paths: { brief: '/runs/12/brief', plan: '/runs/12/plan', gate: '/runs/12/gate', ws: '/runs/12/ws' },
    plan: null, live: [], remaining: { steps: [], gate: false, checks: [], verify: [] }, findings: [], gate: null,
    counters: { gateRound: 0, rounds: { verify: 0, review: 0, judge: 0, prove: 0, live: 0 }, last: NO_ROUNDS },
    notes: { plan: [], fix: [] }, refusal: [],
    ...overrides,
  };
}

export const kinds = (calls: Call[]) => calls.map((c) => c.label.split(':')[0]);
export const labels = (calls: Call[]) => calls.map((c) => c.label);

const driveBase = { launch: 'L1', roadmap: 'acme/api#1', folder: '/drives/x', scripts: '/plugin/scripts', tickets: [], raw: [], known: ['acme/api#4'], points: [], epic: null, audit: null, navigate: null };
export const driveLegs = {
  design: { ...driveBase, leg: 'design', tickets: [{ id: 'acme/api#4', brief: '/b/4.md' }, { id: 'acme/api#5', brief: '/b/5.md' }] },
  clarify: { ...driveBase, leg: 'clarify', raw: [{ id: 'r1', ticket: 'acme/api#4', source: 'design', what: 'which cap?', paths: ['a.rb:1'] }] },
  decide: { ...driveBase, leg: 'decide', points: [{ id: 'D1', question: 'which cap?', tickets: ['acme/api#4'], paths: [], theme: 'none' }, { id: 'D2', question: 'which name?', tickets: ['acme/api#4'], paths: [], theme: 'none' }] },
  audit: { ...driveBase, leg: 'audit', audit: { epic: 'acme/api#2', title: 'e', doneWhen: ['it totals'], tickets: [{ id: 'acme/api#4', brief: '/b/4.md', lines: [{ id: 'L1', title: 'the total', digest: 'd1', probe: { ok: true, problems: [] } }] }] } },
  navigate: { ...driveBase, leg: 'navigate', navigate: { epic: 'acme/api#2', title: 'e', reason: 'midpoint', crossed: [], heads: { api: 'h1' }, repos: [{ name: 'api', clone: '/c/api.git', branch: 'relay-epic/x' }], plan: '/b/2.md', designs: [{ id: 'acme/api#5', brief: '/b/5.md' }], decisions: null } },
  review: { ...driveBase, leg: 'review', epic: { id: 'acme/api#2', title: 'e', heads: { api: 'h1' }, repos: [{ name: 'api', clone: '/c/api.git', branch: 'relay-epic/x' }], tickets: [{ id: 'acme/api#4', brief: '/b/4.md' }] } },
};


/** The agent types every leg of the drive-nodes workflow asks, each leg played once. */
export async function driveDispatched(): Promise<string[]> {
  const types = new Set<string>();
  for (const args of Object.values(driveLegs)) {
    const played = runtime(() => ({}));
    await conductDrive(args, played.rt);
    for (const call of played.calls) types.add(call.options.agentType!);
  }
  return [...types];
}
