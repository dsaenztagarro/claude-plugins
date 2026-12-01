export const meta = {
  name: 'build-nodes',
  description: 'One leg of a relay run, in the order the record names: the plan; implement, the gate and the checks; or the fix rounds',
  whenToUse: 'Started by the relay build skill with exactly the arguments `run-record.mts args <key>` prints; never on its own',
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
var CHECK_NODES = ["review", "judge", "prove"];
var ORDER = ["clone", "plan", "implement", "verify", ...CHECK_NODES, "publish"];
var LEGS = ["plan", "build", "fix"];
var LEG_NODES = {
  plan: ["plan"],
  build: ["implement", "verify", ...CHECK_NODES],
  fix: ["fix"]
};
var NODE_AGENTS = {
  review: ["reviewer", "rules", "security"],
  judge: ["judge"],
  prove: ["prover"]
};
var NODE_RECHECKER = { review: "reviewer", judge: "judge", prove: "prover" };
var PER_REPOSITORY = ["reviewer"];
var ALL_REPOSITORIES = "all";
var SEVERITIES = ["high", "medium", "low"];
var LABEL_PARTS = {
  plan: [],
  replan: [],
  implement: ["step", "agent", "repo"],
  gate: ["round"],
  fix: ["node", "round"],
  check: ["node", "agent", "repo"],
  recheck: ["node", "agent", "repo", "round"],
  verdict: ["pass"]
};
var KIND_AGENT = { plan: "planner", replan: "planner", gate: "gate", fix: "fixer", verdict: "verifier" };
function labelOf(kind, parts = {}) {
  return [kind, ...LABEL_PARTS[kind].map((part) => String(parts[part]))].join(":");
}
function parseLabel(label) {
  const [kind, ...values] = label.split(":");
  if (!kind || !(kind in LABEL_PARTS)) return null;
  const names = LABEL_PARTS[kind];
  if (values.length !== names.length || values.some((value) => !value)) return null;
  return { kind, parts: Object.fromEntries(names.map((name, i) => [name, values[i]])) };
}
function agentTypeOf(label) {
  return `${PLUGIN}:${label.parts.agent ?? KIND_AGENT[label.kind]}`;
}
var placeOf = (parts) => [parts.node, parts.agent, parts.repo, parts.index].join(":");
var isCheckNode = (node) => CHECK_NODES.includes(node);

// ../../scripts/run/answers.mts
var text = (description) => ({ type: "string", description });
var summary = text("What was done, in a sentence or two.");
var answer = (properties = {}, required = []) => ({
  type: "object",
  properties: { label: text("The label this answer was asked for, verbatim."), launch: text("The launch id this answer was asked for, verbatim."), ...properties },
  required: ["label", "launch", ...required]
});
var reported = (properties, required) => ({
  type: "object",
  properties: { where: text("The file and line, as path:line."), what: text("What is wrong, and what a user meets because of it."), ...properties },
  required: ["where", "what", ...required]
});
var plan = answer({
  summary: text("The plan in a sentence or two, for the developer at the plan checkpoint."),
  why: text("What changed since the last plan, when this replans."),
  steps: {
    type: "array",
    minItems: 1,
    description: "The steps in the order they land: per repository and module, the tests first.",
    items: {
      type: "object",
      properties: {
        agent: { type: "string", enum: ["test-author", "implementer"], description: "The agent that takes the step." },
        repo: text("The repository the step changes."),
        module: text("The module within it."),
        step: text("What the step does.")
      },
      required: ["agent", "repo", "step"]
    }
  }
}, ["summary", "steps"]);
var ANSWERS = {
  plan,
  replan: plan,
  implement: answer({ summary }),
  gate: answer({
    summary,
    green: { type: "boolean", description: "Whether the round the gate printed is green." },
    moved: { type: "boolean", description: "Whether the round the gate printed moved any worktree's content." },
    fixable: { type: "boolean", description: "Whether a step of the round is red on the change and green on its base: one a fixer can mend." },
    notNeeded: { type: "array", items: { type: "string" }, description: "The checking agents the round printed as not needed for the change." }
  }, ["green", "moved", "fixable", "notNeeded"]),
  fix: answer({ summary }),
  check: answer({
    findings: {
      type: "array",
      description: "What the change breaks; a high or medium finding blocks, a low one is a note.",
      items: reported({ severity: { type: "string", enum: SEVERITIES } }, ["severity"])
    },
    notes: { type: "array", description: "What a reader of the pull request should know, blocking nothing.", items: reported({}, []) },
    notRun: text("Why the check did not apply to this change, when it did not.")
  }),
  verdict: answer({
    verdicts: {
      type: "object",
      description: "Per finding, by its id or its place: empty when it holds.",
      additionalProperties: {
        type: "object",
        properties: {
          refutedBy: text("The path:line of the code that makes the finding false."),
          needsDesign: text("The question only the developer can answer.")
        }
      }
    }
  }, ["verdicts"]),
  recheck: answer({
    answers: {
      type: "array",
      items: {
        type: "object",
        properties: { id: text("The finding's id."), status: { type: "string", enum: ["fixed", "open"] } },
        required: ["id", "status"]
      }
    }
  }, ["answers"])
};
function planProblems(steps2, repos) {
  const problems = [];
  const coded = /* @__PURE__ */ new Set();
  steps2.forEach((s, i) => {
    if (!repos.includes(s.repo)) problems.push(`step ${i} changes ${s.repo}, which is not one of the run's repositories (${repos.join(", ")})`);
    const where = `${s.repo}/${s.module ?? ""}`;
    if (s.agent === "implementer") coded.add(where);
    else if (coded.has(where)) problems.push(`step ${i} writes tests for ${where} after code for it already landed: the tests come first`);
  });
  return problems;
}
var NAMES = { object: "an object", array: "a list", string: "a text", boolean: "true or false", integer: "a whole number" };
var kindOf = (value) => Array.isArray(value) ? "array" : value === null ? "null" : Number.isInteger(value) ? "integer" : typeof value;
var either = (values) => values.join(", ").replace(/, (?=[^,]*$)/, " or ");
function conforms(schema, value, at = "the answer") {
  if (kindOf(value) !== schema.type) return `${at} is not ${NAMES[schema.type]}`;
  const child = (key) => typeof key === "number" ? `${at}[${key}]` : at === "the answer" ? key : `${at}.${key}`;
  switch (schema.type) {
    case "string":
      return schema.enum && !schema.enum.includes(value) ? `${at} is ${either(schema.enum)}, not ${value}` : null;
    case "array": {
      const list2 = value;
      if (list2.length < (schema.minItems ?? 0)) return `${at} is empty`;
      for (const [index, item] of list2.entries()) {
        const wrong = conforms(schema.items, item, child(index));
        if (wrong) return wrong;
      }
      return null;
    }
    case "object": {
      const object2 = value;
      const missing = (schema.required ?? []).find((key) => object2[key] === void 0);
      if (missing) return `${child(missing)} is missing`;
      for (const [key, item] of Object.entries(object2)) {
        const rule = schema.properties?.[key] ?? schema.additionalProperties;
        const wrong = rule && item !== void 0 ? conforms(rule, item, child(key)) : null;
        if (wrong) return wrong;
      }
      return null;
    }
    default:
      return null;
  }
}

// ../../scripts/run/rules/blocking.mts
var BLOCKING = ["high", "medium"];
var blocking = (f) => BLOCKING.includes(f.severity);

// ../../scripts/run/rules/triage.mts
var isNeeded = (triage, agent2) => triage?.[agent2]?.needed !== false;
function dispatches(node, repos, triage) {
  return NODE_AGENTS[node].filter((agent2) => isNeeded(triage, agent2)).flatMap((agent2) => (PER_REPOSITORY.includes(agent2) ? repos : [ALL_REPOSITORIES]).map((repo) => ({ agent: agent2, repo })));
}
var triageFrom = (notNeededAgents) => Object.fromEntries(notNeededAgents.map((agent2) => [agent2, { needed: false, why: "the gate round found nothing for it to check" }]));

// ../../scripts/run/rules/proof.mts
var proofStale = (askedAt, movedAt) => askedAt !== null && [...movedAt].some((at) => at > askedAt);

// ../../scripts/run/rules/rounds.mts
var NO_ROUND = { moved: null, progress: null };
var GATE_LOOP = "verify";
function afterMoved(last, loop, moved) {
  const next = { ...last, [loop]: { ...last[loop] ?? NO_ROUND, moved } };
  if (moved && loop !== GATE_LOOP && last[GATE_LOOP]?.moved === false) next[GATE_LOOP] = { ...last[GATE_LOOP], moved: null };
  return next;
}
var roundsLeft = (spent, cap) => spent < cap;
var mayContinue = (facts, cap) => roundsLeft(facts.spent, cap) && facts.moved !== false && facts.progress !== false;
var gateMayFix = (redOnChange, facts, cap) => redOnChange && mayContinue(facts, cap);
var nodeMayFix = (open, facts, cap) => open && mayContinue(facts, cap);
function progressOf(round) {
  if (round.moved === false) return false;
  if (!round.answered) return null;
  return round.fixed;
}

// args.mts
var object = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var text2 = (value) => typeof value === "string" && value.length > 0;
var count = (value) => Number.isInteger(value) && value >= 0;
var handed = (value) => Array.isArray(value) && value.every((f) => object(f) && ["id", "node", "agent", "repo", "severity", "where", "what"].every((k) => typeof f[k] === "string"));
var texts = (value) => Array.isArray(value) && value.every((v) => typeof v === "string");
var known = (value) => value === null || typeof value === "boolean";
var LOOPS = [GATE_LOOP, ...CHECK_NODES];
var CHECKS = {
  key: text2,
  launch: text2,
  leg: (v) => LEGS.includes(v),
  nodes: texts,
  kind: text2,
  rounds: (v) => count(v) && v <= ROUNDS_CAP,
  folder: text2,
  scripts: text2,
  repos: (v) => Array.isArray(v) && v.length > 0 && v.every((r) => object(r) && text2(r.name) && text2(r.worktree) && text2(r.base)),
  paths: (v) => object(v) && ["brief", "plan", "gate", "ws"].every((k) => text2(v[k])),
  plan: (v, all) => v === null ? all.leg === "plan" : object(v) && Array.isArray(v.steps),
  findings: (v) => handed(v),
  remaining: (v) => object(v) && Array.isArray(v.steps) && v.steps.every(count) && typeof v.gate === "boolean" && texts(v.checks) && handed(v.verify),
  gate: (v) => v === null || object(v) && count(v.round) && typeof v.green === "boolean" && typeof v.redOnChange === "boolean",
  counters: (v) => object(v) && count(v.gateRound) && object(v.rounds) && LOOPS.every((n) => count(v.rounds[n])) && object(v.last) && LOOPS.every((n) => object(v.last[n]) && known(v.last[n].moved) && known(v.last[n].progress)),
  notes: (v) => object(v) && texts(v.plan) && texts(v.fix),
  refusal: texts
};
function validate(raw) {
  if (!object(raw)) throw new Error("relay:build-nodes is started with the arguments `run-record.mts args <key>` prints, and it was given none");
  const missing = Object.keys(CHECKS).filter((key) => !(key in raw));
  const unknown = Object.keys(raw).filter((key) => !(key in CHECKS));
  const wrong = Object.entries(CHECKS).filter(([key, check2]) => key in raw && !check2(raw[key], raw)).map(([key]) => key);
  const problems = [
    ...missing.length ? [`missing ${missing.join(", ")}`] : [],
    ...unknown.length ? [`unknown ${unknown.join(", ")}`] : [],
    ...wrong.length ? [`not as the record prints ${wrong.join(", ")}`] : []
  ];
  if (problems.length) {
    throw new Error(`relay:build-nodes refused its arguments (${problems.join("; ")}): start it with exactly what \`run-record.mts args ${text2(raw.key) ? raw.key : "<key>"}\` prints`);
  }
  return raw;
}

// prompts.mts
var lines = (...parts) => parts.filter((p) => typeof p === "string").join("\n");
var list = (items) => items.map((item) => `- ${item}`).join("\n");
var header = (args2, label) => `Run ${args2.key}, launch ${args2.launch}. Your answer carries label "${label}" and launch "${args2.launch}", verbatim.`;
var worktrees = (args2) => `Worktrees, each measured from its base commit:
${list(args2.repos.map((r) => `${r.name}: ${r.worktree} (base ${r.base})`))}`;
var steps = (all) => list(all.map((s, i) => `${i}. ${s.agent} in ${s.repo}${s.module ? `/${s.module}` : ""}: ${s.step}`));
var findings = (handed2) => list(handed2.map((f) => `${f.id} (${f.severity}, ${f.agent}) ${f.where}: ${f.what}`));
var plan2 = (args2, label, problems) => lines(
  header(args2, label),
  `The ticket and its signed-off design: ${args2.paths.brief}.`,
  worktrees(args2),
  args2.plan && `The plan this one replaces:
${steps(args2.plan.steps)}`,
  args2.notes.plan.length > 0 && `The developer's notes on the plan:
${list(args2.notes.plan)}`,
  problems.length > 0 && `Your last plan broke the run's rules; plan again so that none of these holds:
${list(problems)}`
);
var implement = (args2, label, index) => lines(
  header(args2, label),
  `The ticket and its signed-off design: ${args2.paths.brief}.`,
  worktrees(args2),
  `The plan:
${steps(args2.plan.steps)}`,
  `Take step ${index} only, in ${args2.repos.find((r) => r.name === args2.plan.steps[index].repo).worktree}.`
);
var gate = (args2, label, round) => lines(
  header(args2, label),
  `Run the gate's round ${round}, with the Bash tool's longest timeout (600000): cd "${args2.folder}" && node "${args2.scripts}/gate.mts" round ${shellWord(args2.key)}`,
  "If the call is moved to the background, run the same command again: it waits for the round already running. Answer only from the JSON a round printed.",
  `Answer green, moved and notNeeded as the JSON it prints says them, and fixable as whether its problems list is not empty. If it printed a round other than ${round}, say so in the summary.`
);
var fixGate = (args2, label, round) => lines(
  header(args2, label),
  worktrees(args2),
  `The gate's round ${round} is red. Its result and each step's log are in ${args2.paths.gate}; fix the steps red on the change, not those red on the base too.`,
  args2.notes.fix.length > 0 && `The developer's notes for the fixer:
${list(args2.notes.fix)}`
);
var check = (args2, label, node, repo) => lines(
  header(args2, label),
  `The ticket and its signed-off design: ${args2.paths.brief}.`,
  worktrees(args2),
  args2.plan && `The plan it was built to:
${steps(args2.plan.steps)}`,
  `Check the change as the ${node} node, ${repo === "all" ? "across every repository" : `in ${repo} only`}.`
);
var verdict = (args2, label, fresh) => lines(
  header(args2, label),
  worktrees(args2),
  `Verify each finding against the code, named by its place:
${list(fresh.map((f) => `${f.place} (${f.severity}, ${f.agent}) ${f.where}: ${f.what}`))}`
);
var fix = (args2, label, node, handed2) => lines(
  header(args2, label),
  worktrees(args2),
  `Fix the ${node} node's open findings, by id:
${findings(handed2)}`,
  args2.notes.fix.length > 0 && `The developer's notes for the fixer:
${list(args2.notes.fix)}`
);
var recheck = (args2, label, node, handed2) => lines(
  header(args2, label),
  worktrees(args2),
  `A fixer has just worked on these findings of the ${node} node. Say of each, by id, whether the code now fixes it or it is still open:
${findings(handed2)}`
);

// legs.mts
var Stopped = class extends Error {
};
function pinned(kind, label, launch) {
  const schema = ANSWERS[kind];
  return { ...schema, properties: { ...schema.properties, label: { type: "string", const: label }, launch: { type: "string", const: launch } } };
}
var recheckerOf = (finding) => (isCheckNode(finding.node) ? NODE_RECHECKER[finding.node] : void 0) ?? finding.agent;
var PROVED_BEFORE_LAUNCH = -1;
var Conductor = class {
  asked = [];
  gateRound;
  /** Whether the latest gate round is red by a step of the change's own. */
  redOnChange;
  /** The checks the latest gate round of this launch finds needed; undefined before one ran, when the record's remaining checks
   *  are already triaged. */
  triage = void 0;
  /** Each loop's rounds spent and how its last one ended, from the record's facts on and this leg's answers. */
  spent;
  last;
  /** Where in `asked` each fix round of this launch whose gate moved the content was answered. */
  movedAt = [];
  args;
  rt;
  constructor(args2, rt) {
    this.args = args2;
    this.rt = rt;
    this.gateRound = args2.counters.gateRound;
    this.redOnChange = args2.gate?.redOnChange ?? false;
    this.spent = { ...args2.counters.rounds };
    this.last = { ...args2.counters.last };
  }
  facts(loop) {
    return { spent: this.spent[loop], ...this.last[loop] };
  }
  /** The gate after `loop`'s fix round found whether it moved the content. */
  moved(loop, moved) {
    this.last = afterMoved(this.last, loop, moved);
    if (moved) this.movedAt.push(this.asked.length - 1);
  }
  get repos() {
    return this.args.repos.map((r) => r.name);
  }
  /** Ask one agent; a missing answer stops the leg. */
  async ask(kind, parts, prompt, phase) {
    const label = labelOf(kind, parts);
    this.asked.push(label);
    const answer2 = await this.rt.agent(prompt(label), { label, phase, agentType: agentTypeOf(parseLabel(label)), schema: pinned(kind, label, this.args.launch) });
    if (answer2 === null || answer2 === void 0) throw new Stopped(`${label} gave no answer`);
    return answer2;
  }
  /** Every thunk at once; any that did not finish stops the leg. */
  async all(thunks, what) {
    const results = await this.rt.parallel(thunks);
    if (results.some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
    return results;
  }
  async gate() {
    const round = ++this.gateRound;
    const answer2 = await this.ask("gate", { round }, (label) => gate(this.args, label, round), "Gate");
    this.redOnChange = answer2.fixable;
    this.triage = triageFrom(answer2.notNeeded);
    return answer2;
  }
  /** The gate's fix rounds, each the fixer then the gate, while the rules give it one. */
  async gateRounds() {
    while (gateMayFix(this.redOnChange, this.facts(GATE_LOOP), this.args.rounds)) {
      const round = ++this.spent[GATE_LOOP];
      const red = this.gateRound;
      await this.ask("fix", { node: GATE_LOOP, round }, (label) => fixGate(this.args, label, red), "Gate");
      this.moved(GATE_LOOP, (await this.gate()).moved);
    }
  }
  /** The given checks at once; the blocking findings they report, each at its place. */
  async checks(dispatched) {
    const answers = await this.all(dispatched.map((d) => () => this.ask("check", d, (label) => check(this.args, label, d.node, d.repo), "Check")), "the checks");
    return dispatched.flatMap((d, k) => (answers[k].findings ?? []).flatMap((f, index) => blocking(f) ? [{ place: placeOf({ ...d, index }), ...d, severity: f.severity, where: f.where, what: f.what }] : []));
  }
  /** One verifier on the new high and medium findings, when there are any. */
  async verify(fresh, pass) {
    if (!fresh.length) return;
    await this.ask("verdict", { pass }, (label) => verdict(this.args, label, fresh), "Verify");
  }
};
async function planLeg(c) {
  const kind = c.args.plan ? "replan" : "plan";
  let problems = [...c.args.refusal];
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer2 = await c.ask(kind, {}, (label) => plan2(c.args, label, problems), "Plan");
    const shape = conforms(ANSWERS[kind], answer2);
    problems = shape ? [shape] : planProblems(answer2.steps, c.repos);
    if (!problems.length) return;
  }
  throw new Stopped(`the plan broke the run's rules twice: ${problems.join("; ")}`);
}
async function buildLeg(c) {
  const { remaining } = c.args;
  if (remaining.steps.length) {
    const steps2 = c.args.plan.steps;
    await c.all(c.repos.map((repo) => async () => {
      for (const index of remaining.steps) {
        const step = steps2[index];
        if (step.repo !== repo) continue;
        await c.ask("implement", { step: index, agent: step.agent, repo }, (label) => implement(c.args, label, index), "Implement");
      }
      return true;
    }), "the repositories' steps");
  }
  if (remaining.gate) {
    await c.gate();
    await c.gateRounds();
  }
  const dispatched = remaining.checks.map((label) => parseLabel(label).parts).map((p) => ({ node: p.node, agent: p.agent, repo: p.repo })).filter((d) => isNeeded(c.triage, d.agent));
  const fresh = await c.checks(dispatched);
  const verdictsAwaited = remaining.verify.map((f) => ({ place: f.id, node: f.node, agent: f.agent, repo: f.repo, severity: f.severity, where: f.where, what: f.what }));
  await c.verify([...fresh, ...verdictsAwaited], 1);
}
async function fixLeg(c) {
  await c.gateRounds();
  for (const node of CHECK_NODES) {
    let open = c.args.findings.filter((f) => f.node === node);
    while (nodeMayFix(open.length > 0, c.facts(node), c.args.rounds)) {
      const round = ++c.spent[node];
      const handed2 = open;
      await c.ask("fix", { node, round }, (label) => fix(c.args, label, node, handed2), "Fix");
      const { moved } = await c.gate();
      c.moved(node, moved);
      const fixed = await recheck2(c, node, round, handed2);
      open = handed2.filter((f) => !fixed.has(f.id));
      c.last = { ...c.last, [node]: { ...c.last[node], progress: progressOf({ moved, answered: true, fixed: fixed.size > 0 }) } };
    }
  }
  await c.gateRounds();
  if (proofStale(PROVED_BEFORE_LAUNCH, c.movedAt)) await c.verify(await c.checks(dispatches("prove", c.repos).map((d) => ({ node: "prove", ...d }))), 2);
}
async function recheck2(c, node, round, handed2) {
  const groups = /* @__PURE__ */ new Map();
  for (const f of handed2) {
    const key = `${recheckerOf(f)}:${f.repo}`;
    groups.set(key, [...groups.get(key) ?? [], f]);
  }
  const answers = await c.all([...groups.values()].map((group) => () => c.ask("recheck", { node, agent: recheckerOf(group[0]), repo: group[0].repo, round }, (label) => recheck(c.args, label, node, group), "Fix")), "the rechecks");
  const ids = new Set(handed2.map((f) => f.id));
  return new Set(answers.flatMap((a) => a.answers.filter((x) => x.status === "fixed" && ids.has(x.id)).map((x) => x.id)));
}
var LEGS2 = { plan: planLeg, build: buildLeg, fix: fixLeg };
async function run(raw, rt) {
  const args2 = validate(raw);
  const c = new Conductor(args2, rt);
  const result = { key: args2.key, launch: args2.launch, leg: args2.leg, asked: c.asked };
  try {
    await LEGS2[args2.leg](c);
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    result.stopped = error.message;
    rt.log(`stopped: ${error.message}`);
  }
  return result;
}

// build-nodes.mts
__result = await run(args, { agent, parallel, log });

return __result;
