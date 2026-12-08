// The brief each agent is handed: the data of this launch only. How an agent
// works, and what it must never do, is in its file under agents/.
import type { PlanStep } from '../../scripts/run/answer-contract.mts';
import { shellWord } from '../../scripts/run/model.mts';
import type { Args, Handed } from './args.mts';

export interface Fresh { place: string; node: string; agent: string; repo: string; severity: string; where: string; what: string }

const lines = (...parts: (string | false | null | undefined)[]) => parts.filter((p): p is string => typeof p === 'string').join('\n');
const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

const header = (args: Args, label: string) =>
  `Run ${args.key}, launch ${args.launch}. Your answer carries label "${label}" and launch "${args.launch}", verbatim.`;

const worktrees = (args: Args) => lines(
  `Worktrees, each measured from its base commit:\n${list(args.repos.map((r) => `${r.name}: ${r.worktree} (base ${r.base})`))}`,
  `The change, from each base to the worktree's files as they stand, committed or not: cd "${args.folder}" && node "${args.scripts}/run-record.mts" diff ${shellWord(args.key)} [<repository>] [--name-only]`,
);

const steps = (all: readonly PlanStep[]) => list(all.map((s, i) => `${i}. ${s.agent} in ${s.repo}${s.module ? `/${s.module}` : ''}: ${s.step}`));

const findings = (handed: readonly Handed[]) => list(handed.map((f) => `${f.id} (${f.severity}, ${f.agent}) ${f.where}: ${f.what}${f.decision === undefined ? '' : ` Decided: ${f.decision}`}`));

export const plan = (args: Args, label: string, problems: string[]) => lines(
  header(args, label),
  `The ticket and its signed-off design: ${args.paths.brief}.`,
  worktrees(args),
  args.plan && `The plan this one replaces:\n${steps(args.plan.steps)}`,
  args.notes.plan.length > 0 && `The developer's notes on the plan:\n${list(args.notes.plan)}`,
  problems.length > 0 && `Your last plan broke the run's rules; plan again so that none of these holds:\n${list(problems)}`,
);

export const implement = (args: Args, label: string, index: number) => lines(
  header(args, label),
  `The ticket and its signed-off design: ${args.paths.brief}.`,
  worktrees(args),
  `The plan:\n${steps(args.plan!.steps)}`,
  `Take step ${index} only, in ${args.repos.find((r) => r.name === args.plan!.steps[index]!.repo)!.worktree}.`,
);

export const gate = (args: Args, label: string, round: number) => lines(
  header(args, label),
  `Run the gate's round ${round}, with the Bash tool's longest timeout (600000): cd "${args.folder}" && node "${args.scripts}/gate.mts" round ${shellWord(args.key)}`,
  'If the call is moved to the background, run the same command again: it waits for the round already running. Answer only from the JSON a round printed.',
  `Answer green, moved and notNeeded as the JSON it prints says them, and fixable as whether its problems list is not empty. If it printed a round other than ${round}, say so in the summary.`,
);

export const fixGate = (args: Args, label: string, round: number) => lines(
  header(args, label),
  worktrees(args),
  `The gate's round ${round} is red. Its result and each step's log are in ${args.paths.gate}; fix the steps red on the change, not those red on the base too.`,
  args.notes.fix.length > 0 && `The developer's notes for the fixer:\n${list(args.notes.fix)}`,
);

const liveRun = (args: Args, line: { id: string; title: string }) =>
  `${line.id}, ${line.title}: cd "${args.folder}" && node "${args.scripts}/live.mts" run ${shellWord(args.key)} ${line.id}`;

export const check = (args: Args, label: string, node: string, repo: string) => node === 'live' ? lines(
  header(args, label),
  `Run each live line of the design once, with the Bash tool's longest timeout (600000), and answer only from the JSON each run printed:\n${list(args.live.map((line) => liveRun(args, line)))}`,
  'The record reads each run from the file `live.mts` wrote; report no finding of your own, and say in notRun any line that printed no JSON.',
) : lines(
  header(args, label),
  `The ticket and its signed-off design: ${args.paths.brief}.`,
  worktrees(args),
  args.plan && `The plan it was built to:\n${steps(args.plan.steps)}`,
  `Check the change as the ${node} node, ${repo === 'all' ? 'across every repository' : `in ${repo} only`}.`,
);

export const verdict = (args: Args, label: string, fresh: readonly Fresh[]) => lines(
  header(args, label),
  worktrees(args),
  `Verify each finding against the code, named by its place:\n${list(fresh.map((f) => `${f.place} (${f.severity}, ${f.agent}) ${f.where}: ${f.what}`))}`,
);

export const fix = (args: Args, label: string, node: string, handed: readonly Handed[]) => lines(
  header(args, label),
  worktrees(args),
  `Fix the ${node} node's open findings, by id:\n${findings(handed)}`,
  args.notes.fix.length > 0 && `The developer's notes for the fixer:\n${list(args.notes.fix)}`,
);

export const recheck = (args: Args, label: string, node: string, handed: readonly Handed[]) => lines(
  header(args, label),
  worktrees(args),
  node === 'live' && `Run again each live line the findings name, as above, so that the record has its run on this content:\n${list(args.live.map((line) => liveRun(args, line)))}`,
  `A fixer has just worked on these findings of the ${node} node. Say of each, by id, whether the code now fixes it or it is still open:\n${findings(handed)}`,
);
