// What a session may do with a pass, and what it is told to do next: print a
// launch's arguments, stop at a checkpoint, take the developer's note or
// dismissal, and close. Every decision here reads the pass's view; nothing
// here folds the record's events itself.
//
// A run is three launches: the plan; everything from implement to the checks;
// the fix rounds. Unless it runs straight, it stops after each of the first
// two, at a checkpoint only a new launch leaves.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { design } from '../resolver.mts';
import { stillOpen } from './findings.mts';
import { CHECK_NODES, LEG_NODES, ORDER, PLUGIN, SESSION_NODES, WORKFLOW, shellWord, type Approver, type By, type Checkpoint, type Leg } from './model.mts';
import type { RunRecord } from './record.mts';
import { heldByDrive } from './rules/checkpoint.mts';
import { lineDigests, liveDigest, type LiveLine } from './rules/live.mts';
import { sameHeads } from './rules/merge.mts';
import { publication, type Publication } from './rules/publication.mts';
import { GATE_LOOP, NO_ROUND, roundsLeftOf } from './rules/rounds.mts';
import { remainingNodes, view, type Finding, type GateRound, type State } from './view.mts';

export type { State };

/** A step the record will not take, with the reason a person or a session can act on. */
export class Refused extends Error {}

/** The latest gate round of the pass, as the gate wrote it, or null. */
export const gate = (record: RunRecord): GateRound | null => view(record).latest;

export const nextLeg = (record: RunRecord): Leg | null => view(record).nextLeg;
export const checkpointDue = (record: RunRecord): Checkpoint | null => view(record).checkpointDue;
export const waitingAt = (record: RunRecord): Checkpoint | null => view(record).waitingAt;
export const state = (record: RunRecord): State => view(record).state;

export function checkpoint(record: RunRecord, which: Checkpoint): void {
  const due = view(record).checkpointDue;
  if (due !== which) throw new Refused(due ? `the checkpoint due is ${due}, not ${which}` : `no ${which} checkpoint is due`);
  record.append('checkpoint', { checkpoint: which });
}

/** A drive's run takes its answers from the drive's ingest alone: nobody is at the command line to give the developer's. */
function drivenRefusal(record: RunRecord, by: By | Approver, instead: string): void {
  if (record.drive !== null && by === 'developer') {
    throw new Refused(`${record.key} is a ticket of the drive ${record.drive}, and no person answers at its command line: ${instead}`);
  }
}

/** The developer's answer at a checkpoint: what the planner or the fixer should do differently. */
export function note(record: RunRecord, text: string, by: By): void {
  drivenRefusal(record, by, 'its answers are taken by `drive.mts ingest`');
  const at = view(record).waitingAt;
  if (!at) throw new Refused('a note is the developer\'s answer at a checkpoint, and the run is at none');
  record.append('developer-note', { checkpoint: at, text, by });
}

/** Leave a finding unfixed on the answerer's word; it stays under Still open with the reason. */
export function dismiss(record: RunRecord, id: string, why: string, by: By): void {
  drivenRefusal(record, by, 'its answers are taken by `drive.mts ingest`');
  const v = view(record);
  if (v.waitingAt !== 'findings') throw new Refused('a finding is dismissed at the findings checkpoint only, by the developer');
  if (!v.open().some((f) => f.id === id)) throw new Refused(`${id} is not an open finding of ${record.key}`);
  record.append('dismissed', { id, why, by });
}

/**
 * Answer a question the verifier sent back: the finding is then upheld and the fixer is handed the decision. With no fix
 * round left it stays under Still open, since the rounds are the rounds rule's to give.
 */
export function decide(record: RunRecord, id: string, decision: string, by: By): void {
  drivenRefusal(record, by, 'its answers are taken by `drive.mts ingest`');
  const v = view(record);
  if (v.waitingAt !== 'findings') throw new Refused('a question is decided at the findings checkpoint only');
  if (!v.questions.some((f) => f.id === id)) throw new Refused(`${id} is not an open question of ${record.key}`);
  record.append('decided', { id, decision, by });
}

const handed = (f: Finding) => ({ id: f.id, node: f.node, agent: f.agent, repo: f.repo, severity: f.severity, where: f.where, what: f.what, ...(f.decision === undefined ? {} : { decision: f.decision }) });

/** Why the parsed live lines may not run, or null: they run only as the developer approved them, whatever the ticket says. */
function liveRefusal(record: RunRecord, live: LiveLine[]): string | null {
  if (!live.length) return null;
  const { approval: approved } = view(record).live;
  const approves = record.drive === null
    ? `\`run-record.mts approve-live ${shellWord(record.key)} <digest>\` approves them`
    : `\`drive.mts approve ${shellWord(record.drive)} ${shellWord(record.key)}\` approves them from what the drive posted`;
  const show = `\`item.mts live --brief ${shellWord(record.paths.brief)}\` shows them, ${approves}`;
  if (!approved) return `the live checks of ${record.key} were never approved: ${show}`;
  if (approved.digest === liveDigest(live)) return null;
  const was = approved.lines;
  const now = lineDigests(live);
  const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((id) => was[id] !== now[id]);
  return `the live checks of ${record.key} differ from what ${approved.by} approved: ${changed.join(' ') || 'their lines'}; ${show}`;
}

/** An approval of the live lines the brief states, pinned by their digest; refused for a digest the brief does not hold, and from the command line on a drive's run, which `drive.mts approve` approves from what the drive posted. */
export function approveLive(record: RunRecord, digest: string, by: Approver = 'developer'): void {
  drivenRefusal(record, by, 'its live checks are approved by `drive.mts approve`, from what the drive posted');
  if (!fs.existsSync(record.paths.brief)) throw new Refused(`${record.key} has no brief to approve live checks of`);
  const { live } = design(fs.readFileSync(record.paths.brief, 'utf-8'));
  if (!live.length) throw new Refused(`${record.key} states no live checks: nothing to approve`);
  if (liveDigest(live) !== digest) throw new Refused(`${digest} is not the digest of ${record.key}'s live checks as the brief states them: \`item.mts live --brief ${shellWord(record.paths.brief)}\` prints it`);
  record.append('live-approved', { digest, lines: lineDigests(live), by });
}

/**
 * The arguments of the next launch, drawn once: the workflow is started with exactly these, and ingest refuses
 * a launch started with others. A launch printed and never started is printed again. A leg left unfinished is a
 * new launch drawn from the record as it stands, its rounds spent and its steps done, since a workflow can be
 * resumed only in the session that started it.
 */
export function args(record: RunRecord, scripts: string): Record<string, unknown> {
  let v = view(record);
  if (v.ended) throw new Refused(`${record.key} is ${v.ended}`);
  if (!v.live.recorded && fs.existsSync(record.paths.brief)) {
    const { live, openPoints } = design(fs.readFileSync(record.paths.brief, 'utf-8'));
    const refusal = liveRefusal(record, live);
    if (refusal) throw new Refused(refusal);
    record.append('live-lines', { lines: live, open: openPoints });
    v = view(record);
  }
  const last = v.launch;
  const noBrief = missingBrief(record);
  if (!last && noBrief) throw new Refused(noBrief);
  if (last && !last.ingested && !last.started) return last.event.args;
  if (last && !last.ingested) throw new Refused(`launch ${last.event.id} has not been ingested: \`run-record.mts ingest ${shellWord(record.key)}\` first`);
  if (v.checkpointDue) throw new Refused(`the ${v.checkpointDue} checkpoint is due: \`run-record.mts checkpoint ${shellWord(record.key)} ${v.checkpointDue}\`, and ${afterCheckpoint(record)}`);
  const leg = v.nextLeg;
  if (leg === null) throw new Refused(`nothing is left for the workflow: publish, then \`run-record.mts close ${shellWord(record.key)}\``);
  if (!v.repos.length) throw new Refused(`no worktree is recorded: \`run-record.mts worktrees ${shellWord(record.key)}\` first`);
  const id = crypto.randomBytes(6).toString('hex');
  // The plan leg always plans: a replan is asked for after the first plan finished its node.
  const remaining = leg === 'build' ? v.remaining : { steps: [], gate: false, checks: [], verify: [] };
  const nodes = leg === 'build' ? remainingNodes(remaining).filter((node) => node !== 'verdicts') : [...LEG_NODES[leg]];
  const built: Record<string, unknown> = {
    key: record.key,
    launch: id,
    leg,
    nodes,
    kind: v.terms.kind,
    rounds: v.terms.rounds,
    folder: record.folder,
    scripts,
    repos: v.repos,
    paths: { brief: record.paths.brief, plan: record.paths.plan, gate: record.paths.gate, ws: record.paths.ws },
    plan: v.plan,
    remaining: { steps: remaining.steps, gate: remaining.gate, checks: remaining.checks, verify: remaining.verify.map(handed) },
    findings: v.fixable().map(handed),
    live: v.live.lines,
    gate: v.latest ? { round: v.latest.round, green: v.latest.green, redOnChange: v.redOnChange } : null,
    counters: {
      gateRound: record.roundsEver(),
      rounds: Object.fromEntries([GATE_LOOP, ...CHECK_NODES].map((loop) => [loop, v.rounds(loop)])),
      last: Object.fromEntries([GATE_LOOP, ...CHECK_NODES].map((loop) => [loop, v.lastRounds[loop] ?? NO_ROUND])),
    },
    notes: { plan: v.developerNotes.plan, fix: v.developerNotes.findings },
    refusal: leg === 'plan' ? v.planRefusal ?? [] : [],
  };
  record.append('launch', { id, leg, args: built });
  return built;
}

/** Whether the pass's latest gate round ran on the commit each worktree is at now. */
export function gateOnHead(record: RunRecord, heads: Record<string, string>): boolean {
  const last = view(record).latest;
  return last !== null && sameHeads(last.heads ?? {}, heads);
}

/** How the run publishes with its worktrees at `heads`: ready, as a draft, or not yet. */
export function publicationOf(record: RunRecord, heads: Record<string, string>): Publication {
  const v = view(record);
  const gate = v.latest && { onHead: gateOnHead(record, heads), green: v.latest.green, redOnChange: v.redOnChange };
  const live = { red: v.live.red.length + v.live.environment.length > 0, mayFix: v.nodesToFix.includes('live') };
  return publication(gate, v.roundFacts(GATE_LOOP), v.terms.rounds, live);
}

/** Why a worktree of the run may not be pushed yet, or null. */
export function pushRefusal(record: RunRecord, heads: Record<string, string>): string | null {
  const { publish, why } = publicationOf(record, heads);
  if (publish !== 'wait') return null;
  if (why === 'not-on-head') return `the gate has not run on HEAD: \`gate.mts round ${shellWord(record.key)}\` first`;
  if (why === 'live-red') return `a live line is red and ${roundsLeftOf(view(record).rounds('live'), view(record).terms.rounds)} of its fix rounds are left: ${lowerFirst(next(record))}`;
  const v = view(record);
  return `the gate is red and ${roundsLeftOf(v.rounds(GATE_LOOP), v.terms.rounds)} of its fix rounds are left: ${lowerFirst(next(record))}`;
}

/** Why a pull request may not be opened yet, or null: every node before publish has finished. */
export function publishRefusal(record: RunRecord): string | null {
  const v = view(record);
  const due = ORDER.filter((node) => !SESSION_NODES.includes(node) && !v.finished(node));
  return due.length ? `${due.join(', ')} ${due.length === 1 ? 'has' : 'have'} not finished: ${lowerFirst(next(record))}` : null;
}

/** Why the pass cannot close; empty when it can. `text` is the pull request's Still open. */
export function closeProblems(record: RunRecord, text: string, heads: Record<string, string>): string[] {
  const v = view(record);
  const problems: string[] = [];
  if (v.state !== 'finished') problems.push(`the run is not ${v.state === 'waiting' ? 'past its checkpoint' : 'finished'}: ${lowerFirst(next(record))}`);
  const unnamed = v.findings.filter((f) => f.open || f.dismissed !== undefined).filter((f) => !new RegExp(`\\b${f.id}\\b`).test(text)).map((f) => f.id);
  if (unnamed.length) problems.push(`still open and not named under Still open: ${unnamed.join(' ')}`);
  // The steps run in the worktree, so a file the seal left out was there for them and is not in the HEAD the result names.
  const left = v.latest?.left ?? [];
  if (left.length) problems.push(`the gate ran with new files that are in no commit: ${left.join(', ')}. Commit or delete each, then \`gate.mts round ${shellWord(record.key)}\``);
  if (!gateOnHead(record, heads)) problems.push(`the gate has not run to its end on HEAD: \`gate.mts round ${shellWord(record.key)}\``);
  // A gate still red once its rounds are spent publishes, but never unsaid: each red step is named for the reader.
  const red = [...(v.latest?.problems ?? []), ...(v.latest?.environment ?? [])];
  const unsaid = red.filter((s) => !namesStep(text, s)).map((s) => `${s.repo} ${s.step}`);
  const unsaidLive = v.live.environment.filter((e) => !new RegExp(word(e.line.id)).test(text)).map((e) => e.line.id);
  if (v.state === 'finished' && unsaidLive.length) problems.push(`a live line is red by its environment and not named under Still open: ${unsaidLive.join(' ')}`);
  if (v.state === 'finished' && unsaid.length) problems.push(`the gate is red and not named under Still open: ${unsaid.join(', ')}`);
  return problems;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A name as a whole word: one may start with a dot or a dash, and a sentence may end right after it. */
const word = (name: string) => `(?<![\\w.-])${escaped(name)}(?![\\w-])`;

/** Whether a line of Still open names the step red in the repository. */
export const namesStep = (text: string, red: { repo: string; step: string }) => new RegExp(`${word(red.repo)}[^\\n]*${word(red.step)}`).test(text);

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** What a drive's run lacks while it has no brief: the steps of its start that follow `worktrees`, which a session that died there takes up again. */
const missingBrief = (record: RunRecord): string | null =>
  record.drive === null || fs.existsSync(record.paths.brief)
    ? null
    : `${record.key} is a ticket of the drive ${record.drive} and has no brief: \`item.mts resolve --for build --drive ${shellWord(record.drive)} ${shellWord(record.key)} --brief ${shellWord(record.paths.brief)}\` writes it, then \`drive.mts approve ${shellWord(record.drive)} ${shellWord(record.key)}\` when the drive posted live lines for the ticket`;

/** What follows a taken checkpoint: a person answers it, or the drive the run belongs to. */
const afterCheckpoint = (record: RunRecord): string =>
  record.drive === null ? 'stop for the developer' : `follow \`drive.mts next ${shellWord(record.drive)}\`, which names who answers it`;

/** What is due now, for a session that lost its place. */
export function next(record: RunRecord): string {
  const v = view(record);
  if (v.ended) return `${record.key} is ${v.ended}.`;
  const refused = v.planRefusal && `The plan was refused: ${v.planRefusal.join('; ')}.`;
  const held = heldByDrive({
    drive: record.drive !== null,
    waitingAt: v.waitingAt,
    planRefused: v.planRefusal !== null,
    planAnswered: v.planAnswered,
    questions: v.questions.length > 0,
  });
  if (record.drive !== null && held) {
    return `Waiting at the ${v.waitingAt} checkpoint of the drive ${record.drive}, which answers it${v.waitingAt === 'findings' ? `:\n${stillOpen(record)}\n` : '. '}\`drive.mts next ${shellWord(record.drive)}\` says what is due.`;
  }
  const at = record.drive !== null || v.nextLeg === null ? null : v.waitingAt;
  if (at === 'plan' && refused) return `Waiting at the plan checkpoint. ${refused} With the developer's answer, \`run-record.mts note ${shellWord(record.key)} "<what the planner should do>"\`; then \`run-record.mts args ${shellWord(record.key)}\` and launch the plan again, as a new launch, never a resume of the refused one.`;
  if (at === 'plan') return `Waiting at the plan checkpoint. Approved: \`run-record.mts args ${shellWord(record.key)}\` and launch. Otherwise \`run-record.mts note ${shellWord(record.key)} "<what to change>"\`, then launch the plan again.`;
  if (at === 'findings') return `Waiting at the findings checkpoint:\n${stillOpen(record)}\n\`run-record.mts dismiss ${shellWord(record.key)} <id> "<why>"\`, \`decide ${shellWord(record.key)} <id> "<decision>"\` for a question${v.nextLeg === null ? '.' : `, or \`note\` for the fixer, then \`run-record.mts args ${shellWord(record.key)}\` and launch.`}`;
  const last = v.launch;
  const call = `${PLUGIN}:${WORKFLOW}`;
  if (last && !last.ingested && !last.started) return `Launch ${last.event.id} (${last.event.leg}) was printed and never started: \`run-record.mts args ${shellWord(record.key)}\` prints its arguments again; start ${call} with them.`;
  if (last && !last.ingested) return `Launch ${last.event.id} (${last.event.leg}) is not ingested: \`run-record.mts ingest ${shellWord(record.key)}\`.`;
  if (v.checkpointDue && refused) return `${refused} The plan checkpoint is due: \`run-record.mts checkpoint ${shellWord(record.key)} plan\`, then ${afterCheckpoint(record)}.`;
  if (last && !v.complete(last.event.leg)) return `The ${last.event.leg} leg stopped before it finished: launch it again, starting ${call} with the arguments \`run-record.mts args ${shellWord(record.key)}\` prints.`;
  if (!v.repos.length) return `No worktree is recorded: \`run-record.mts worktrees ${shellWord(record.key)}\` cuts one per repository, on branch ${record.branch}.`;
  const noBrief = missingBrief(record);
  if (!last && noBrief) return `${noBrief[0]!.toUpperCase()}${noBrief.slice(1)}.`;
  if (v.checkpointDue) return `The ${v.checkpointDue} checkpoint is due: \`run-record.mts checkpoint ${shellWord(record.key)} ${v.checkpointDue}\`, then ${afterCheckpoint(record)}.`;
  return v.nextLeg
    ? `Launch the ${v.nextLeg} leg: start ${call} with the arguments \`run-record.mts args ${shellWord(record.key)}\` prints.`
    : `Nothing is left for the workflow: publish, then \`run-record.mts close ${shellWord(record.key)} <still-open-file>\`.`;
}
