// Takes a launch's answers into the record. The hooks write each agent's
// answer down as it arrives; nothing counts until ingest has vouched for the
// launch and read the answers back.
//
// An answer is held whole to its kind's shape in the answer contract, the one
// the workflow handed the agent, before any of it is recorded.
//
// Ingest trusts an agent for what only it can say: a plan, a finding, a
// verdict, a recheck's answer. It records those as facts and judges nothing:
// whether a fix moved anything, and so whether a recheck's `fixed` stands, is
// the pass's view to read from the gate round that followed the fix.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { SCHEMAS, conforms, planProblems } from './answer-contract.mts';
import { LOCATION } from './findings.mts';
import { Refused } from './lifecycle.mts';
import { MAX_NOTES, NODE_RECHECKER, PLUGIN, isCheckNode } from './model.mts';
import { agentTypeOf, parseLabel, placeOf, type Label } from './labels.mts';
import type { Event, RunRecord } from './record.mts';
import { blocking } from './rules/blocking.mts';
import { describeRed } from './rules/live.mts';
import { gateResult, remainingNodes, view } from './view.mts';

export const canonical = (value: unknown): string => JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);

/** A script's identity whatever line endings a checkout gave it. */
export const scriptHash = (text: string) => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

/** A workflow this plugin ships: the name it is started by, and the bundled file that name stands for. */
export interface Workflow { name: string; file: string }

/**
 * Why the latest launch cannot be trusted, or null. The workflow that ran must be the one handed, which the plugin
 * ships, started with the arguments the record printed: a script edited on the way, or arguments changed by hand,
 * would decide the run's order outside the record.
 */
export const vouch = (record: RunRecord, workflow: Workflow): string | null => vouchLaunch(view(record).launch, workflow, 'run-record.mts args');

/** The same vouching for a launch held by any record: its latest launch event, and the workflow start that followed it. */
export function vouchLaunch(last: { event: Event; started: Event | null } | null, workflow: Workflow, printer: string): string | null {
  if (!last) return `no launch is recorded: \`${printer}\` prints one`;
  const started = last.started;
  if (!started) return `no workflow was started with launch ${last.event.id}`;
  const named = started.name === workflow.name;
  const same = typeof started.sha256 === 'string' && fs.existsSync(workflow.file) && started.sha256 === scriptHash(fs.readFileSync(workflow.file, 'utf-8'));
  if (!named && !same) return `launch ${last.event.id} ran a script that is not the ${workflow.name} this plugin ships`;
  if (canonical(started.args) !== canonical(last.event.args)) return `launch ${last.event.id} was started with arguments other than the ones the record printed`;
  return null;
}

/** An answer as the hook recorded it, with the content its agent saw when it answered, for a check. */
interface Answer { label: Label; text: string; output: any; index: number; content?: Record<string, string> }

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
    byLabel.set(e.output.label, { label, text: e.output.label, output: e.output, index, ...(e.content ? { content: e.content } : {}) });
  });
  return { taken: [...byLabel.values()].sort((a, b) => a.index - b.index), refused };
}

export interface Ingested { took: string[]; refused: string[]; unfinished: string[] }

export function ingest(record: RunRecord, workflow: Workflow): Ingested {
  const refusal = vouch(record, workflow);
  if (refusal) throw new Refused(refusal);
  const launch = view(record).launch!.event;
  const { taken, refused } = answers(record, launch);
  const took: string[] = [];
  const handed = new Map<string, string>((launch.args.findings as { id: string; node: string }[]).map((f) => [f.id, f.node]));
  let count = view(record).findings.length;

  for (const answer of taken) {
    const { kind, parts } = answer.label;
    const out = answer.output;
    const wrong = conforms(SCHEMAS[kind], out);
    if (wrong) {
      refused.push(`${answer.text}: ${wrong}`);
      if (kind === 'plan' || kind === 'replan') record.append('plan-refused', { launch: launch.id, problems: [wrong] });
      continue;
    }
    switch (kind) {
      case 'plan':
      case 'replan': {
        const broken = planProblems(out.steps, view(record).repos.map((r) => r.name));
        if (broken.length) {
          refused.push(`${answer.text}: ${broken.join('; ')}`);
          record.append('plan-refused', { launch: launch.id, problems: broken });
          continue;
        }
        record.append('plan', { plan: { summary: out.summary, steps: out.steps, ...(out.why ? { why: out.why } : {}) } });
        break;
      }
      case 'implement':
        record.append('step-done', { step: Number(parts.step), agent: parts.agent, repo: parts.repo });
        break;
      case 'gate': {
        const result = gateResult(record, Number(parts.round));
        if (!result) {
          refused.push(`${answer.text}: the gate wrote no result for round ${parts.round}`);
          continue;
        }
        break;
      }
      case 'check': {
        const node = parts.node!;
        if (node === 'live') {
          // A live finding is what a recorded run shows, never what the agent says of it: one per line red by its change that has none open.
          const v = view(record);
          v.live.red.filter((line) => !v.findings.some((f) => f.open && f.line === line.id)).forEach((line, index) => {
            const id = `F${++count}`;
            const place = placeOf({ node, agent: parts.agent!, repo: parts.repo!, index });
            record.append('finding', { id, place, launch: launch.id, node, agent: parts.agent, repo: parts.repo, severity: 'high', where: `live line ${line.id}`, what: describeRed(line, v.live.runs[line.id]!, record.pass().findLast((e) => e.event === 'live-ran' && e.line === line.id)!.n), line: line.id });
            record.append('verdict', { id, verdict: 'holds' });
          });
          record.append('checked', { node, agent: parts.agent, repo: parts.repo, ...(answer.content ? { content: answer.content } : {}) });
          break;
        }
        const fresh: any[] = [...(out.findings ?? [])];
        const low = [...fresh.filter((f) => !blocking(f)), ...(out.notes ?? [])];
        fresh.forEach((f, index) => {
          if (!blocking(f)) return;
          const place = placeOf({ node, agent: parts.agent!, repo: parts.repo!, index });
          record.append('finding', { id: `F${++count}`, place, launch: launch.id, node, agent: parts.agent, repo: parts.repo, severity: f.severity, where: f.where, what: f.what });
        });
        for (const n of low.slice(0, MAX_NOTES)) record.append('note-finding', { node, agent: parts.agent, where: n.where, what: n.what });
        record.append('checked', { node, agent: parts.agent, repo: parts.repo, ...(out.notRun ? { notRun: out.notRun } : {}), ...(answer.content ? { content: answer.content } : {}) });
        break;
      }
      case 'verdict':
        for (const [named, v] of Object.entries<any>(out.verdicts)) {
          // A place is the same in every launch that runs the check: it names only a finding this launch reported.
          const all = view(record).findings;
          const found = all.find((f) => f.id === named) ?? all.findLast((f) => f.place === named && f.launch === launch.id);
          if (!found?.open) continue;
          const id = found.id;
          if (v.refutedBy && LOCATION.test(String(v.refutedBy))) record.append('verdict', { id, verdict: 'refuted', evidence: v.refutedBy });
          else if (v.needsDesign) record.append('verdict', { id, verdict: 'needs-design', question: v.needsDesign });
          else record.append('verdict', { id, verdict: 'holds' });
        }
        break;
      case 'fix':
        record.append('fix-round', { node: parts.node, round: Number(parts.round) });
        break;
      case 'recheck': {
        for (const a of out.answers) {
          if (handed.get(a.id) !== parts.node) continue;
          // A live line is fixed when its recorded run on the content the gate last ran on passes, whatever the agent says.
          const v = view(record);
          const line = v.findings.find((f) => f.id === a.id)?.line;
          const status = parts.node === 'live' ? (line !== undefined && v.live.state[line] === 'green' ? 'fixed' : 'open') : a.status;
          record.append('recheck', { id: a.id, node: parts.node, round: Number(parts.round), status });
        }
        break;
      }
    }
    took.push(answer.text);
  }

  const after = view(record);
  const unfinished = launch.leg === 'build' ? remainingNodes(after.remaining) : launch.leg === 'plan' && !after.finished('plan') ? ['plan'] : [];
  record.append('ingested', { launch: launch.id, took, refused });
  return { took, refused, unfinished };
}
