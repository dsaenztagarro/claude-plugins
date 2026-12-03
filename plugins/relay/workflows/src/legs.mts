// The order of one leg of a run, as code: the plan; implement, the gate's
// rounds, the checks and the verifier; or the fix rounds. The record decided
// which leg this is and printed its arguments; the workflow runs the leg and
// steers by its agents' answers, while the hooks write each answer to the
// record, which recomputes what an agent could misreport.
//
// Each stage is a module: plan.mts (Plan, Implement), verify.mts (the gate and
// its fix rounds), check.mts (the checks, the verifier, the rechecks) and
// fix.mts (the nodes' fix rounds, the proof taken again). They share one
// Launch (launch.mts), which asks every agent with its label.
import { parseLabel } from '../../scripts/run/labels.mts';
import type { CheckNode } from '../../scripts/run/model.mts';
import { isNeeded } from '../../scripts/run/rules/triage.mts';
import { validate } from './args.mts';
import { check, verdicts } from './check.mts';
import { fixRounds, liveAgain, proveAgain } from './fix.mts';
import { Launch, Stopped } from './launch.mts';
import { implement, plan } from './plan.mts';
import type { Runtime } from './runtime.mts';
import { gate, gateRounds } from './verify.mts';

export interface Result { key: string; launch: string; leg: string; asked: string[]; stopped?: string }

/** A build leg runs what the record says remains of it, and nothing else. */
async function buildLeg(l: Launch): Promise<void> {
  const { remaining } = l.args;
  if (remaining.steps.length) await implement(l, remaining.steps);
  if (remaining.gate) {
    await gate(l);
    await gateRounds(l);
  }
  const dispatched = remaining.checks.map((label) => parseLabel(label)!.parts).map((p) => ({ node: p.node as CheckNode, agent: p.agent!, repo: p.repo! }))
    .filter((d) => isNeeded(l.triage, d.agent));
  const fresh = await check(l, dispatched);
  const verdictsAwaited = remaining.verify.map((f) => ({ place: f.id, node: f.node, agent: f.agent, repo: f.repo, severity: f.severity, where: f.where, what: f.what }));
  await verdicts(l, [...fresh, ...verdictsAwaited], 1);
}

/** A fix leg: the gate's rounds, each node's, the gate's again for what the nodes' rounds left red, then the proof and the live lines if stale. */
async function fixLeg(l: Launch): Promise<void> {
  await gateRounds(l);
  await fixRounds(l);
  await gateRounds(l);
  await proveAgain(l);
  await liveAgain(l);
}

const LEGS = { plan, build: buildLeg, fix: fixLeg };

export async function run(raw: unknown, rt: Runtime): Promise<Result> {
  const args = validate(raw);
  const l = new Launch(args, rt);
  const result: Result = { key: args.key, launch: args.launch, leg: args.leg, asked: l.asked };
  try {
    await LEGS[args.leg](l);
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    result.stopped = error.message;
    rt.log(`stopped: ${error.message}`);
  }
  return result;
}
