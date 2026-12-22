// What a Workflow script is given: the globals its runtime defines, typed for
// the sources the bundle is built from, and the two drivers of a flow. A flow
// is a generator that yields each step it asks, and a stage that runs at once
// as its sub-flows together: the workflow's driver awaits an agent for each
// step, and the record's answers each with nothing, starting no agent. An
// agent's model is set in its file alone, so the options here have no model
// to pass.

export interface AgentOptions {
  label: string;
  phase?: string;
  agentType?: string;
  schema?: Record<string, unknown>;
}

export interface Runtime {
  /** The agent's answer, in the schema's shape; null when it was skipped or died. */
  agent(prompt: string, options: AgentOptions): Promise<unknown>;
  /** Every thunk at once; one that throws gives null. */
  parallel<T>(thunks: (() => Promise<T>)[]): Promise<(T | null)[]>;
  log(message: string): void;
}

/** A step the flow asks an agent for: its label and kind, the brief, the phase it shows under, and for a recheck the ids of the findings it is handed. */
export interface Ask { label: string; kind: string; prompt: string; phase: string; ids?: readonly string[] }

export type Yielded = { ask: Ask } | { all: Flow<unknown>[] };
export type Flow<T> = Generator<Yielded, T, unknown>;

/** A step that answers nothing: the flow ends there, since every later step reads its answer. */
export class Stopped extends Error {}

/** Run a flow on the Workflow runtime: each step is an agent, each stage of sub-flows runs them at once. */
export async function conduct<T>(flow: Flow<T>, rt: Runtime, options: (ask: Ask) => AgentOptions): Promise<T> {
  let given: unknown;
  for (;;) {
    const step = flow.next(given);
    if (step.done) return step.value;
    given = 'ask' in step.value
      ? await rt.agent(step.value.ask.prompt, options(step.value.ask))
      : await rt.parallel(step.value.all.map((sub) => () => conduct(sub, rt, options)));
  }
}

/** Run a flow over the answers it was handed alone: a step it would ask an agent gets none. */
export function replay<T>(flow: Flow<T>): T {
  let given: unknown;
  for (;;) {
    const step = flow.next(given);
    if (step.done) return step.value;
    given = 'ask' in step.value ? null : step.value.all.map((sub) => {
      try {
        return replay(sub);
      } catch (error) {
        if (error instanceof Stopped) return null;
        throw error;
      }
    });
  }
}
