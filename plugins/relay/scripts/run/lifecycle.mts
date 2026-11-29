// The life of a pass: the state it is in, the leg a workflow runs next, the
// exact arguments of that launch, and the two places it stops for a person.
//
// A run is three launches: the plan; everything from implement to the checks;
// the fix rounds. Unless it runs straight, it stops after each of the first
// two, at a checkpoint only a new launch leaves.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fixable, findings, nodesToFix, open, rounds, stillOpen, type Finding } from './findings.mts';
import { CHECKPOINT_AFTER, CHECK_NODES, LEG_NODES, PLUGIN, WORKFLOW, labelOf, type Checkpoint, type Leg } from './model.mts';
import { roundFile, type Event, type RunRecord } from './record.mts';

export type State = 'open' | 'waiting' | 'finished' | 'closed' | 'abandoned';

/** A step the record will not take, with the reason a person or a session can act on. */
export class Refused extends Error {}

/** The latest gate round the record took, or null. */
export const gate = (record: RunRecord): Event | null => record.last('gate-round') ?? null;

/**
 * Whether the gate is red on the change itself, with a fix round of its own left. Read from the gate's own file of
 * the pass's latest round, so a round the session ran after the last launch counts without an agent to answer for it.
 */
function gateToFix(record: RunRecord): boolean {
  const last = latestRound(record);
  const stalled = gateFixStalled(record);
  return last !== null && !last.green && last.problems.length > 0 && rounds(record, 'verify') < record.terms.rounds && !stalled;
}

/**
 * Whether the gate's last fix round moved nothing, read from the first gate round after the fixer answered. Only that
 * round says: one run again with nothing changed is not a fix round, and a fix no round followed is not known yet.
 */
function gateFixStalled(record: RunRecord): boolean {
  const fix = record.last('fix-round', (e) => e.node === 'verify');
  if (!fix) return false;
  const pass = record.pass();
  const answered = pass.findLastIndex((e) => e.event === 'answer' && e.output?.label === labelOf('fix', { node: 'verify', round: fix.round }));
  const after = answered < 0 ? undefined : pass.slice(answered + 1).find((e) => e.event === 'gate-ran');
  return after !== undefined && gateResult(record, after.round)?.moved === false;
}

/** The launch the record printed last, and whether its answers have been taken. */
export function launch(record: RunRecord): { launch: Event; ingested: boolean } | null {
  const last = record.last('launch');
  return last ? { launch: last, ingested: record.of('ingested').some((e) => e.launch === last.id) } : null;
}

/** Whether a workflow was started with the launch: one only printed has no answers to take, and is printed again. */
const started = (record: RunRecord, id: string) => record.of('workflow-started').some((e) => e.args?.launch === id);

/** Whether a leg left nothing for another launch of it to do. */
function complete(record: RunRecord, leg: Leg): boolean {
  if (leg === 'fix') return true;
  return LEG_NODES[leg].every((node) => record.finished(node));
}

/** The leg the next launch runs, or null when the workflow has nothing left. */
export function nextLeg(record: RunRecord): Leg | null {
  const planned = record.last('plan');
  const noted = record.pass().findLast((e) => e.event === 'developer-note' && e.checkpoint === 'plan');
  if (!planned || (noted && record.pass().indexOf(noted) > record.pass().indexOf(planned))) return 'plan';
  if (!complete(record, 'build')) return 'build';
  return gateToFix(record) || nodesToFix(record).length ? 'fix' : null;
}

/** The checkpoint the run owes a person before its next launch, or null. */
export function checkpointDue(record: RunRecord): Checkpoint | null {
  if (record.terms.straight) return null;
  const last = launch(record);
  if (!last?.ingested || !complete(record, last.launch.leg)) return null;
  const due = CHECKPOINT_AFTER[last.launch.leg as Leg];
  if (!due || nextLeg(record) === null) return null;
  const since = record.pass().slice(record.pass().indexOf(last.launch));
  return since.some((e) => e.event === 'checkpoint' && e.checkpoint === due) ? null : due;
}

/** The checkpoint the pass is stopped at, or null: a launch is what leaves one. */
export function waitingAt(record: RunRecord): Checkpoint | null {
  const last = record.pass().findLast((e) => e.event === 'checkpoint' || e.event === 'launch' || e.event === 'relaunch');
  return last?.event === 'checkpoint' ? last.checkpoint : null;
}

export function state(record: RunRecord): State {
  const ended = record.ended();
  if (ended) return ended;
  // A checkpoint with nothing left to launch is over: every finding it showed was dismissed.
  if (waitingAt(record) && nextLeg(record) !== null) return 'waiting';
  const last = launch(record);
  if (last && (!last.ingested || !complete(record, last.launch.leg))) return 'open';
  return record.last('plan') && nextLeg(record) === null ? 'finished' : 'open';
}

export function checkpoint(record: RunRecord, which: Checkpoint): void {
  const due = checkpointDue(record);
  if (due !== which) throw new Refused(due ? `the checkpoint due is ${due}, not ${which}` : `no ${which} checkpoint is due`);
  record.append('checkpoint', { checkpoint: which });
}

/** The developer's answer at a checkpoint: what the planner or the fixer should do differently. */
export function note(record: RunRecord, text: string): void {
  const at = waitingAt(record);
  if (!at) throw new Refused('a note is the developer\'s answer at a checkpoint, and the run is at none');
  record.append('developer-note', { checkpoint: at, text });
}

/** Leave a finding unfixed on the developer's word; it stays under Still open with the reason. */
export function dismiss(record: RunRecord, id: string, why: string): void {
  if (waitingAt(record) !== 'findings') throw new Refused('a finding is dismissed at the findings checkpoint only, by the developer');
  if (!open(record).some((f) => f.id === id)) throw new Refused(`${id} is not an open finding of ${record.key}`);
  record.append('dismissed', { id, why });
}

const notesFor = (record: RunRecord, at: Checkpoint) =>
  record.of('developer-note').filter((e) => e.checkpoint === at).map((e) => e.text as string);

const handed = (f: Finding) => ({ id: f.id, node: f.node, agent: f.agent, repo: f.repo, severity: f.severity, where: f.where, what: f.what });

/**
 * The arguments of the next launch, drawn once: the workflow is started with exactly these, and ingest refuses
 * a launch started with others. A leg left unfinished is launched again with the arguments it had, so the
 * workflow resumes it instead of starting over.
 */
export function args(record: RunRecord, scripts: string): Record<string, unknown> {
  const ended = record.ended();
  if (ended) throw new Refused(`${record.key} is ${ended}`);
  const last = launch(record);
  if (last && !last.ingested && !started(record, last.launch.id)) return last.launch.args;
  if (last && !last.ingested) throw new Refused(`launch ${last.launch.id} has not been ingested: \`run-record.mts ingest ${record.key}\` first`);
  if (last && !complete(record, last.launch.leg)) {
    record.append('relaunch', { id: last.launch.id });
    return last.launch.args;
  }
  const due = checkpointDue(record);
  if (due) throw new Refused(`the ${due} checkpoint is due: \`run-record.mts checkpoint ${record.key} ${due}\`, and stop for the developer`);
  const leg = nextLeg(record);
  if (leg === null) throw new Refused(`nothing is left for the workflow: publish, then \`run-record.mts close ${record.key}\``);
  if (!record.repos().length) throw new Refused(`no worktree is recorded: \`run-record.mts cloned ${record.key} <repo>=<base>...\` first`);
  const id = crypto.randomBytes(6).toString('hex');
  // The plan leg always plans: a replan is asked for after the first plan finished its node.
  const nodes = leg === 'build' ? LEG_NODES[leg].filter((node) => !record.finished(node)) : [...LEG_NODES[leg]];
  const built: Record<string, unknown> = {
    key: record.key,
    launch: id,
    leg,
    nodes,
    kind: record.terms.kind,
    rounds: record.terms.rounds,
    folder: record.folder,
    scripts,
    repos: record.repos(),
    paths: { brief: record.paths.brief, plan: record.paths.plan, gate: record.paths.gate, ws: record.paths.ws },
    plan: record.last('plan')?.plan ?? null,
    findings: fixable(record).map(handed),
    counters: {
      gateRound: record.events.filter((e) => e.event === 'gate-ran').length,
      rounds: Object.fromEntries(['verify', ...CHECK_NODES].map((node) => [node, rounds(record, node)])),
    },
    notes: { plan: notesFor(record, 'plan'), fix: notesFor(record, 'findings') },
  };
  record.append('launch', { id, leg, args: built });
  return built;
}

/** The gate's own result of its latest round, whoever ran it, or null. */
function latestRound(record: RunRecord): Record<string, any> | null {
  const ran = record.last('gate-ran');
  return ran ? gateResult(record, ran.round) : null;
}

/**
 * Whether the gate ran to its end on the commit each worktree is at now. Read from the gate's own file of its
 * latest round, so a round the session ran after the last launch counts without an agent to answer for it.
 */
export function gateOnHead(record: RunRecord, heads: Record<string, string>): boolean {
  const last = latestRound(record);
  return last !== null && JSON.stringify(Object.entries(last.heads ?? {}).sort()) === JSON.stringify(Object.entries(heads).sort());
}

/** Why the pass cannot close; empty when it can. `text` is the pull request's Still open. */
export function closeProblems(record: RunRecord, text: string, heads: Record<string, string>): string[] {
  const problems: string[] = [];
  const now = state(record);
  if (now !== 'finished') problems.push(`the run is not ${now === 'waiting' ? 'past its checkpoint' : 'finished'}: ${lowerFirst(next(record))}`);
  const unnamed = findings(record).filter((f) => f.open || f.dismissed !== undefined).filter((f) => !new RegExp(`\\b${f.id}\\b`).test(text)).map((f) => f.id);
  if (unnamed.length) problems.push(`still open and not named under Still open: ${unnamed.join(' ')}`);
  // The steps run in the worktree, so a file the seal left out was there for them and is not in the HEAD the result names.
  const left: string[] = latestRound(record)?.left ?? [];
  if (left.length) problems.push(`the gate ran with new files that are in no commit: ${left.join(', ')}. Commit or delete each, then \`gate.mts round ${record.key}\``);
  if (!gateOnHead(record, heads)) problems.push(`the gate has not run to its end on HEAD: \`gate.mts round ${record.key}\``);
  // A gate still red once its rounds are spent publishes, but never unsaid: each red step is named for the reader.
  const red: { repo: string; step: string }[] = [...(latestRound(record)?.problems ?? []), ...(latestRound(record)?.environment ?? [])];
  const unsaid = red.filter((s) => !new RegExp(`\\b${s.repo}\\b[^\\n]*\\b${s.step}\\b`).test(text)).map((s) => `${s.repo} ${s.step}`);
  if (now === 'finished' && unsaid.length) problems.push(`the gate is red and not named under Still open: ${unsaid.join(', ')}`);
  return problems;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** What is due now, for a session that lost its place. */
export function next(record: RunRecord): string {
  const ended = record.ended();
  if (ended) return `${record.key} is ${ended}.`;
  const at = nextLeg(record) === null ? null : waitingAt(record);
  if (at === 'plan') return `Waiting at the plan checkpoint. Approved: \`run-record.mts args ${record.key}\` and launch. Otherwise \`run-record.mts note ${record.key} "<what to change>"\`, then launch the plan again.`;
  if (at === 'findings') return `Waiting at the findings checkpoint:\n${stillOpen(record)}\n\`run-record.mts dismiss ${record.key} <id> "<why>"\` or \`note\` for the fixer, then \`run-record.mts args ${record.key}\` and launch.`;
  const last = launch(record);
  const call = `${PLUGIN}:${WORKFLOW}`;
  if (last && !last.ingested && !started(record, last.launch.id)) return `Launch ${last.launch.id} (${last.launch.leg}) was printed and never started: \`run-record.mts args ${record.key}\` prints its arguments again; start ${call} with them.`;
  if (last && !last.ingested) return `Launch ${last.launch.id} (${last.launch.leg}) is not ingested: \`run-record.mts ingest ${record.key}\`.`;
  if (last && !complete(record, last.launch.leg)) return `The ${last.launch.leg} leg is not finished: \`run-record.mts args ${record.key}\` prints its arguments again; resume ${call} with them and its run id.`;
  if (!record.repos().length) return `No worktree is recorded: add one per repository, then \`run-record.mts cloned ${record.key} <repo>=<base>...\`.`;
  const due = checkpointDue(record);
  if (due) return `The ${due} checkpoint is due: \`run-record.mts checkpoint ${record.key} ${due}\`, then stop for the developer.`;
  const leg = nextLeg(record);
  return leg
    ? `Launch the ${leg} leg: start ${call} with the arguments \`run-record.mts args ${record.key}\` prints.`
    : `Nothing is left for the workflow: publish, then \`run-record.mts close ${record.key} <still-open-file>\`.`;
}

/** The gate's own result for a round, or null when it wrote none. */
export function gateResult(record: RunRecord, round: number): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(roundFile(record.folder, round), 'utf-8'));
  } catch {
    return null;
  }
}
