// The brief each agent is handed: the data of this run only. How an agent
// works, and what it must never do, is in its file under agents/.
import type { PlanStep } from '../../scripts/run/answer-contract.mts';
import { shellWord } from '../../scripts/run/model.mts';
import type { Input } from './args.mts';

export interface Fresh { place: string; node: string; agent: string; repo: string; severity: string; where: string; what: string }
export interface Handed { id: string; agent: string; severity: string; where: string; what: string; decision?: string }
export interface Plan { summary: string; steps: PlanStep[]; why?: string }

const lines = (...parts: (string | false | null | undefined)[]) => parts.filter((p): p is string => typeof p === 'string').join('\n');
const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

const header = (input: Input, label: string) =>
  `Run ${input.key}, launch ${input.launch}. Your answer carries label "${label}" and launch "${input.launch}", verbatim.`;

const worktrees = (input: Input) => lines(
  `Worktrees, each measured from its base commit:\n${list(input.repos.map((r) => `${r.name}: ${r.worktree} (base ${r.base})`))}`,
  `The change, from each base to the worktree's files as they stand, committed or not: cd "${input.folder}" && node "${input.scripts}/run-record.mts" diff ${shellWord(input.key)} [<repository>] [--name-only]`,
);

const steps = (all: readonly PlanStep[]) => list(all.map((s, i) => `${i}. ${s.agent} in ${s.repo}${s.module ? `/${s.module}` : ''}: ${s.step}`));

const findings = (handed: readonly Handed[]) => list(handed.map((f) => `${f.id} (${f.severity}, ${f.agent}) ${f.where}: ${f.what}${f.decision === undefined ? '' : ` Decided: ${f.decision}`}`));

export const plan = (input: Input, label: string, replaced: Plan | null, notes: string[], problems: string[]) => lines(
  header(input, label),
  `The ticket and its signed-off design: ${input.paths.brief}.`,
  worktrees(input),
  replaced && `The plan this one replaces:\n${steps(replaced.steps)}`,
  notes.length > 0 && `The developer's notes on the plan:\n${list(notes)}`,
  problems.length > 0 && `Your last plan broke the run's rules; plan again so that none of these holds:\n${list(problems)}`,
);

export const implement = (input: Input, label: string, planned: Plan, index: number) => lines(
  header(input, label),
  `The ticket and its signed-off design: ${input.paths.brief}.`,
  worktrees(input),
  `The plan:\n${steps(planned.steps)}`,
  `Take step ${index} only, in ${input.repos.find((r) => r.name === planned.steps[index]!.repo)!.worktree}.`,
);

export const gate = (input: Input, label: string) => lines(
  header(input, label),
  `Run a gate round, with the Bash tool's longest timeout (600000): cd "${input.folder}" && node "${input.scripts}/gate.mts" round ${shellWord(input.key)}`,
  'If the call is moved to the background, run the same command again: it waits for the round already running. Answer only from the JSON a round printed.',
  'Answer round, green, moved and notNeeded as the JSON it prints says them, and fixable as whether its problems list is not empty.',
);

export const fixGate = (input: Input, label: string, notes: string[]) => lines(
  header(input, label),
  worktrees(input),
  `The gate's latest round is red. Its result is the highest-numbered round.<n>.json in ${input.paths.gate}, beside each step's log; fix the steps red on the change, not those red on the base too.`,
  notes.length > 0 && `The developer's notes for the fixer:\n${list(notes)}`,
);

const liveRun = (input: Input, line: { id: string; title: string }) =>
  `${line.id}, ${line.title}: cd "${input.folder}" && node "${input.scripts}/live.mts" run ${shellWord(input.key)} ${line.id}`;

export const check = (input: Input, label: string, node: string, repo: string, planned: Plan | null) => node === 'live' ? lines(
  header(input, label),
  `Run each live line of the design once, with the Bash tool's longest timeout (600000), and answer only from the JSON each run printed:\n${list(input.live.map((line) => liveRun(input, line)))}`,
  'The record reads each run from the file `live.mts` wrote; report no finding of your own, and say in notRun any line that printed no JSON.',
) : lines(
  header(input, label),
  `The ticket and its signed-off design: ${input.paths.brief}.`,
  worktrees(input),
  planned && `The plan it was built to:\n${steps(planned.steps)}`,
  `Check the change as the ${node} node, ${repo === 'all' ? 'across every repository' : `in ${repo} only`}.`,
);

export const verdict = (input: Input, label: string, fresh: readonly Fresh[]) => lines(
  header(input, label),
  worktrees(input),
  `Verify each finding against the code, named by its place:\n${list(fresh.map((f) => `${f.place} (${f.severity}, ${f.agent}) ${f.where}: ${f.what}`))}`,
);

export const fix = (input: Input, label: string, node: string, handed: readonly Handed[], notes: string[]) => lines(
  header(input, label),
  worktrees(input),
  `Fix the ${node} node's open findings, by id:\n${findings(handed)}`,
  notes.length > 0 && `The developer's notes for the fixer:\n${list(notes)}`,
);

export const recheck = (input: Input, label: string, node: string, handed: readonly Handed[]) => lines(
  header(input, label),
  worktrees(input),
  node === 'live' && `Run again each live line the findings name, as above, so that the record has its run on this content:\n${list(input.live.map((line) => liveRun(input, line)))}`,
  `A fixer has just worked on these findings of the ${node} node. Say of each, by id, whether the code now fixes it or it is still open:\n${findings(handed)}`,
);
