// What a Workflow script is given: the globals its runtime defines, typed for
// the sources the bundle is built from. An agent's model is set in its file
// alone, so the options here have no model to pass.

export interface AgentOptions {
  label: string;
  phase?: string;
  agentType?: string;
  schema?: Record<string, unknown>;
}

export interface Runtime {
  /** The agent's answer, in the schema's shape; null when it was skipped or died. */
  agent(prompt: string, options: AgentOptions): Promise<any>;
  /** Every thunk at once; one that throws gives null. */
  parallel<T>(thunks: (() => Promise<T>)[]): Promise<(T | null)[]>;
  log(message: string): void;
}
