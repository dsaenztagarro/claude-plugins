// Takes a launch's answers into the record. The hooks write each agent's
// answer down as it arrives; nothing counts until ingest has vouched for the
// launch and read the answers back.
//
// Ingest trusts an agent for what only it can say: a plan, a finding, a
// verdict. It takes from elsewhere what an agent could misreport: whether a
// fix round moved anything comes from the seal's content hashes, and a gate
// round's result from the file the gate wrote.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { LOCATION, findings as allFindings } from './findings.mts';
import { gateResult, launch as latestLaunch, Refused } from './lifecycle.mts';
import { BLOCKING, MAX_NOTES, NODE_RECHECKER, SEVERITIES, PLUGIN, WORKFLOW, agentTypeOf, dueIn, isCheckNode, parseLabel, placeOf, type Label } from './model.mts';
import type { Event, RunRecord } from './record.mts';

const canonical = (value: unknown): string => JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);

/** A script's identity whatever line endings a checkout gave it. */
export const scriptHash = (text: string) => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

/**
 * Why the latest launch cannot be trusted, or null. The workflow that ran must be the one this plugin ships,
 * started with the arguments the record printed: a script edited on the way, or arguments changed by hand,
 * would decide the run's order outside the record.
 */
export function vouch(record: RunRecord, shipped: string): string | null {
  const last = latestLaunch(record);
  if (!last) return 'no launch is recorded: `run-record.mts args` prints one';
  const started = record.pass().findLast((e) => e.event === 'workflow-started' && e.args?.launch === last.launch.id);
  if (!started) return `no workflow was started with launch ${last.launch.id}`;
  const named = started.name === `${PLUGIN}:${WORKFLOW}`;
  const same = typeof started.sha256 === 'string' && fs.existsSync(shipped) && started.sha256 === scriptHash(fs.readFileSync(shipped, 'utf-8'));
  if (!named && !same) return `launch ${last.launch.id} ran a script that is not the ${PLUGIN}:${WORKFLOW} this plugin ships`;
  if (canonical(started.args) !== canonical(last.launch.args)) return `launch ${last.launch.id} was started with arguments other than the ones the record printed`;
  return null;
}

interface Answer { label: Label; text: string; output: any; index: number }

/** The launch's answers not yet taken: per label, the latest from the agent type the label names. */
function answers(record: RunRecord, launch: Event): { taken: Answer[]; refused: string[] } {
  const pass = record.pass();
  const from = pass.findLastIndex((e) => e.event === 'ingested' && e.launch === launch.id);
  const byLabel = new Map<string, Answer>();
  const refused: string[] = [];
  pass.forEach((e, index) => {
    if (e.event !== 'answer' || index <= from || e.output?.launch !== launch.id) return;
    const label = parseLabel(String(e.output?.label ?? ''));
    if (!label) return void refused.push(`${e.output?.label ?? 'an answer with no label'}: no label of this run`);
    if (e.agentType !== agentTypeOf(label)) return void refused.push(`${e.output.label}: answered by ${e.agentType}, not ${agentTypeOf(label)}`);
    if (label.kind === 'recheck') {
      const node = label.parts.node!;
      const due = isCheckNode(node) ? `${PLUGIN}:${NODE_RECHECKER[node]}` : null;
      if (e.agentType !== due) return void refused.push(`${e.output.label}: ${node} is rechecked by ${due ?? 'no agent'}, not ${e.agentType}`);
    }
    byLabel.set(e.output.label, { label, text: e.output.label, output: e.output, index });
  });
  return { taken: [...byLabel.values()].sort((a, b) => a.index - b.index), refused };
}

const isList = (value: unknown) => value === undefined || Array.isArray(value);
const isObject = (value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** What is wrong with an answer's shape, or null: a malformed answer is refused whole, before any of it is recorded. */
function malformed(kind: string, out: any): string | null {
  switch (kind) {
    case 'plan':
    case 'replan':
      return Array.isArray(out.steps) && out.steps.length ? null : 'a plan has steps';
    case 'check':
      if (!isList(out.findings)) return 'findings is not a list';
      if (!isList(out.notes)) return 'notes is not a list';
      if (![...(out.findings ?? []), ...(out.notes ?? [])].every(isObject)) return 'a finding is not an object';
      {
        const off = (out.findings ?? []).find((f: any) => !(SEVERITIES as readonly unknown[]).includes(f.severity));
        return off ? `a severity is ${SEVERITIES.join(', ').replace(/, (?=[^,]*$)/, ' or ')}, not ${off.severity}` : null;
      }
    case 'verdict':
      if (!isObject(out.verdicts)) return 'verdicts is not an object';
      return Object.values(out.verdicts).every(isObject) ? null : 'a verdict is not an object';
    case 'recheck':
      return Array.isArray(out.answers) && out.answers.every(isObject) ? null : 'answers is not a list of answers';
    default:
      return null;
  }
}

/** Whether content moved between a fix round's answer and the seal that followed it; nothing sealed moved nothing. */
function movedAfter(record: RunRecord, index: number): boolean {
  const seal = record.pass().slice(index + 1).find((e) => e.event === 'seal');
  return seal !== undefined && seal.moved.length > 0;
}

export interface Ingested { took: string[]; refused: string[]; unfinished: string[] }

export function ingest(record: RunRecord, shipped: string): Ingested {
  const refusal = vouch(record, shipped);
  if (refusal) throw new Refused(refusal);
  const launch = latestLaunch(record)!.launch;
  const { taken, refused } = answers(record, launch);
  const took: string[] = [];
  const repos = record.repos().map((r) => r.name);
  const handed = new Map<string, string>((launch.args.findings as { id: string; node: string }[]).map((f) => [f.id, f.node]));
  let count = record.of('finding').length;

  for (const answer of taken) {
    const { kind, parts } = answer.label;
    const out = answer.output;
    const wrong = malformed(kind, out);
    if (wrong) {
      refused.push(`${answer.text}: ${wrong}`);
      continue;
    }
    switch (kind) {
      case 'plan':
      case 'replan':
        record.append('plan', { plan: { summary: out.summary ?? '', steps: out.steps, ...(out.why ? { why: out.why } : {}) } });
        break;
      case 'implement':
        record.append('step-done', { step: Number(parts.step), agent: parts.agent, repo: parts.repo });
        break;
      case 'gate': {
        const result = gateResult(record, Number(parts.round));
        if (!result) {
          refused.push(`${answer.text}: the gate wrote no result for round ${parts.round}`);
          continue;
        }
        record.append('gate-round', { round: result.round, green: result.green, problems: result.problems, environment: result.environment, heads: result.heads, moved: result.moved, left: result.left });
        break;
      }
      case 'check': {
        const node = parts.node!;
        const fresh: any[] = [...(out.findings ?? [])];
        const blocking = (f: any) => (BLOCKING as readonly string[]).includes(f.severity);
        const low = [...fresh.filter((f) => !blocking(f)), ...(out.notes ?? [])];
        fresh.forEach((f, index) => {
          if (!blocking(f)) return;
          const place = placeOf({ node, agent: parts.agent!, repo: parts.repo!, index });
          record.append('finding', { id: `F${++count}`, place, node, agent: parts.agent, repo: parts.repo, severity: f.severity, where: f.where, what: f.what });
        });
        for (const n of low.slice(0, MAX_NOTES)) record.append('note-finding', { node, agent: parts.agent, where: n.where, what: n.what });
        record.append('checked', { node, agent: parts.agent, repo: parts.repo, ...(out.notRun ? { notRun: out.notRun } : {}) });
        break;
      }
      case 'verdict':
        for (const [named, v] of Object.entries<any>(out.verdicts ?? {})) {
          const id: string | undefined = record.of('finding').find((e) => e.id === named || e.place === named)?.id;
          if (!id || !allFindings(record).some((f) => f.id === id && f.open)) continue;
          if (v.refutedBy && LOCATION.test(String(v.refutedBy))) record.append('verdict', { id, verdict: 'refuted', evidence: v.refutedBy });
          else if (v.needsDesign) record.append('verdict', { id, verdict: 'needs-design', question: v.needsDesign });
          else record.append('verdict', { id, verdict: 'holds' });
        }
        break;
      case 'fix':
        record.append('fix-round', { node: parts.node, round: Number(parts.round), moved: movedAfter(record, answer.index) });
        break;
      case 'recheck': {
        const fixIndex = taken.find((a) => a.label.kind === 'fix' && a.label.parts.node === parts.node && a.label.parts.round === parts.round)?.index
          ?? record.pass().findLastIndex((e) => e.event === 'answer' && e.output?.label === `fix:${parts.node}:${parts.round}`);
        const moved = fixIndex >= 0 && movedAfter(record, fixIndex);
        for (const a of out.answers ?? []) {
          if (handed.get(a.id) !== parts.node) continue;
          record.append('recheck', { id: a.id, node: parts.node, round: Number(parts.round), status: a.status === 'fixed' && moved ? 'fixed' : 'open' });
        }
        break;
      }
    }
    took.push(answer.text);
  }

  const steps: unknown[] = record.last('plan')?.plan.steps ?? [];
  const done = new Set(record.of('step-done').map((e) => e.step));
  const finish = (node: string, when: boolean) => {
    if (when && !record.finished(node)) record.append('node-finished', { node });
  };
  finish('plan', record.last('plan') !== undefined);
  finish('implement', steps.length > 0 && steps.every((_, i) => done.has(i)));
  finish('verify', record.finished('implement') && record.of('gate-round').length > 0);
  const nodes: string[] = launch.args.nodes;
  for (const node of nodes.filter(isCheckNode)) {
    const answered = record.of('checked').filter((e) => e.node === node);
    finish(node, dueIn(node, repos).every((due) => answered.some((e) => e.agent === due.agent && e.repo === due.repo)));
  }
  const unfinished = nodes.filter((node) => node !== 'fix' && !record.finished(node));
  record.append('ingested', { launch: launch.id, took, refused });
  return { took, refused, unfinished };
}
