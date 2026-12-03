// The contract a repository declares for the gate: a `relay.json` at its root
// naming the steps that prove a change and the subsystems they belong to.
// The gate runs what is declared and nothing else, so a repository that
// declares nothing cannot be proven, and preflight says so before a run starts.
export const CONTRACT_FILE = 'relay.json';
export const CONTRACT_VERSION = 1;
/** The steps a repository may declare, in the order a round runs them. */
export const STEPS = ['install', 'build', 'check', 'test'] as const;
export type Step = typeof STEPS[number];

export interface Subsystem { name: string; paths: string[]; tests?: string[]; test?: string }
/** A live role: the target's environment variable, and whether a check may write to it. Access is declared here, at the base, never in `relay.local.json`. */
export interface LiveRole { access: 'read' | 'write'; variable?: string }
/** What a ticket's live checks run against: roles, and the setup and teardown of an isolated environment. */
export interface LiveContract { roles: Record<string, LiveRole>; environment?: { setup: string; teardown: string } }
export interface Contract { version: number; steps: Partial<Record<Step, string>>; subsystems: Subsystem[]; live?: LiveContract }
export interface Planned { step: Step; command: string; subsystem?: string }

export const STARTER = `${JSON.stringify({
  version: CONTRACT_VERSION,
  steps: { install: '<the command that installs dependencies>', check: '<lint, types, format>', test: '<the whole suite>' },
  subsystems: [{ name: '<a part of the code>', paths: ['src/<part>/**'], tests: ['test/<part>/**'], test: '<the command that runs only its tests>' }],
}, null, 2)}\n`;

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0);

/** The contract and every problem in it; a contract with a problem is never run. */
export function read(text: string): { contract: Contract | null; problems: string[] } {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (error: any) {
    return { contract: null, problems: [`${CONTRACT_FILE} is not JSON: ${error.message}`] };
  }
  const problems: string[] = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { contract: null, problems: [`${CONTRACT_FILE} is not an object`] };
  if (raw.version !== CONTRACT_VERSION) problems.push(`version is ${JSON.stringify(raw.version)}, and this gate reads ${CONTRACT_VERSION}`);
  const steps = raw.steps ?? {};
  if (typeof steps !== 'object' || Array.isArray(steps)) problems.push('steps is not an object of commands');
  else {
    for (const [name, command] of Object.entries(steps)) {
      if (!(STEPS as readonly string[]).includes(name)) problems.push(`steps.${name} is not a step: ${STEPS.join(', ')}`);
      else if (typeof command !== 'string' || !command.trim()) problems.push(`steps.${name} is not a command`);
    }
  }
  const subsystems = raw.subsystems ?? [];
  if (!Array.isArray(subsystems)) problems.push('subsystems is not a list');
  else {
    const seen = new Set<string>();
    subsystems.forEach((s: any, i: number) => {
      const at = `subsystems[${i}]`;
      if (typeof s?.name !== 'string' || !s.name) return void problems.push(`${at} has no name`);
      if (seen.has(s.name)) problems.push(`${at} repeats the name ${s.name}`);
      seen.add(s.name);
      if (!isStrings(s.paths) || !s.paths.length) problems.push(`${s.name} names no paths`);
      if (s.tests !== undefined && !isStrings(s.tests)) problems.push(`${s.name}'s tests is not a list of globs`);
      if (s.test !== undefined && (typeof s.test !== 'string' || !s.test.trim())) problems.push(`${s.name}'s test is not a command`);
      if (s.test === undefined && typeof steps?.test !== 'string') problems.push(`${s.name} has no test command, and no test step covers it`);
    });
  }
  const live = raw.live === undefined ? undefined : readLive(raw.live, problems);
  if (Array.isArray(subsystems) && subsystems.length && typeof steps?.test !== 'string') problems.push('a change outside every subsystem has no test to run: declare steps.test');
  if (!problems.length && !Object.keys(steps).length && !subsystems.length) problems.push('nothing is declared: no step and no subsystem');
  return problems.length ? { contract: null, problems } : { contract: { version: raw.version, steps, subsystems, ...(live ? { live } : {}) }, problems };
}

const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readLive(raw: unknown, problems: string[]): LiveContract | undefined {
  if (!isObject(raw)) return void problems.push('live is not an object');
  const roles: Record<string, LiveRole> = {};
  if (!isObject(raw.roles)) problems.push('live.roles is not an object of roles');
  else {
    for (const [name, role] of Object.entries(raw.roles)) {
      if (!isObject(role) || (role.access !== 'read' && role.access !== 'write')) problems.push(`live role ${name} declares no access: read or write`);
      else if (role.variable !== undefined && (typeof role.variable !== 'string' || !role.variable)) problems.push(`live role ${name}'s variable is not a name`);
      else roles[name] = { access: role.access, ...(role.variable ? { variable: role.variable } : {}) };
    }
  }
  let environment: LiveContract['environment'];
  if (raw.environment !== undefined) {
    const { setup, teardown } = raw.environment ?? {};
    if (!isObject(raw.environment) || typeof setup !== 'string' || !setup.trim() || typeof teardown !== 'string' || !teardown.trim()) problems.push('live.environment declares a setup and a teardown command');
    else environment = { setup, teardown };
  }
  return { roles, ...(environment ? { environment } : {}) };
}

/** A glob as a pattern: `**` crosses folders, `*` stays inside one. */
export function matches(glob: string, file: string): boolean {
  const pattern = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*');
  return new RegExp(`^${pattern}$`).test(file);
}

const touches = (subsystem: Subsystem, file: string) => [...subsystem.paths, ...(subsystem.tests ?? [])].some((glob) => matches(glob, file));

/**
 * What a round runs for a change: the declared steps before the tests, then the tests at the blast radius.
 * A subsystem the change touches runs its own test command; a changed file no subsystem holds, or a touched
 * subsystem with no command of its own, runs the whole suite once.
 */
export function plan(contract: Contract, changed: string[]): Planned[] {
  const planned: Planned[] = (['install', 'build', 'check'] as const).flatMap((step) =>
    contract.steps[step] ? [{ step, command: contract.steps[step]! }] : []);
  const touched = contract.subsystems.filter((s) => changed.some((file) => touches(s, file)));
  const outside = changed.some((file) => !contract.subsystems.some((s) => touches(s, file)));
  const whole = contract.steps.test !== undefined && (outside || touched.some((s) => s.test === undefined));
  if (whole) planned.push({ step: 'test', command: contract.steps.test! });
  else planned.push(...touched.filter((s) => s.test !== undefined).map((s) => ({ step: 'test' as const, command: s.test!, subsystem: s.name })));
  return planned;
}
