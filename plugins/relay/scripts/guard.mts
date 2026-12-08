#!/usr/bin/env node

// The one script behind every hook of the plugin. It writes down what the
// record cannot see for itself: a build-nodes launch starting, each of its
// agents' answers and each agent stopping. And it holds a session and its
// agents to the run's rules: no hand edit of a file only the scripts write,
// no push, merge or stash write by a plugin agent, no push or pull request
// from the session but through the record's publish while a run is open, no
// fixer outside the workflow, and no turn ended with a launch left unread.
//
// A workflow's agents are not dispatched through the Agent tool, so an Agent
// call that names the fixer is always the session's own. An answer is matched
// to its run by the launch id it carries, never by the folder it came from.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contents } from './run/content.mts';
import { GitFailure } from './run/git.mts';
import { scriptHash } from './run/ingest.mts';
import { parseLabel } from './run/labels.mts';
import { driveView } from './run/drive-view.mts';
import { next as driveNext } from './run/drive.mts';
import { next } from './run/lifecycle.mts';
import { PLUGIN, shellWord } from './run/model.mts';
import { openDrives, openRuns, scriptOwned, type RunRecord } from './run/record.mts';
import { view } from './run/view.mts';

export type Decision = Record<string, unknown> | null;

const deny = (reason: string): Decision => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
const block = (reason: string): Decision => ({ decision: 'block', reason });

/** Whether an agent type is one of this plugin's agents. */
const ours = (agentType: unknown) => typeof agentType === 'string' && agentType.toLowerCase().startsWith(`${PLUGIN}:`);

const PUSH = /\bgit(?:\s+-[Cc]\s+\S+)*\s+push\b/;
// gh takes the repository flag between `pr` and its verb, with its value after a space or an equals sign.
const PR_FLAGS = String.raw`(?:\s+(?:--?[\w-]+(?:=\S*|\s+(?!-)\S+)?|-R\S+))*`;
const PR_MERGE = new RegExp(String.raw`\bgh\s+pr${PR_FLAGS}\s+merge\b`);
const PR_READY = new RegExp(String.raw`\bgh\s+pr${PR_FLAGS}\s+ready\b`);
// A pull request merged by whatever names it, and a branch merged into another by the repository's merges endpoint.
// Read on the text with its quote characters removed, so quoting the endpoint or a variable in it changes nothing.
const API_MERGE = /\/pulls\/[^/]+\/merge\b|(?:^|[\s\/])repos\/[^/\s]+\/[^/\s]+\/merges\b/;
// A merge, an auto-merge, a queued merge or a draft made ready, spelled as a GraphQL mutation; all but the draft merge, so an agent is refused them too.
const GRAPHQL_MERGE = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)\b/;
const GRAPHQL_READY = /\bmarkPullRequestReadyForReview\b/;
// What records the developer's word: a plugin agent never runs it.
// Read on `script`, where the record's path and a quoted verb survive; the verb follows the path, or a variable that holds it.
const VERBS = 'note|dismiss|decide|approve-live';
// The drive's verbs, all of which a plugin agent is refused but the ones that write nothing.
const DRIVE_VERBS = 'start|sync|estimate|next|run|approve|merge|epic-pr|merge-epic|signals|stop|resume|end|status|args|ingest|design-body|decisions-body|posted|probe|replan';
const DRIVE_READ_ONLY = new Set(['next', 'status', 'signals', 'estimate']);
// The word after the drive's script, or after a variable run by node: only a verb spelled out that reads is let through.
const DRIVE_WORD = /(?:\bdrive\.mts["']?|\bnode\s+(?:-\S+\s+)*["']?\$\{?\w+\}?["']?)[ \t]+([^\s;&|]+)/g;
const DEVELOPER_WORD = new RegExp(`(?:\\brun-record\\.mts["']?|\\bnode\\s+(?:-\\S+\\s+)*["']?\\$\\{?\\w+\\}?["']?)\\s+["']?(${VERBS})["']?(?![\\w-])`);
// The shell's way to the files only the scripts write (`scriptOwned`): the record file and the gate's results by name or by path below a run.
const RUN_FILES = /\brecord\.jsonl\b|\bgate[\\/]+(?:round|live)\.|\.relay[\\/]+runs[\\/]+[^\\/\s'"]+[\\/]+gate\b|\.relay[\\/]+drives[\\/]+[^\\/\s'"]+[\\/]+results\b/i;
// What only reads: a segment of a command that names those files and starts with one of these, without redirecting, writes nothing.
const READERS = new Set(['cat', 'tail', 'head', 'grep', 'ls', 'wc', 'jq']);
// The modules that write them, named by the plugin's own folder or by the variable that holds it, or imported by a relative path from an evaluated script.
const PLUGIN_ROOT = path.resolve(import.meta.dirname, '..').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RUN_MODULES = new RegExp(`(?:CLAUDE_PLUGIN_ROOT\\}?|${PLUGIN_ROOT})[\\\\/]+scripts[\\\\/]+run[\\\\/]|(?:\\s-e|\\s-p|--eval|--print|--import|\\bimport\\b|\\brequire\\b)[^\\n]*\\bscripts[\\\\/]+run[\\\\/]`, 'i');

/** Whether a command writes the record or the gate's results, or imports the modules that do. */
function writesRunFiles(text: string): boolean {
  if (RUN_MODULES.test(text)) return true;
  return text.split(/[;&|\n]+/).some((segment) => {
    if (!RUN_FILES.test(segment)) return false;
    const [word = ''] = segment.trim().replace(/^(?:\w+=\S*\s+)+/, '').split(/\s+/);
    return !READERS.has(word) || />/.test(segment.replace(/\d?>&\d/g, '')) || /\$\(|`/.test(segment);
  });
}
const STASH = /\bgit(?:\s+-[Cc]\s+\S+)*\s+stash\b(?!\s+(?:list|show)\b)/;
const PR_CREATE = /\bgh\s+pr\s+create\b/;
const GH_API = /\bgh\s+api\b/;
// A pull request opened through the API: a POST to a repository's pulls, which `gh api` makes once it is given a field.
// Read on the text with its quotes, since the endpoint is often quoted.
const API_PULLS = /\bgh\s+api\b(?![^\n]*(?:-X|--method)\s*=?\s*["']?GET\b)(?=[^\n]*(?:(?:-X|--method)\s*=?\s*["']?POST\b|\s(?:-[fF]|--field|--raw-field|--input)\b))[^\n]*\/pulls\b(?!\/)/;

/** The run whose latest launch has this id. */
const launchedAs = (cwd: string, id: unknown) => (typeof id === 'string' ? openRuns(cwd).find((r) => view(r).launch?.event.id === id) ?? null : null);

/** The drive whose latest drive-nodes launch has this id. */
const driveLaunchedAs = (cwd: string, id: unknown) => (typeof id === 'string' ? openDrives(cwd).find((d) => driveView(d).launch?.id === id) ?? null : null);

/** The runs still open with a launch started and not yet ingested. */
const reading = (cwd: string) => openRuns(cwd).filter((r) => {
  const launch = view(r).launch;
  return launch !== null && launch.started !== null && !launch.ingested;
});

/** The content a run's worktrees hold now, or null when one cannot be read: a proof with no content is never taken for current. */
function answeredOn(run: RunRecord): Record<string, string> | null {
  try {
    return contents(run.repos());
  } catch (error) {
    if (error instanceof GitFailure) return null;
    throw error;
  }
}

function recorded(event: any, cwd: string): Decision {
  const input = event.tool_input ?? {};
  if (event.tool_name === 'Workflow' && !event.agent_id) {
    const record = launchedAs(cwd, input.args?.launch) ?? driveLaunchedAs(cwd, input.args?.launch);
    if (!record) return null;
    record.append('workflow-started', {
      ...(typeof input.name === 'string' ? { name: input.name } : {}),
      ...(typeof input.script === 'string' ? { sha256: scriptHash(input.script) } : {}),
      args: input.args,
      ...(event.tool_response?.runId ? { runId: event.tool_response.runId } : {}),
      sessionId: event.session_id,
    });
    return null;
  }
  if (event.tool_name === 'StructuredOutput' && event.agent_id) {
    const run = launchedAs(cwd, input.launch);
    if (run) {
      // A check is about the code as its agent read it: the content it answered on is taken as the answer arrives.
      const content = parseLabel(String(input.label ?? ''))?.kind === 'check' ? answeredOn(run) : null;
      run.append('answer', { agentType: event.agent_type ?? null, agentId: event.agent_id, output: input, ...(content ? { content } : {}) });
    } else {
      driveLaunchedAs(cwd, input.launch)?.append('answer', { agentType: event.agent_type ?? null, agentId: event.agent_id, output: input });
    }
  }
  return null;
}

function stopped(event: any, cwd: string): Decision {
  if (!ours(event.agent_type)) return null;
  for (const record of reading(cwd)) record.append('agent-stopped', { agentType: event.agent_type, agentId: event.agent_id ?? null });
  return null;
}

function guarded(event: any, cwd: string): Decision {
  const input = event.tool_input ?? {};
  switch (event.tool_name) {
    case 'Edit':
    case 'Write':
    case 'NotebookEdit': {
      const target = input.file_path ?? input.notebook_path;
      return typeof target === 'string' && scriptOwned(path.resolve(cwd, target))
        ? deny('Only relay\'s scripts write a run\'s or a drive\'s record and results: `run-record.mts`, `gate.mts`, `live.mts` and `drive.mts` change them, and an edit by hand would decide the run outside them.')
        : null;
    }
    case 'Agent':
      return String(input.subagent_type ?? '').toLowerCase() === `${PLUGIN}:fixer`
        ? deny('A relay fixer takes a fix round the build-nodes workflow opens, never one dispatched by hand: launch the leg the record names with `run-record.mts args <key>`.')
        : null;
    case 'Bash':
      return bash(String(input.command ?? ''), event, cwd);
  }
  return null;
}

/**
 * What a shell command says, read in one place: `words` is the command a shell runs, with heredoc bodies and quoted
 * words emptied, so a title or a note that says `git push` is not a push; `text` is the command as written, quotes and
 * heredoc bodies kept, for what is only ever spelled inside an argument or fed to a command, such as an API endpoint
 * or a GraphQL mutation. A command word is looked for in `words` alone.
 */
function read(command: string): { words: string; text: string; script: string } {
  const bare = command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g, (heredoc) => heredoc.slice(0, heredoc.indexOf('\n')));
  const quoted = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
  // `script` keeps a quoted path to the record's script, a quoted variable and a quoted verb of the developer's word, and empties every other quoted word.
  const kept = new RegExp(`(?:run-record|drive)\\.mts["']$|^["'](?:\\$\\{?\\w+\\}?|${VERBS}|${DRIVE_VERBS})["']$`);
  // A command substitution runs even inside double quotes, so each body is read as a command of its own, after the quoted words of the line are emptied.
  const source = bare + expansions(bare).bodies.map((body) => ` ; ${body}`).join('');
  return { words: source.replace(quoted, "''"), text: command, script: source.replace(quoted, (word) => (kept.test(word) ? word : "''")) };
}

/**
 * The body of every `$(...)` and backtick substitution a shell runs, nested ones too, found by balancing quotes and parentheses; a single-quoted one is text.
 * `spans` also holds each `${...}` expansion, as the [from, to) range of every expansion written in the source.
 */
function expansions(source: string): { bodies: string[]; spans: [number, number][] } {
  const found: string[] = [];
  const spans: [number, number][] = [];
  const walk = (from: number, mode: 'top' | 'double' | 'paren'): number => {
    let depth = 0;
    let i = from;
    while (i < source.length) {
      const c = source[i]!;
      if (c === '\\') { i += 2; continue; }
      if (mode === 'double') {
        if (c === '"') return i;
      } else if (c === "'") {
        const end = source.indexOf("'", i + 1);
        i = end < 0 ? source.length : end + 1;
        continue;
      } else if (c === '"') {
        i = walk(i + 1, 'double') + 1;
        continue;
      }
      if (c === '$' && source[i + 1] === '(') {
        const end = walk(i + 2, 'paren');
        found.push(source.slice(i + 2, end));
        spans.push([i, end + 1]);
        i = end + 1;
        continue;
      }
      if (c === '$' && source[i + 1] === '{') {
        let level = 1;
        let end = i + 2;
        while (end < source.length && level > 0) {
          if (source[end] === '\\') end++;
          else if (source[end] === '{') level++;
          else if (source[end] === '}') level--;
          end++;
        }
        spans.push([i, end]);
        i += 2;
        continue;
      }
      if (c === '`') {
        let end = i + 1;
        while (end < source.length && source[end] !== '`') end += source[end] === '\\' ? 2 : 1;
        found.push(source.slice(i + 1, end));
        spans.push([i, end + 1]);
        i = end + 1;
        continue;
      }
      if (mode === 'paren') {
        if (c === '(') depth++;
        else if (c === ')' && depth-- === 0) return i;
      }
      i++;
    }
    return source.length;
  };
  walk(0, 'top');
  return { bodies: found, spans };
}

/** The text with every expansion a shell runs replaced by one placeholder word, so a slash inside one does not end the word it sits in. */
function maskExpansions(text: string): string {
  let out = '';
  let at = 0;
  for (const [from, to] of expansions(text).spans.sort((a, b) => a[0] - b[0])) {
    if (from < at) continue;
    out += text.slice(at, from) + 'EXPANSION';
    at = to;
  }
  return out + text.slice(at);
}

/** A GraphQL call whose query is read from a file or standard input, which the guard cannot see: refused while a run is open, and always to an agent. */
const fileQuery = (text: string) => /\bgh\s+api\b[^\n]*\bgraphql\b/.test(text) && /(?:^|\s)--input\b|(?:-F|--field)\s*=?\s*["']?\w+=@/.test(text);

const opensPullRequest = ({ words, text }: { words: string; text: string }) =>
  PR_CREATE.test(words) || (GH_API.test(words) && API_PULLS.test(text));

/** Whether a command merges a pull request: `gh pr merge`, the REST endpoint, or a GraphQL mutation among `mutations`. */
const merges = ({ words, text }: { words: string; text: string }, ...mutations: RegExp[]) =>
  PR_MERGE.test(words) || (GH_API.test(words) && (API_MERGE.test(maskExpansions(text).replace(/["']/g, '')) || mutations.some((m) => m.test(text)) || fileQuery(text)));

function bash(raw: string, event: any, cwd: string): Decision {
  const said = read(raw);
  const command = said.words;
  if (ours(event.agent_type)) {
    if (PUSH.test(command)) return deny('Only `run-record.mts publish` pushes a run\'s work: leave it in the worktree, committed or not, and publish commits and pushes the content the gate proved.');
    if (merges(said, GRAPHQL_MERGE)) return deny('Nothing in a relay run merges a pull request: a person does.');
    if (writesRunFiles(said.text)) return deny('A run\'s record and the gate\'s results are written only by `run-record.mts` and `gate.mts`: a plugin agent never writes them through the shell nor imports the modules that do, since that would record the developer\'s word.');
    const driving = /\bdrive\.mts\b/.test(said.script) ? [...said.script.matchAll(DRIVE_WORD)].find((m) => !DRIVE_READ_ONLY.has(m[1]!.replace(/^(["'])(.*)\1$/, '$2'))) : undefined;
    if (driving) return deny(`\`drive.mts ${driving[1]!.replace(/["']/g, '')}\` changes the drive: a plugin agent runs only \`next\`, \`status\`, \`signals\` and \`estimate\`, each spelled out as the first word after the script.`);
    const word = DEVELOPER_WORD.exec(said.script);
    if (word) return deny(`\`run-record.mts ${word[1]}\` records the developer's word: a plugin agent never runs it, and the question stays with the person.`);
    if (STASH.test(command)) return deny('The stash is shared by every worktree of the checkout: leave the work in the worktree, committed or not.');
    return null;
  }
  // The session is held to the record's files like an agent while anything below it is open: one shell line could append a fact only a script may.
  if (writesRunFiles(said.text) && (openRuns(cwd).length || openDrives(cwd).length)) {
    return deny('A run\'s or a drive\'s record and results are written only by its scripts while one is open: `run-record.mts`, `gate.mts`, `live.mts` and `drive.mts` write them, and a shell line that writes them or imports `scripts/run/` would record facts outside them. Read them with `cat`, `tail`, `grep` or `jq`.');
  }
  if (!PUSH.test(command) && !opensPullRequest(said) && !merges(said, GRAPHQL_MERGE, GRAPHQL_READY) && !PR_READY.test(command)) return null;
  // Which run a command belongs to cannot be read from its text, so every open run below the session holds it.
  const open = openRuns(cwd);
  const driving = openDrives(cwd);
  if (!open.length && !driving.length) return null;
  const keys = open.map((r) => r.key);
  const merging = merges(said, GRAPHQL_MERGE, GRAPHQL_READY) || PR_READY.test(command);
  if (driving.length) {
    const runs = keys.length ? ` A run's own branches are pushed and its pull requests opened only by \`run-record.mts publish ${keys.length === 1 ? shellWord(keys[0]!) : '<key>'} ...\`.` : '';
    return deny(`A relay drive is open here (${driving.map((d) => d.roadmap).join(', ')}), stopped or not: a ticket joins its epic's branch only through \`drive.mts merge <roadmap> <ticket>\`, an epic joins the default branch only through \`drive.mts merge-epic <roadmap> <epic>\`, and nothing else pushes, opens a pull request, merges or marks one ready. \`drive.mts end <roadmap> "<why>"\` ends the drive.${runs}`);
  }
  return deny(`A relay run is open here (${keys.join(', ')}): its branches are pushed and its pull requests opened only by \`run-record.mts publish ${keys.length === 1 ? shellWord(keys[0]!) : '<key>'} --title "<title>" --summary "<summary>"\`, which commits the content the gate proved and refuses until the gate and the checks allow it. To push or open anything else, close or abandon the run first.${merging ? ' A session merges nothing and marks nothing ready while a run is open: a person merges the published pull request.' : ''}`);
}

function held(event: any, cwd: string): Decision {
  if (event.stop_hook_active) return null;
  const running = (event.background_tasks ?? []).some((t: any) => t?.type === 'workflow' && t?.status === 'running');
  if (running) return null;
  const left = reading(cwd).filter((r) => {
    const by = view(r).launch!.started!.sessionId;
    return by === undefined || by === event.session_id;
  });
  const waiting = openDrives(cwd).map((d) => ({ d, v: driveView(d) })).filter(({ v }) => v.stopped === null);
  const lines = [...left.map((r) => `${r.key}: ${next(r)}`), ...waiting.map(({ d, v }) => `${d.roadmap}: the drive is open and not stopped: \`drive.mts next ${shellWord(d.roadmap)}\` names what is due. ${driveNext(v)}`)];
  return lines.length ? block(lines.join('\n')) : null;
}

export function decide(event: any): Decision {
  const cwd = typeof event.cwd === 'string' ? event.cwd : process.cwd();
  switch (event.hook_event_name) {
    case 'PostToolUse':
      return recorded(event, cwd);
    case 'SubagentStop':
      return stopped(event, cwd);
    case 'PreToolUse':
      return guarded(event, cwd);
    case 'Stop':
      return held(event, cwd);
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const decision = decide(JSON.parse(fs.readFileSync(0, 'utf-8')));
  if (decision) process.stdout.write(`${JSON.stringify(decision)}\n`);
}
