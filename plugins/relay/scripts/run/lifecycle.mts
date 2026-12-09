// What a session may do with a pass, and what it is told to do next: print
// what a start of the workflow is handed, take the developer's approval, note
// or dismissal where the run waits, and close. Every decision here reads the
// pass's view, which runs the run's own flow; nothing here states the order
// of a run or folds the record's events itself.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Handed } from '../../workflows/src/args.mts';
import { design } from '../resolver.mts';
import { stillOpen } from './findings.mts';
import { PLUGIN, WORKFLOW, shellWord, type Approver, type By } from './model.mts';
import type { RunRecord } from './record.mts';
import { lineDigests, liveDigest, type LiveLine } from './rules/live.mts';
import { holds } from './rules/proof.mts';
import { publication, type Publication } from './rules/publication.mts';
import { GATE_LOOP, roundsLeftOf } from './rules/rounds.mts';
import { nodesOf, view, type GateRound, type State } from './view.mts';

export type { State };

/** A step the record will not take, with the reason a person or a session can act on. */
export class Refused extends Error {}

/** The latest gate round of the pass, as the gate wrote it, or null. */
export const gate = (record: RunRecord): GateRound | null => view(record).latest;

export const state = (record: RunRecord): State => view(record).state;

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
  if (!at) throw new Refused('a note is the developer\'s answer at a checkpoint, and the run waits at none');
  record.append('developer-note', { checkpoint: at, text, by });
}

/** The developer's word to go on from the checkpoint the run waits at: the plan as it stands, or the fix rounds. */
export function approve(record: RunRecord): void {
  drivenRefusal(record, 'developer', 'the drive answers its checkpoints');
  const v = view(record);
  if (!v.waitingAt) throw new Refused(`${record.key} waits at no checkpoint: ${lowerFirst(next(record))}`);
  if (v.planRefusal) throw new Refused(`the plan was refused, so approving it would have it refused again: \`run-record.mts note ${shellWord(record.key)} "<what the planner should do>"\` answers it`);
  record.append('approved', { checkpoint: v.waitingAt, by: 'developer' });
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
 * What a start of the workflow is handed: the run's one launch id and the terms its first launch fixed, whether this
 * start stops for a person, and the answers the run holds. Every start runs the flow from the top over them, so a run
 * that stopped, in this session or another, is started again with whatever arguments this prints now.
 */
export function args(record: RunRecord, scripts: string, straight = false): Record<string, unknown> {
  let v = view(record);
  if (v.ended) throw new Refused(`${record.key} is ${v.ended}`);
  if (!v.repos.length) throw new Refused(`no worktree is recorded: \`run-record.mts worktrees ${shellWord(record.key)}\` first`);
  const noBrief = missingBrief(record);
  if (noBrief) throw new Refused(noBrief);
  if (!v.live.recorded && fs.existsSync(record.paths.brief)) {
    const { live, openPoints } = design(fs.readFileSync(record.paths.brief, 'utf-8'));
    const refusal = liveRefusal(record, live);
    if (refusal) throw new Refused(refusal);
    record.append('live-lines', { lines: live, open: openPoints });
    v = view(record);
  }
  if (v.progress.done) throw new Refused(`nothing is left for the workflow: publish, then \`run-record.mts close ${shellWord(record.key)}\``);
  if (!v.launch) {
    record.append('launch', { id: crypto.randomBytes(6).toString('hex'), nodes: nodesOf(v.live.lines), rounds: v.terms.rounds });
    v = view(record);
  }
  const input = v.input(scripts, straight);
  const waiting = v.progressFor(straight).wait;
  if (waiting) throw new Refused(`the run waits at the ${waiting.checkpoint} checkpoint for an answer: ${lowerFirst(next(record))}`);
  return { ...input, handed: input.handed.map(projected) };
}

/** What the flow steers by in an answer, and no more: the workflow is handed it in its arguments. A low finding keeps its place, which names each finding after it. */
function projected(h: Handed): Handed {
  if (!('label' in h)) return h;
  const { notes: _notes, notRun: _notRun, why: _why, summary, ...rest } = h.answer;
  return { label: h.label, answer: h.label.startsWith('plan:') ? { ...rest, summary } : rest };
}

/** Whether the pass's latest gate round ran on the content each worktree holds now. */
export function gateOnContent(record: RunRecord, contents: Record<string, string>): boolean {
  const last = view(record).latest;
  return holds(last?.contents, contents);
}

/** How the run publishes with its worktrees holding `contents`: ready, as a draft, or not yet. */
export function publicationOf(record: RunRecord, contents: Record<string, string>): Publication {
  const v = view(record);
  const gate = v.latest && { onContent: gateOnContent(record, contents), green: v.latest.green, redOnChange: v.redOnChange };
  const live = { red: v.live.red.length + v.live.environment.length > 0, mayFix: v.nodesToFix.includes('live') };
  return publication(gate, v.roundFacts(GATE_LOOP), v.terms.rounds, live, v.proofHalt === null);
}

/** Why a worktree of the run may not be published yet, or null. */
export function pushRefusal(record: RunRecord, contents: Record<string, string>): string | null {
  const { publish, why } = publicationOf(record, contents);
  if (publish !== 'wait') return null;
  if (why === 'not-on-content') return `the gate has not run on the worktrees' content as it stands: \`gate.mts round ${shellWord(record.key)}\`, then do what \`run-record.mts next ${shellWord(record.key)}\` names until it says to publish`;
  if (why === 'live-red') return `a live line is red and ${roundsLeftOf(view(record).rounds('live'), view(record).terms.rounds)} of its fix rounds are left: ${lowerFirst(next(record))}`;
  const v = view(record);
  return `the gate is red and ${roundsLeftOf(v.rounds(GATE_LOOP), v.terms.rounds)} of its fix rounds are left: ${lowerFirst(next(record))}`;
}

/** Why a pull request may not be opened yet, or null: the run's flow ran to its end. */
export function publishRefusal(record: RunRecord): string | null {
  const v = view(record);
  return v.progress.done ? null : `the run has not finished: ${lowerFirst(next(record))}`;
}

/** Why the pass cannot close; empty when it can. `text` is the pull request's Still open. */
export function closeProblems(record: RunRecord, text: string, contents: Record<string, string>): string[] {
  const v = view(record);
  const problems: string[] = [];
  if (v.state !== 'finished') problems.push(`the run is not ${v.state === 'waiting' ? 'past its checkpoint' : 'finished'}: ${lowerFirst(next(record))}`);
  const unnamed = v.findings.filter((f) => f.open || f.dismissed !== undefined).filter((f) => !new RegExp(`\\b${f.id}\\b`).test(text)).map((f) => f.id);
  if (unnamed.length) problems.push(`still open and not named under Still open: ${unnamed.join(' ')}`);
  if (!gateOnContent(record, contents)) problems.push(`the gate has not run to its end on the worktrees' content: \`gate.mts round ${shellWord(record.key)}\``);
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

/** What is due now, for a session that lost its place. */
export function next(record: RunRecord): string {
  const v = view(record);
  const named = shellWord(record.key);
  if (v.ended) return `${record.key} is ${v.ended}.`;
  if (!v.repos.length) return `No worktree is recorded: \`run-record.mts worktrees ${named}\` cuts one per repository, on branch ${record.branch}.`;
  const noBrief = missingBrief(record);
  if (noBrief) return `${noBrief[0]!.toUpperCase()}${noBrief.slice(1)}.`;
  const launch = `start ${PLUGIN}:${WORKFLOW} with the arguments \`run-record.mts args ${named}\` prints`;
  const wait = v.progress.wait;
  const refused = v.planRefusal && `The plan was refused: ${v.planRefusal.join('; ')}.`;
  if (wait && record.drive !== null) {
    return `Waiting at the ${wait.checkpoint} checkpoint of the drive ${record.drive}, which answers it${wait.checkpoint === 'findings' ? `:\n${stillOpen(record)}\n` : '. '}\`drive.mts next ${shellWord(record.drive)}\` says what is due.`;
  }
  if (wait?.checkpoint === 'plan' && refused) return `Waiting at the plan checkpoint. ${refused} With the developer's answer, \`run-record.mts note ${named} "<what the planner should do>"\`; then ${launch}.`;
  const straight = `; a start with \`--straight\` goes on without the developer's answer`;
  if (wait?.checkpoint === 'plan') return `Waiting at the plan checkpoint: \`run-record.mts plan ${named}\` shows it. Approved, \`run-record.mts approve ${named}\`; otherwise \`run-record.mts note ${named} "<what to change>"\`. Then ${launch}${straight}.`;
  if (wait?.checkpoint === 'findings') return `Waiting at the findings checkpoint:\n${stillOpen(record)}\n\`run-record.mts dismiss ${named} <id> "<why>"\`, \`decide ${named} <id> "<decision>"\` for a question, or \`note\` for the fixer; then \`run-record.mts approve ${named}\` and ${launch}${straight}.`;
  if (!v.progress.done) {
    const asks = v.progress.next.length ? ` It asks ${v.progress.next.join(' ')}, and no step with an answer again.` : '';
    const notTaken = v.refused.length ? `\nNot taken:\n${v.refused.map((r) => `- ${r}`).join('\n')}` : '';
    return `The run goes on from the top: ${launch}.${asks}${notTaken}`;
  }
  return `Nothing is left for the workflow: publish, then \`run-record.mts close ${named} <still-open-file>\`.`;
}
