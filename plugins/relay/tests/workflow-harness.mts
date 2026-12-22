// The Workflow runtime, played by the tests: each agent answers from a script
// of the test's own, and, when a run is given, its answer goes through the
// hook into the record exactly as Claude Code hands it over, so the record
// reads what a real start would have left.
import { round } from '../scripts/gate.mts';
import { decide } from '../scripts/guard.mts';
import { args } from '../scripts/run/lifecycle.mts';
import { PLUGIN, WORKFLOW } from '../scripts/run/model.mts';
import { parseLabel, type Label } from '../scripts/run/labels.mts';
import { RunRecord } from '../scripts/run/record.mts';
import { view } from '../scripts/run/view.mts';
import { notNeeded, triageOf } from '../scripts/run/rules/triage.mts';
import type { Input, Taken } from '../workflows/src/args.mts';
import { startDrive } from '../workflows/src/drive-flow.mts';
import type { AgentOptions, Runtime } from '../workflows/src/runtime.mts';
import { start as conduct, type Result } from '../workflows/src/start.mts';
import { PLAN, write, type Run } from './run-fixture.mts';

export type Answerer = (label: Label, prompt: string) => Record<string, unknown> | null;

export interface Call { label: string; prompt: string; options: AgentOptions }

export const SESSION = 'session-1';

/** The hook, as Claude Code calls it; the run's record is read again after it, as the next command would. */
export function hook(r: Run, event: Record<string, unknown>, session = SESSION) {
  const decision = decide({ session_id: session, cwd: r.record.folder, ...event });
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
      const label = parseLabel(options.label)!;
      const out = answerer(label, prompt);
      timeline.push(`end ${options.label}`);
      if (out === null) return null;
      const launch = (options.schema as any).properties.launch.const;
      // A check the test's script gives no outcome ran.
      const answer = { ...(label?.kind === 'check' ? { outcome: 'ran' } : {}), ...out, label: options.label, launch };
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

const ids = (prompt: string) => [...prompt.matchAll(/^- (F\d+) \(/gm)].map((m) => m[1]!);

/**
 * A run where every agent does its job: one step that changes `a.rb`, the gate run for real, no finding unless
 * `overrides` reports one, and every fix taking.
 */
let edits = 1;

export function world(r: Run, overrides: Partial<Record<Label['kind'], Answerer>> = {}): Answerer {
  const change = () => write(r.worktree, { 'a.rb': `total = ${++edits}\n` });
  const base: Record<Label['kind'], Answerer> = {
    plan: () => PLAN,
    test: () => ({ summary: 'wrote the test' }),
    implement: () => (change(), { summary: 'done' }),
    gate: () => {
      const g = round(r.record);
      return { summary: g.green ? 'green' : 'red', round: g.round, green: g.green, moved: g.moved, fixable: g.problems.length > 0, notNeeded: notNeeded(triageOf(g)) };
    },
    check: () => ({ findings: [], notes: [] }),
    fix: () => (change(), { summary: 'fixed' }),
    recheck: (_, prompt) => ({ answers: ids(prompt).map((id) => ({ id, status: 'fixed' })) }),
  };
  return (label, prompt) => (overrides[label.kind] ?? base[label.kind])(label, prompt);
}

/** Whether a start ended only on steps the record reads from a file: the session starts the workflow again, as `next` says. */
const readOnly = (result: Result) => !result.done && !result.wait && !result.next.length && result.read.length > 0;

/**
 * Print what a start is handed, start the shipped workflow on it through the hook, and run the flow to where it ends;
 * a start that ended on a step the record reads from a file is followed by the next, as the session's would be.
 */
export async function startRun(r: Run, answerer: Answerer, options: { straight?: boolean; session?: string } = {}) {
  const played = runtime(answerer, r);
  let first: Input | null = null;
  let result: Result;
  let starts = 0;
  do {
    const printed = args(r.record, '/plugin/scripts', options.straight ?? r.straight) as unknown as Input;
    first ??= printed;
    hook(r, {
      hook_event_name: 'PostToolUse', tool_name: 'Workflow',
      tool_input: { name: `${PLUGIN}:${WORKFLOW}`, args: printed },
      tool_response: { status: 'async_launched', runId: 'wf_1' },
    }, options.session);
    result = await conduct(printed, played.rt);
    starts++;
    // A session starts the workflow again as `next` names it; the harness gives up after as many starts as a run can need.
  } while (readOnly(result) && !view(r.record).progressFor(options.straight ?? r.straight).done && starts < 12);
  return { printed: first!, result, calls: played.calls, starts };
}

/**
 * Run a flow that is not on disk to where it ends, start after start, each handed the answers the earlier ones were
 * given, as the record would hand them.
 */
export async function startAll(input: Input, rt: Runtime): Promise<Result & { starts: number }> {
  const handed = [...input.handed];
  const asking = rt.agent;
  let moves = 0;
  /** A gate step as the record hands it: the round its label names, on content that moved only when the gate said so. */
  const asRecorded = (label: Label, answer: Record<string, unknown>): Taken['gate'] => {
    const last = handed.findLast((h) => 'label' in h && parseLabel(h.label)?.kind === 'gate');
    const before = last && 'label' in last && 'contents' in last.answer ? last.answer.contents : null;
    return {
      round: Number(label.parts.round), green: answer.green === true, moved: answer.moved === true, fixable: answer.fixable === true,
      notNeeded: Array.isArray(answer.notNeeded) ? answer.notNeeded.map(String) : [],
      contents: answer.moved === true || !before ? { api: `moved-${++moves}` } : before,
    };
  };
  const recording: Runtime = { ...rt, agent: async (prompt, options) => {
    const answer = await asking(prompt, options);
    const label = parseLabel(options.label)!;
    if (answer && typeof answer === 'object') handed.push({ label: options.label, answer: label.kind === 'gate' ? asRecorded(label, { ...answer }) : answer });
    return answer;
  } };
  let result: Result;
  let starts = 0;
  do {
    result = await conduct({ ...input, handed: [...handed] }, recording);
    starts++;
  } while (readOnly(result) && starts < 12);
  return { ...result, starts };
}

/** The input of a start, as the record prints it, for a run that is not on disk. */
export function inputFor(overrides: Partial<Input> = {}): Input {
  return {
    key: '12', launch: 'L1', kind: 'story', rounds: 2, nodes: ['review', 'judge', 'prove'], straight: true, drive: false,
    folder: '/runs/12', scripts: '/plugin/scripts',
    repos: [{ name: 'api', worktree: '/runs/12/ws/api', base: 'b0' }],
    paths: { brief: '/runs/12/brief', plan: '/runs/12/plan', gate: '/runs/12/gate', ws: '/runs/12/ws' },
    live: [], handed: [], gate: [],
    ...overrides,
  };
}

export const kinds = (calls: Call[]) => calls.map((c) => c.label.split(':')[0]);
export const labels = (calls: Call[]) => calls.map((c) => c.label);

const driveBase = { launch: 'L1', roadmap: 'acme/api#1', folder: '/drives/x', scripts: '/plugin/scripts', tickets: [], raw: [], known: ['acme/api#4'], points: [], epic: null, audit: null, navigate: null, handed: [] };
/** What a start of the drive's flow is handed at each kind of agent the drive is at. */
export const driveInputs = {
  design: { ...driveBase, tickets: [{ id: 'acme/api#4', brief: '/b/4.md' }, { id: 'acme/api#5', brief: '/b/5.md' }] },
  clarify: { ...driveBase, raw: [{ id: 'r1', ticket: 'acme/api#4', source: 'design', what: 'which cap?', paths: ['a.rb:1'] }] },
  decide: { ...driveBase, points: [{ id: 'D1', question: 'which cap?', tickets: ['acme/api#4'], paths: [], theme: 'none' }, { id: 'D2', question: 'which name?', tickets: ['acme/api#4'], paths: [], theme: 'none' }] },
  audit: { ...driveBase, audit: { epic: 'acme/api#2', title: 'e', doneWhen: ['it totals'], tickets: [{ id: 'acme/api#4', brief: '/b/4.md', lines: [{ id: 'L1', title: 'the total', digest: 'd1', probe: { ok: true, problems: [] } }] }] } },
  navigate: { ...driveBase, navigate: { epic: 'acme/api#2', title: 'e', reason: 'midpoint', crossed: [], heads: { api: 'h1' }, repos: [{ name: 'api', clone: '/c/api.git', branch: 'relay-epic/x' }], plan: '/b/2.md', designs: [{ id: 'acme/api#5', brief: '/b/5.md' }], decisions: null } },
  review: { ...driveBase, epic: { id: 'acme/api#2', title: 'e', heads: { api: 'h1' }, repos: [{ name: 'api', clone: '/c/api.git', branch: 'relay-epic/x' }], tickets: [{ id: 'acme/api#4', brief: '/b/4.md' }] } },
};

/** The agent types the drive-nodes workflow asks, each kind of input played once. */
export async function driveDispatched(): Promise<string[]> {
  const types = new Set<string>();
  for (const input of Object.values(driveInputs)) {
    const played = runtime(() => ({}));
    await startDrive(input, played.rt);
    for (const call of played.calls) types.add(call.options.agentType!);
  }
  return [...types];
}
