export const meta = {
  name: 'build-nodes',
  description: 'A relay run from the top over the answers it holds: the plan, the implementation, the gate, the checks and the fix rounds, asking only the steps with no answer',
  whenToUse: 'Started by the relay build skill with the arguments `run-record.mts args <key>` prints; never on its own',
  phases: [
    { title: 'Plan' },
    { title: 'Implement' },
    { title: 'Gate' },
    { title: 'Check' },
    { title: 'Verify' },
    { title: 'Fix' },
  ],
}

// Built from workflows/src by dev/build.mts: edit the sources, then `npm --prefix dev run build`.
let __result;

// ../../scripts/run/model.mts
var PLUGIN = "relay";
var shellWord = (word) => /^[\w.,:/@%+=-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
var ROUNDS_CAP = 9;
var MAX_NOTES = 3;
var CHECK_NODES = ["review", "judge", "prove", "live"];
var NODE_AGENTS = {
  review: ["reviewer", "rules", "security"],
  judge: ["judge"],
  prove: ["prover"],
  live: ["live-checker"]
};
var NODE_RECHECKER = { review: "verifier", judge: "verifier", prove: "prover", live: "live-checker" };
var PER_REPOSITORY = ["reviewer"];
var ALL_REPOSITORIES = "all";
var SEVERITIES = ["high", "medium", "low"];
var isCheckNode = (node) => CHECK_NODES.includes(node);

// ../../scripts/run/rules/triage.mts
var isNeeded = (triage, agent2) => triage?.[agent2]?.needed !== false;
var OWN_SAY = ["rules"];
var leavesToAgent = (agent2) => OWN_SAY.includes(agent2);
function dispatches(node, repos, triage, live = false) {
  if (node === "live" && !live) return [];
  return NODE_AGENTS[node].filter((agent2) => isNeeded(triage, agent2)).flatMap((agent2) => (PER_REPOSITORY.includes(agent2) ? repos : [ALL_REPOSITORIES]).map((repo) => ({ agent: agent2, repo })));
}
var triageFrom = (notNeededAgents) => Object.fromEntries(notNeededAgents.map((agent2) => [agent2, { needed: false, why: "the gate round found nothing for it to check" }]));

// ../../scripts/run/rules/miss.mts
var OUTCOMES = ["ran", "not-needed", "not-run"];
var MISSES = 2;
var missed = (outcome, agent2, triage) => outcome === "not-run" || outcome === "not-needed" && isNeeded(triage, agent2) && !leavesToAgent(agent2);
var afterMisses = (misses) => misses >= MISSES ? "not-run" : "ask";

// ../../scripts/run/answer-contract.mts
var SENTENCE = 400;
var text = (description) => ({ type: "string", description });
var sentence = (description) => ({ type: "string", description, maxLength: SENTENCE });
var summary = sentence("What was done, in a sentence or two.");
var answer = (properties, required) => ({
  type: "object",
  properties: { label: text("The label this answer was asked for, verbatim."), launch: text("The launch id this answer was asked for, verbatim."), ...properties },
  required: ["label", "launch", ...required]
});
var reported = (properties, required) => ({
  type: "object",
  properties: { where: text("The file and line, as path:line."), what: sentence("What is wrong, and what a user meets because of it."), ...properties },
  required: ["where", "what", ...required]
});
var plan = answer({
  summary: sentence("The plan in a sentence or two, for the developer at the plan checkpoint."),
  text: text("The plan the test-author and then the implementer read, as Markdown: what each writes, in which repositories and modules."),
  why: sentence("What changed since the last plan, when this replans.")
}, ["summary", "text"]);
var recheck = (id) => answer({
  answers: {
    type: "array",
    items: { type: "object", properties: { id, status: { type: "string", enum: ["fixed", "open"] } }, required: ["id", "status"] }
  }
}, ["answers"]);
var SCHEMAS = {
  plan,
  test: answer({ summary }, []),
  implement: answer({ summary }, []),
  gate: answer({
    summary,
    round: { type: "integer", description: "The round the gate printed: the record reads its result from the gate's own file." },
    green: { type: "boolean", description: "Whether the round the gate printed is green." },
    moved: { type: "boolean", description: "Whether the round the gate printed moved any worktree's content." },
    fixable: { type: "boolean", description: "Whether a step of the round is red on the change and green on its base: one a fixer can mend." },
    notNeeded: { type: "array", items: { type: "string" }, description: "The checking agents the round printed as not needed for the change." }
  }, ["round", "green", "moved", "fixable", "notNeeded"]),
  fix: answer({ summary }, []),
  check: answer({
    outcome: { type: "string", enum: OUTCOMES, description: "ran: the check ran, and findings and notes are what it found; not-needed: the change gives it nothing to check; not-run: it could not run." },
    why: sentence("Why the check was not needed, or did not run; given with either."),
    findings: {
      type: "array",
      description: "What the change breaks; a high or medium finding blocks, a low one is a note.",
      items: reported({
        severity: { type: "string", enum: SEVERITIES },
        question: sentence("Only when no fix can answer the finding without changing a decision of the design: the question that decision settles.")
      }, ["severity"])
    },
    notes: { type: "array", maxItems: MAX_NOTES, description: "What a reader of the pull request should know, blocking nothing.", items: reported({}, []) }
  }, ["outcome"]),
  recheck: recheck(text("The finding's id."))
};
var recheckFor = (ids) => recheck({ type: "string", enum: ids, description: "The id of a finding you were handed." });

// ../../scripts/run/labels.mts
var LABEL_PARTS = {
  plan: ["attempt"],
  test: [],
  implement: [],
  gate: ["round"],
  fix: ["node", "round"],
  check: ["node", "agent", "repo", "pass"],
  recheck: ["node", "agent", "repo", "round"]
};
var KIND_AGENT = { plan: "planner", test: "test-author", implement: "implementer", gate: "gate", fix: "fixer" };
function labelOf(kind, parts = {}) {
  return [kind, ...LABEL_PARTS[kind].map((part) => String(parts[part]))].join(":");
}
function parseLabel(label) {
  const [kind, ...values] = label.split(":");
  if (!kind || !Object.hasOwn(LABEL_PARTS, kind)) return null;
  const names = LABEL_PARTS[kind];
  if (values.length !== names.length || values.some((value) => !value)) return null;
  return { kind, parts: Object.fromEntries(names.map((name, i) => [name, values[i]])) };
}
function agentTypeOf(label) {
  return `${PLUGIN}:${label.parts.agent ?? KIND_AGENT[label.kind]}`;
}
var readFromFile = (label) => label.kind === "gate" || (label.kind === "check" || label.kind === "recheck") && label.parts.node === "live";

// args.mts
var object = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var text2 = (value) => typeof value === "string" && value.length > 0;
var texts = (value) => Array.isArray(value) && value.every((v) => typeof v === "string");
var flag = (value) => typeof value === "boolean";
var PEOPLE = ["approved", "note", "dismissed", "decided"];
var result = (v) => object(v) && Number.isInteger(v.round) && flag(v.green) && flag(v.moved) && flag(v.fixable) && texts(v.notNeeded) && object(v.contents);
var handed = (value) => Array.isArray(value) && value.every((h) => object(h) && (text2(h.label) && object(h.answer) || PEOPLE.includes(String(h.person))));
var CHECKS = {
  key: text2,
  launch: text2,
  kind: text2,
  rounds: (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= ROUNDS_CAP,
  nodes: texts,
  straight: flag,
  drive: flag,
  folder: text2,
  scripts: text2,
  repos: (v) => Array.isArray(v) && v.length > 0 && v.every((r) => object(r) && text2(r.name) && text2(r.worktree) && text2(r.base)),
  paths: (v) => object(v) && text2(v.brief) && text2(v.plan) && text2(v.gate) && text2(v.ws),
  live: (v) => Array.isArray(v) && v.every((l) => object(l) && text2(l.id) && text2(l.title) && Array.isArray(l.run)),
  handed,
  gate: (v) => Array.isArray(v) && v.every(result)
};
function validate(raw) {
  if (!object(raw)) throw new Error("relay:build-nodes is started with the arguments `run-record.mts args <key>` prints, and it was given none");
  const missing = Object.keys(CHECKS).filter((key) => !(key in raw));
  const wrong = Object.entries(CHECKS).filter(([key, check2]) => key in raw && !check2(raw[key])).map(([key]) => key);
  const problems = [...missing.length ? [`missing ${missing.join(", ")}`] : [], ...wrong.length ? [`not as the record prints ${wrong.join(", ")}`] : []];
  if (problems.length) {
    throw new Error(`relay:build-nodes refused its arguments (${problems.join("; ")}): start it with what \`run-record.mts args ${text2(raw.key) ? raw.key : "<key>"}\` prints`);
  }
  return raw;
}

// ../../scripts/run/rules/blocking.mts
var BLOCKING = ["high", "medium"];
var blocking = (f) => BLOCKING.includes(f.severity);
var asks = (f) => f.open && f.question !== void 0 && f.decision === void 0;
var fixable = (f) => f.open && blocking(f) && !asks(f);

// ../../scripts/run/rules/checkpoint.mts
function waits(f) {
  if (f.checkpoint === "plan") return !f.drive && !f.straight;
  if (f.drive) return f.questions;
  return !f.straight && f.fixDue;
}

// ../../scripts/run/rules/proof.mts
function holds(ranOn, now) {
  if (!ranOn || !now) return false;
  const repos = Object.keys(ranOn);
  return repos.length === Object.keys(now).length && repos.every((repo) => ranOn[repo] === now[repo]);
}

// ../../scripts/run/rules/rounds.mts
var NO_ROUND = { moved: null, progress: null };
var GATE_LOOP = "verify";
function afterMoved(last, loop, moved) {
  const next = { ...last, [loop]: { ...last[loop] ?? NO_ROUND, moved } };
  if (moved && loop !== GATE_LOOP && last[GATE_LOOP]?.moved === false) next[GATE_LOOP] = { ...last[GATE_LOOP], moved: null };
  return next;
}
var roundsLeft = (spent, cap) => spent < cap;
var proofMayRepeat = (moved, cap) => moved <= cap;
var mayContinue = (facts, cap) => roundsLeft(facts.spent, cap) && facts.moved !== false && facts.progress !== false;
var gateMayFix = (redOnChange, facts, cap) => redOnChange && mayContinue(facts, cap);
var nodeMayFix = (open, facts, cap) => open && mayContinue(facts, cap);
function progressOf(round) {
  if (round.moved === false) return false;
  if (!round.answered) return null;
  return round.fixed;
}

// prompts.mts
var lines = (...parts) => parts.filter((p) => typeof p === "string").join("\n");
var list = (items) => items.map((item) => `- ${item}`).join("\n");
var header = (input, label) => `Run ${input.key}, launch ${input.launch}. Your answer carries label "${label}" and launch "${input.launch}", verbatim.`;
var worktrees = (input) => lines(
  `Worktrees, each measured from its base commit:
${list(input.repos.map((r) => `${r.name}: ${r.worktree} (base ${r.base})`))}`,
  `The change, from each base to the worktree's files as they stand, committed or not: cd "${input.folder}" && node "${input.scripts}/run-record.mts" diff ${shellWord(input.key)} [<repository>] [--name-only]`
);
var findings = (handed2) => list(handed2.map((f) => `${f.id} (${f.severity}, ${f.agent}) ${f.where}: ${f.what}${f.decision === void 0 ? "" : ` Decided: ${f.decision}`}`));
var plan2 = (input, label, replaced, notes) => lines(
  header(input, label),
  `The ticket and its signed-off design: ${input.paths.brief}.`,
  worktrees(input),
  replaced && `The plan this one replaces: ${input.paths.plan}.`,
  notes.length > 0 && `The developer's notes on the plan:
${list(notes)}`
);
var build = (input, label, task) => lines(
  header(input, label),
  `The ticket and its signed-off design: ${input.paths.brief}.`,
  worktrees(input),
  `The plan: ${input.paths.plan}.`,
  task
);
var tests = (input, label) => build(input, label, "Write the tests the plan names, in every worktree it names; the implementer writes the code after you.");
var implement = (input, label) => build(input, label, "Implement the plan in every worktree it names, until the tests the test-author wrote pass.");
var gate = (input, label) => lines(
  header(input, label),
  `Run a gate round, with the Bash tool's longest timeout (600000): cd "${input.folder}" && node "${input.scripts}/gate.mts" round ${shellWord(input.key)}`,
  "If the call is moved to the background, run the same command again: it waits for the round already running. Answer only from the JSON a round printed.",
  "Answer round, green, moved and notNeeded as the JSON it prints says them, and fixable as whether its problems list is not empty."
);
var fixGate = (input, label, notes) => lines(
  header(input, label),
  worktrees(input),
  `The gate's latest round is red. Its result is the highest-numbered round.<n>.json in ${input.paths.gate}, beside each step's log; fix the steps red on the change, not those red on the base too.`,
  notes.length > 0 && `The developer's notes for the fixer:
${list(notes)}`
);
var liveRun = (input, line) => `${line.id}, ${line.title}: cd "${input.folder}" && node "${input.scripts}/live.mts" run ${shellWord(input.key)} ${line.id}`;
var check = (input, label, node, repo, planned) => node === "live" ? lines(
  header(input, label),
  `Run each live line of the design once, with the Bash tool's longest timeout (600000), and answer only from the JSON each run printed:
${list(input.live.map((line) => liveRun(input, line)))}`,
  "The record reads each run from the file `live.mts` wrote; report no finding of your own. Answer outcome ran once every line printed its JSON, or not-run, with why naming each line that printed none."
) : lines(
  header(input, label),
  `The ticket and its signed-off design: ${input.paths.brief}.`,
  worktrees(input),
  planned && `The plan it was built to: ${input.paths.plan}.`,
  `Check the change as the ${node} node, ${repo === "all" ? "across every repository" : `in ${repo} only`}.`,
  "Answer outcome ran, with what the check found; not-needed, with why, when the change gives it nothing to look at; or not-run, with why, when it could not run."
);
var fix = (input, label, node, handed2, notes) => lines(
  header(input, label),
  worktrees(input),
  `Fix the ${node} node's open findings, by id:
${findings(handed2)}`,
  notes.length > 0 && `The developer's notes for the fixer:
${list(notes)}`
);
var recheck2 = (input, label, node, handed2) => lines(
  header(input, label),
  worktrees(input),
  node === "live" && `Run again each live line the findings name, as above, so that the record has its run on this content:
${list(input.live.map((line) => liveRun(input, line)))}`,
  `A fixer has just worked on these findings of the ${node} node. Say of each, by id, whether the code now fixes it or it is still open:
${findings(handed2)}`
);

// runtime.mts
var Stopped = class extends Error {
};
async function conduct(flow2, rt, options) {
  let given;
  for (; ; ) {
    const step = flow2.next(given);
    if (step.done) return step.value;
    given = "ask" in step.value ? await rt.agent(step.value.ask.prompt, options(step.value.ask)) : await rt.parallel(step.value.all.map((sub) => () => conduct(sub, rt, options)));
  }
}

// flow.mts
var isOpen = (f) => !f.fixed && f.dismissed === void 0;
function nodeOf(kind, parts) {
  if (kind === "test") return "implement";
  if (kind === "gate" || kind === "fix" && parts.node === GATE_LOOP) return GATE_LOOP;
  if (kind === "check" || kind === "recheck" || kind === "fix") return String(parts.node);
  return kind;
}
var runsOf = (answer2) => "runs" in answer2 ? answer2.runs : void 0;
var said = (answer2) => "runs" in answer2 ? null : answer2;
var Run = class {
  input;
  answers = /* @__PURE__ */ new Map();
  people = [];
  used = /* @__PURE__ */ new Set();
  /** The furthest record index of an answer the flow has taken: a checkpoint is passed by an answer after it. */
  cursor = -1;
  done = false;
  next = [];
  wait = null;
  plan = null;
  kept = [];
  notRun = [];
  notes = [];
  spent = Object.fromEntries([GATE_LOOP, ...CHECK_NODES].map((loop) => [loop, 0]));
  last = Object.fromEntries([GATE_LOOP, ...CHECK_NODES].map((loop) => [loop, NO_ROUND]));
  gateRound = 0;
  redOnChange = false;
  triage = void 0;
  /** The content the latest gate round ran on, when the record handed it; a proof stands only on it. */
  content = null;
  /** How many of the flow's gate rounds found the content moved, and how many had when the proof and the live lines answered. */
  moves = 0;
  /** The round the flow last took, by its number. */
  round = null;
  /** Each time a proof answered on content its own check moved: the round the flow stood on, and the round on the moved content. */
  proofMoves = [];
  proofHalt = null;
  provedAt = null;
  livedAt = null;
  steps = [];
  asked = [];
  planNotes = [];
  fixNotes = [];
  read = [];
  constructor(input) {
    this.input = input;
    input.handed.forEach((h, at) => {
      if ("label" in h) this.answers.set(h.label, [...this.answers.get(h.label) ?? [], { answer: h.answer, at }]);
      else this.people.push({ entry: h, at });
    });
  }
  get repos() {
    return this.input.repos.map((r) => r.name);
  }
  get liveDue() {
    return this.input.nodes.includes("live") && this.input.live.length > 0;
  }
  facts(loop) {
    return { spent: this.spent[loop], ...this.last[loop] };
  }
  moved(loop, moved) {
    this.last = afterMoved(this.last, loop, moved);
  }
  /**
   * Ask one step: from the first handed answer that stands, else from an agent; none ends the flow. An answer `misses`
   * calls a miss is no answer until the misses finish the step, and the answer that finished it is returned.
   */
  *ask(line, kind, parts, prompt, phase, stands = () => true, misses = () => false, ids) {
    const label = labelOf(kind, parts);
    const node = nodeOf(kind, parts);
    let missedSoFar = 0;
    let held;
    const handed2 = this.answers.get(label) ?? [];
    for (const h of handed2.filter((h2) => stands(h2.answer))) {
      if (misses(h.answer) && afterMisses(++missedSoFar) === "ask") continue;
      held = h;
      break;
    }
    if (held) {
      this.steps.push({ label, node, at: held.at, after: line.at });
      line.at = Math.max(line.at ?? -1, held.at);
      this.cursor = Math.max(this.cursor, held.at);
      return held.answer;
    }
    this.asked.push(label);
    const given = yield { ask: { label, kind, prompt: prompt(label), phase, ...ids ? { ids } : {} } };
    const answer2 = given;
    if (answer2 === null || answer2 === void 0 || misses(answer2) && afterMisses(missedSoFar + 1) === "ask") {
      this.next.push(label);
      throw new Stopped(`${label} gave no answer`);
    }
    this.steps.push({ label, node, at: null, after: line.at });
    const asked = { kind, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, String(v)])) };
    if (readFromFile(asked)) {
      this.read.push(label);
      throw new Stopped(`${label} is read from the record by the next start`);
    }
    return answer2;
  }
  /** Each sub-flow at once, each on a line of its own from this one; any that did not finish ends the flow. */
  *all(line, makers, what) {
    const subs = makers.map(() => ({ at: line.at }));
    const results = yield { all: makers.map((make, i) => make(subs[i])) };
    line.at = subs.reduce((max, s) => s.at === null ? max : Math.max(max ?? -1, s.at), line.at);
    if (results.some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
    return results;
  }
  /** The answers after the furthest one taken that are the person's at this checkpoint, in order, not yet read. */
  answeredAt(checkpoint) {
    return this.people.filter((p) => p.at > this.cursor && !this.used.has(p.at) && "checkpoint" in p.entry && p.entry.checkpoint === checkpoint);
  }
  take(p) {
    this.used.add(p.at);
    this.cursor = Math.max(this.cursor, p.at);
  }
  /** Whether the run holds an agent's answer recorded after the furthest one taken: the checkpoint was gone past. */
  passed() {
    return [...this.answers.values()].some((list2) => list2.some((h) => h.at > this.cursor));
  }
  /** Whether a live answer holds a run of the line on the content the gate last ran on, the flow's. */
  ranOn(answer2, line) {
    return holds(runsOf(answer2)?.[line]?.contents, this.content);
  }
  /** The gate's word on a content: the latest round the record holds on it, whoever ran it. */
  wordOn(content) {
    return this.input.gate.findLast((round) => holds(round.contents, content)) ?? null;
  }
  stop(checkpoint) {
    this.wait = { checkpoint };
    throw new Stopped(`waits at the ${checkpoint} checkpoint`);
  }
  /** The plan checkpoint: a note asks the planner again; an approval, or an answer recorded after it, goes on. */
  planCheckpoint() {
    if (!waits({ checkpoint: "plan", straight: this.input.straight, drive: this.input.drive, fixDue: false, questions: false })) return "go";
    const [answer2] = this.answeredAt("plan");
    if (answer2) {
      this.take(answer2);
      if (answer2.entry.person !== "note") return "go";
      this.planNotes.push(answer2.entry.text);
      return "note";
    }
    if (this.passed()) return "go";
    return this.stop("plan");
  }
  /** The dismissals, decisions and notes for the fixer, each read once the finding it names is raised. */
  readFindingsAnswers() {
    for (const { entry, at } of this.people) {
      if (this.used.has(at)) continue;
      if (entry.person === "note" && entry.checkpoint === "findings") this.fixNotes.push(entry.text);
      else if (entry.person === "dismissed" && this.byId(entry.id)) this.byId(entry.id).dismissed = entry.why;
      else if (entry.person === "decided" && this.asking(entry.id)) this.byId(entry.id).decision = entry.decision;
      else continue;
      this.used.add(at);
    }
  }
  /**
   * The findings checkpoint: the answers given there are read, then an approval, or an answer recorded after it, goes
   * on. A drive's run goes on only once the decider left no question open.
   */
  findingsCheckpoint() {
    this.readFindingsAnswers();
    const facts = { checkpoint: "findings", straight: this.input.straight, drive: this.input.drive, fixDue: this.fixDue(), questions: this.questions().length > 0 };
    if (!waits(facts)) return;
    if (this.input.drive) this.stop("findings");
    const approval = this.answeredAt("findings").find((p) => p.entry.person === "approved");
    if (approval) return this.take(approval);
    if (this.passed()) return;
    this.stop("findings");
  }
  byId(id) {
    return this.kept.find((f) => f.id === id);
  }
  fixable(node) {
    return this.kept.filter((f) => fixable({ ...f, open: isOpen(f) }) && (node === void 0 || f.node === node));
  }
  questions() {
    return this.kept.filter((f) => asks({ ...f, open: isOpen(f) }));
  }
  asking(id) {
    return this.questions().some((f) => f.id === id);
  }
  fixDue() {
    return gateMayFix(this.redOnChange, this.facts(GATE_LOOP), this.input.rounds) || CHECK_NODES.some((node) => nodeMayFix(this.fixable(node).length > 0, this.facts(node), this.input.rounds));
  }
  /** The findings a check's answer raises: the blocking ones, for the fix rounds, and the rest kept as notes. */
  raise(d, answer2) {
    if (d.node === "live" || "runs" in answer2) {
      const reds = Object.entries(runsOf(answer2) ?? {}).filter(([, run]) => run.state === "red").map(([line, run]) => ({ line, what: run.what }));
      for (const red of reds) {
        if (this.kept.some((f) => isOpen(f) && f.line === red.line)) continue;
        this.kept.push({ id: `F${this.kept.length + 1}`, ...d, severity: "high", where: `live line ${red.line}`, what: red.what, line: red.line, fixed: false });
      }
      return;
    }
    const reported2 = answer2.findings ?? [];
    for (const r of reported2.filter(blocking)) {
      this.kept.push({ id: `F${this.kept.length + 1}`, ...d, severity: r.severity, where: r.where, what: r.what, ...r.question ? { question: r.question } : {}, fixed: false });
    }
    const low = [...reported2.filter((r) => !blocking(r)), ...answer2.notes ?? []];
    for (const n of low.slice(0, MAX_NOTES)) this.notes.push({ node: d.node, where: n.where, what: n.what });
  }
  progress() {
    const developerNotes = { plan: [...this.planNotes], findings: [...this.fixNotes] };
    return {
      done: this.done,
      next: [...this.next],
      wait: this.wait,
      plan: this.plan,
      findings: this.kept.map((k) => {
        const { fixed: _fixed, ...f } = k;
        return { ...f, open: isOpen(k) };
      }),
      notRun: [...this.notRun],
      notes: [...this.notes],
      rounds: { ...this.spent },
      last: { ...this.last },
      redOnChange: this.redOnChange,
      steps: [...this.steps],
      asked: [...this.asked],
      read: [...this.read],
      proofHalt: this.proofHalt,
      developerNotes
    };
  }
};
var recheckerOf = (f) => (isCheckNode(f.node) ? NODE_RECHECKER[f.node] : void 0) ?? f.agent;
function* plan3(r, line) {
  for (let attempt = 1; ; attempt++) {
    const replaced = r.plan;
    const answer2 = yield* r.ask(line, "plan", { attempt }, (label) => plan2(r.input, label, replaced, r.planNotes), "Plan");
    r.plan = { summary: answer2.summary, text: answer2.text, ...answer2.why ? { why: answer2.why } : {} };
    if (r.planCheckpoint() === "go") return;
  }
}
function* implement2(r, line) {
  yield* r.ask(line, "test", {}, (label) => tests(r.input, label), "Implement");
  yield* r.ask(line, "implement", {}, (label) => implement(r.input, label), "Implement");
}
function* gate2(r, line) {
  const round = ++r.gateRound;
  const answer2 = yield* r.ask(line, "gate", { round }, (label) => gate(r.input, label), "Gate");
  return taken(r, answer2);
}
function taken(r, answer2) {
  const moved = r.content ? !holds(answer2.contents, r.content) : answer2.moved;
  r.redOnChange = answer2.fixable;
  r.triage = triageFrom(answer2.notNeeded);
  r.content = answer2.contents;
  r.round = answer2.round;
  if (moved) r.moves++;
  return { moved };
}
function* gateRounds(r, line) {
  while (gateMayFix(r.redOnChange, r.facts(GATE_LOOP), r.input.rounds)) {
    const round = r.spent[GATE_LOOP] + 1;
    yield* r.ask(line, "fix", { node: GATE_LOOP, round }, (label) => fixGate(r.input, label, r.fixNotes), "Gate");
    r.spent[GATE_LOOP] = round;
    r.moved(GATE_LOOP, (yield* gate2(r, line)).moved);
  }
}
function* checks(r, line, nodes, pass) {
  const dispatched = nodes.flatMap((node) => dispatches(node, r.repos, r.triage, r.liveDue).map((d) => ({ node, ...d })));
  const stands = (node) => (answer2) => node === "prove" ? holds(answer2.content, r.content) || r.wordOn(answer2.content) !== null : node === "live" ? r.input.live.every((l) => r.ranOn(answer2, l.id)) : true;
  const misses = (d) => (answer2) => {
    const own = said(answer2);
    return d.node !== "live" && own !== null && missed(own.outcome, d.agent, r.triage);
  };
  const answers = yield* r.all(line, dispatched.map((d) => (sub) => r.ask(sub, "check", { ...d, pass }, (label) => check(r.input, label, d.node, d.repo, r.plan !== null), "Check", stands(d.node), misses(d))), "the checks");
  const proof = answers[dispatched.findIndex((d) => d.node === "prove")];
  if (proof?.content && !holds(proof.content, r.content)) {
    const word = r.wordOn(proof.content);
    r.proofMoves.push({ from: r.round, to: word.round });
    taken(r, word);
  }
  if (nodes.includes("prove")) r.provedAt = r.moves;
  if (nodes.includes("live")) r.livedAt = r.moves;
  dispatched.forEach((d, k) => misses(d)(answers[k]) ? r.notRun.push({ node: d.node, agent: d.agent, repo: d.repo, why: said(answers[k])?.why ?? "" }) : r.raise(d, answers[k]));
}
function* recheck3(r, line, node, round, handed2) {
  const groups = /* @__PURE__ */ new Map();
  for (const f of handed2) groups.set(`${recheckerOf(f)}:${f.repo}`, [...groups.get(`${recheckerOf(f)}:${f.repo}`) ?? [], f]);
  const answers = yield* r.all(line, [...groups.values()].map((group) => (sub) => r.ask(sub, "recheck", { node, agent: recheckerOf(group[0]), repo: group[0].repo, round }, (label) => recheck2(r.input, label, node, group), "Fix", void 0, void 0, group.map((f) => f.id))), "the rechecks");
  const ids = new Set(handed2.map((f) => f.id));
  return new Set(answers.flatMap((a) => a.answers.filter((x) => {
    if (!ids.has(x.id)) return false;
    const lineOf = r.byId(x.id)?.line;
    return a.runs && lineOf !== void 0 ? r.ranOn(a, lineOf) && a.runs[lineOf]?.state === "green" : x.status === "fixed";
  }).map((x) => x.id)));
}
function* fixRounds(r, line) {
  for (const node of CHECK_NODES) {
    let open = r.fixable(node);
    while (nodeMayFix(open.length > 0, r.facts(node), r.input.rounds)) {
      const round = r.spent[node] + 1;
      const handed2 = open;
      yield* r.ask(line, "fix", { node, round }, (label) => fix(r.input, label, node, handed2, r.fixNotes), "Fix");
      r.spent[node] = round;
      const { moved } = yield* gate2(r, line);
      r.moved(node, moved);
      const fixed = yield* recheck3(r, line, node, round, handed2);
      if (moved) for (const id of fixed) r.byId(id).fixed = true;
      open = handed2.filter((f) => !f.fixed);
      r.last = { ...r.last, [node]: { ...r.last[node], progress: progressOf({ moved, answered: true, fixed: fixed.size > 0 }) } };
    }
  }
}
function* again(r, line, pass) {
  let prove = r.provedAt !== null && r.provedAt !== r.moves;
  if (prove && !proofMayRepeat(r.proofMoves.length, r.input.rounds)) {
    r.proofHalt = { times: r.proofMoves.length, ...r.proofMoves.at(-1) };
    prove = false;
  }
  const live = r.liveDue && r.livedAt !== null && r.livedAt !== r.moves;
  if (prove) yield* checks(r, line, ["prove"], pass);
  if (live) yield* checks(r, line, ["live"], pass);
  return prove || live;
}
function* order(r) {
  const line = { at: null };
  yield* plan3(r, line);
  yield* implement2(r, line);
  yield* gate2(r, line);
  yield* gateRounds(r, line);
  yield* checks(r, line, CHECK_NODES, 1);
  r.findingsCheckpoint();
  for (let pass = 2; ; pass++) {
    yield* gateRounds(r, line);
    yield* fixRounds(r, line);
    yield* gateRounds(r, line);
    if (yield* again(r, line, pass)) continue;
    const latest = r.input.gate.at(-1);
    if (latest && !holds(latest.contents, r.content)) {
      taken(r, latest);
      continue;
    }
    if (!r.input.drive) return;
    r.findingsCheckpoint();
    if (!r.fixDue()) return;
  }
}
function* flow(input) {
  const r = new Run(input);
  try {
    yield* order(r);
    r.done = true;
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
  }
  return r.progress();
}

// start.mts
function pinned(schema, label, launch) {
  return { ...schema, properties: { ...schema.properties, label: { type: "string", const: label }, launch: { type: "string", const: launch } } };
}
var schemaOf = (ask) => {
  const kind = parseLabel(ask.label).kind;
  return kind === "recheck" && ask.ids ? recheckFor(ask.ids) : SCHEMAS[kind];
};
async function start(raw, rt) {
  const input = validate(raw);
  const progress = await conduct(flow(input), rt, (ask) => ({
    label: ask.label,
    phase: ask.phase,
    agentType: agentTypeOf(parseLabel(ask.label)),
    schema: pinned(schemaOf(ask), ask.label, input.launch)
  }));
  const ended = progress.wait ? `waits at the ${progress.wait.checkpoint} checkpoint` : progress.done ? null : progress.next.length ? `${progress.next.join(" ")} gave no answer` : `${progress.read.join(" ")} answered, read from the record by the next start`;
  if (ended) rt.log(`stopped: ${ended}`);
  return { key: input.key, launch: input.launch, asked: progress.asked, done: progress.done, next: progress.next, read: progress.read, ...progress.wait ? { wait: progress.wait.checkpoint } : {} };
}

// build-nodes.mts
__result = await start(args, { agent, parallel, log });

return __result;
