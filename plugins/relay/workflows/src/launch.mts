// One launch of the build-nodes workflow: the args it was started with, what
// its stages learn as they run, and the one way it asks an agent.
//
// Every agent is asked with its kind's schema from the answer contract, the
// label and launch pinned as constants, and the agent type the label names; the
// hooks write each answer to the record by that label.
import { SCHEMAS } from '../../scripts/run/answer-contract.mts';
import { agentTypeOf, labelOf, parseLabel, type LabelKind } from '../../scripts/run/labels.mts';
import { afterMoved, type LastRound, type RoundFacts } from '../../scripts/run/rules/rounds.mts';
import type { Triage } from '../../scripts/run/rules/triage.mts';
import type { Args } from './args.mts';
import type { Runtime } from './runtime.mts';

/** The content a launch starts on, which a fix leg's proof and live runs were taken on before it. */
export const LAUNCHED_ON: Record<string, string> = { launch: '0' };

/** A leg that cannot go on; the record's ingest says what is unfinished, and the session launches it again. */
export class Stopped extends Error {}

/** The kind's schema with the label and launch it must echo pinned as constants. */
function pinned(kind: LabelKind, label: string, launch: string): Record<string, unknown> {
  const schema = SCHEMAS[kind] as { properties: Record<string, unknown> };
  return { ...schema, properties: { ...schema.properties, label: { type: 'string', const: label }, launch: { type: 'string', const: launch } } };
}

export class Launch {
  readonly asked: string[] = [];
  gateRound: number;
  /** Whether the latest gate round is red by a step of the change's own. */
  redOnChange: boolean;
  /** The checks the latest gate round of this launch finds needed; undefined before one ran, when the record's remaining checks
   *  are already triaged. */
  triage: Triage | undefined = undefined;
  /** Each loop's rounds spent and how its last one ended, from the record's facts on and this leg's answers. */
  readonly spent: Record<string, number>;
  last: Record<string, LastRound>;
  /** The worktrees' content as the launch names it, reading no file: by how many of its gate rounds found it moved. */
  content: Record<string, string> = LAUNCHED_ON;

  readonly args: Args;
  readonly rt: Runtime;

  constructor(args: Args, rt: Runtime) {
    this.args = args;
    this.rt = rt;
    this.gateRound = args.counters.gateRound;
    this.redOnChange = args.gate?.redOnChange ?? false;
    this.spent = { ...args.counters.rounds };
    this.last = { ...args.counters.last };
  }

  facts(loop: string): RoundFacts {
    return { spent: this.spent[loop]!, ...this.last[loop]! };
  }

  /** The gate after `loop`'s fix round found whether it moved the content. */
  moved(loop: string, moved: boolean): void {
    this.last = afterMoved(this.last, loop, moved);
    if (moved) this.content = { launch: String(Number(this.content.launch) + 1) };
  }

  get repos(): string[] {
    return this.args.repos.map((r) => r.name);
  }

  /** Ask one agent; a missing answer stops the leg. */
  async ask(kind: LabelKind, parts: Record<string, string | number>, prompt: (label: string) => string, phase: string): Promise<any> {
    const label = labelOf(kind, parts);
    this.asked.push(label);
    const answer = await this.rt.agent(prompt(label), { label, phase, agentType: agentTypeOf(parseLabel(label)!), schema: pinned(kind, label, this.args.launch) });
    if (answer === null || answer === undefined) throw new Stopped(`${label} gave no answer`);
    return answer;
  }

  /** Every thunk at once; any that did not finish stops the leg. */
  async all<T>(thunks: (() => Promise<T>)[], what: string): Promise<T[]> {
    const results = await this.rt.parallel(thunks);
    if (results.some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
    return results as T[];
  }
}
