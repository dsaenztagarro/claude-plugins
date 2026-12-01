// Plan and Implement: the planner, asked once more when its plan breaks the
// run's rules, and the plan's steps, each repository's in order and the
// repositories at once.
import { SCHEMAS, conforms, planProblems, type PlanStep } from '../../scripts/run/answer-contract.mts';
import { Stopped, type Launch } from './launch.mts';
import * as brief from './prompts.mts';

/** The plan, from the planner; a second plan that breaks the rules too stops the leg. */
export async function plan(l: Launch): Promise<void> {
  const kind = l.args.plan ? 'replan' : 'plan';
  let problems: string[] = [...l.args.refusal];
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await l.ask(kind, {}, (label) => brief.plan(l.args, label, problems), 'Plan');
    const shape = conforms(SCHEMAS[kind], answer);
    problems = shape ? [shape] : planProblems(answer.steps as PlanStep[], l.repos);
    if (!problems.length) return;
  }
  throw new Stopped(`the plan broke the run's rules twice: ${problems.join('; ')}`);
}

/** The given steps of the plan, in order within each repository. */
export async function implement(l: Launch, indexes: readonly number[]): Promise<void> {
  const steps = l.args.plan!.steps;
  await l.all(l.repos.map((repo) => async () => {
    for (const index of indexes) {
      const step = steps[index]!;
      if (step.repo !== repo) continue;
      await l.ask('implement', { step: index, agent: step.agent, repo }, (label) => brief.implement(l.args, label, index), 'Implement');
    }
    return true;
  }), 'the repositories\' steps');
}
