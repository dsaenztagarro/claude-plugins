export const meta = {
  name: 'drive-nodes',
  description: 'One leg of a relay drive: the designer for each ticket with no design, the clarifier over the raw points, the decider for each point, or the reviewer of an epic',
  whenToUse: 'Started by the relay drive skill with exactly the arguments `drive.mts args <roadmap> <leg>` prints; never on its own',
  phases: [
    { title: 'Design' },
    { title: 'Clarify' },
    { title: 'Decide' },
    { title: 'Review' },
  ],
}

// Built from workflows/src by dev/build.mts: edit the sources, then `npm --prefix dev run build`.
let __result;

// ../../scripts/run/model.mts
var PLUGIN = "relay";
var CHECK_NODES = ["review", "judge", "prove", "live"];
var ORDER = ["clone", "plan", "implement", "verify", ...CHECK_NODES, "publish"];
var LEG_NODES = {
  plan: ["plan"],
  build: ["implement", "verify", ...CHECK_NODES],
  fix: ["fix"]
};
var SEVERITIES = ["high", "medium", "low"];

// ../../scripts/run/answer-contract.mts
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
var SCHEMAS = {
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

// ../../scripts/run/drive-contract.mts
var DRIVE_LABEL_PARTS = { design: ["ticket"], clarify: [], decide: ["point"], review: ["epic"] };
var DRIVE_KINDS = Object.keys(DRIVE_LABEL_PARTS);
var DRIVE_AGENT = { design: "designer", clarify: "clarifier", decide: "decider", review: "epic-reviewer" };
var driveLabel = (kind, parts = {}) => [kind, ...DRIVE_LABEL_PARTS[kind].map((part) => parts[part])].join(":");
function parseDriveLabel(label) {
  const [kind, ...values] = label.split(":");
  if (!kind || !(kind in DRIVE_LABEL_PARTS)) return null;
  const names = DRIVE_LABEL_PARTS[kind];
  if (values.length !== names.length || values.some((v) => !v)) return null;
  return { kind, parts: Object.fromEntries(names.map((n, i) => [n, values[i]])) };
}
var driveAgentOf = (label) => `${PLUGIN}:${DRIVE_AGENT[label.kind]}`;
var list = (description) => ({ type: "array", description, items: { type: "string" } });
var point = (extra = {}, required = []) => ({
  type: "object",
  properties: {
    question: text("The question only a decision can settle."),
    paths: list("The code it touches, each as path:line."),
    theme: text("The file name of one of the project's decision records, or none."),
    ...extra
  },
  required: ["question", "paths", "theme", ...required]
});
var live = {
  type: "object",
  properties: {
    title: text("What the check shows."),
    role: text("The target's role, as relay.json declares it."),
    environment: { type: "string", enum: ["isolated", "shared"] },
    access: { type: "string", enum: ["read", "write"] },
    run: list("The commands that drive the check, in order."),
    exit: { type: "integer", description: "The exit code the last command is expected to give." },
    stdout: text("A regular expression the last command's stdout must match.")
  },
  required: ["title", "role", "environment", "access", "run", "exit", "stdout"]
};
var DRIVE_SCHEMAS = {
  design: answer({
    kind: { type: "string", enum: ["story", "bug"] },
    decisions: list("One line per decision, and why."),
    repositories: list("owner/repo, one per line, the ticket's own included."),
    acceptance: { type: "array", minItems: 1, description: "One line per behaviour the change must show, each provable by a test or a command.", items: { type: "string" } },
    cause: text("A bug's cause and the failing test, by file and name; empty for a story."),
    live: { type: "array", description: "Checks a command can run against a declared target; a check with no oracle is an open point instead.", items: live },
    open: { type: "array", description: "What the ticket leaves open that only a decision settles.", items: point() }
  }, ["kind", "decisions", "repositories", "acceptance", "live", "open"]),
  clarify: answer({
    points: {
      type: "array",
      description: "The raw points merged: duplicates become one point that names every ticket it affects.",
      items: point({ from: list("The ids of the raw points it covers."), tickets: list("Every ticket it affects.") }, ["from", "tickets"])
    }
  }, ["points"]),
  decide: answer({
    decision: text("The decision, in a sentence or two."),
    rationale: text("Why, from the code, the decision records and the research."),
    sources: list("A path:line, a decision-record path or an https:// URL each."),
    dismiss: { type: "boolean", description: "True when the decision is to leave a finding as it is." }
  }, ["decision", "rationale", "sources"]),
  review: answer({
    approved: { type: "boolean", description: "Whether the epic's diff meets every ticket's design." },
    summary: text("What was checked, and what is missing when not approved."),
    diffed: {
      type: "array",
      description: "One entry per repository: the commit you diffed against the default branch, exactly as the brief names it.",
      items: { type: "object", properties: { repository: text("The repository, as the brief names it."), head: text("The full commit SHA you diffed.") }, required: ["repository", "head"] }
    }
  }, ["approved", "summary", "diffed"])
};

// drive-args.mts
var object = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var text2 = (value) => typeof value === "string" && value.length > 0;
var texts = (value) => Array.isArray(value) && value.every((v) => typeof v === "string");
var each = (value, ok) => Array.isArray(value) && value.every((item) => object(item) && ok(item));
var CHECKS = {
  launch: text2,
  leg: (v) => DRIVE_KINDS.includes(v),
  roadmap: text2,
  folder: text2,
  scripts: text2,
  tickets: (v, all) => each(v, (t) => text2(t.id) && text2(t.brief)) && (all.leg !== "design" || v.length > 0),
  raw: (v, all) => each(v, (r) => text2(r.id) && text2(r.ticket) && text2(r.source) && text2(r.what) && texts(r.paths)) && (all.leg !== "clarify" || v.length > 0),
  known: texts,
  points: (v, all) => each(v, (p) => text2(p.id) && text2(p.question) && texts(p.tickets) && texts(p.paths) && text2(p.theme)) && (all.leg !== "decide" || v.length > 0),
  epic: (v, all) => v === null ? all.leg !== "review" : object(v) && text2(v.id) && object(v.heads) && each(v.repos, (r) => text2(r.name) && text2(r.clone) && text2(r.branch)) && each(v.tickets, (t) => text2(t.id) && typeof t.brief === "string")
};
function validate(raw) {
  if (!object(raw)) throw new Error("relay:drive-nodes is started with the arguments `drive.mts args <roadmap> <leg>` prints, and it was given none");
  const missing = Object.keys(CHECKS).filter((key) => !(key in raw));
  const unknown = Object.keys(raw).filter((key) => !(key in CHECKS));
  const wrong = Object.entries(CHECKS).filter(([key, check]) => key in raw && !check(raw[key], raw)).map(([key]) => key);
  const problems = [
    ...missing.length ? [`missing ${missing.join(", ")}`] : [],
    ...unknown.length ? [`unknown ${unknown.join(", ")}`] : [],
    ...wrong.length ? [`not as the record prints ${wrong.join(", ")}`] : []
  ];
  if (problems.length) throw new Error(`relay:drive-nodes refused its arguments (${problems.join("; ")}): start it with exactly what \`drive.mts args\` prints`);
  return raw;
}

// drive-prompts.mts
var lines = (...parts) => parts.filter((p) => typeof p === "string").join("\n");
var list2 = (items) => items.map((item) => `- ${item}`).join("\n");
var header = (args2, label) => `Drive ${args2.roadmap}, launch ${args2.launch}. Your answer carries label "${label}" and launch "${args2.launch}", verbatim.`;
var design = (args2, label, ticket) => lines(
  header(args2, label),
  `The ticket as the tracker holds it: ${ticket.brief}. It has no design a person signed off; design it without asking.`
);
var clarify = (args2, label) => lines(
  header(args2, label),
  `Merge these raw points, and attach every ticket each affects. The tickets of this drive: ${args2.known.join(", ")}.`,
  list2(args2.raw.map((r) => `${r.id} (${r.source}, ${r.ticket}) ${r.paths.join(" ")}: ${r.what}`))
);
var decide = (args2, label, point2) => lines(
  header(args2, label),
  `Decide point ${point2.id}: ${point2.question}`,
  `Tickets it affects: ${point2.tickets.join(", ")}.`,
  point2.paths.length > 0 && `Code it touches: ${point2.paths.join(", ")}.`,
  point2.theme !== "none" && `Decision record: ${point2.theme}.`
);
var review = (args2, label) => lines(
  header(args2, label),
  `Review epic ${args2.epic.id} at the heads below against each ticket's design.`,
  `Heads, by repository (the commit to review, not the branch):
${list2(Object.entries(args2.epic.heads).map(([name, head]) => `${name}: ${head}`))}`,
  `Repositories, each a clone to diff in; fetch the head first when the clone lacks it, then diff the default branch against that commit (\`<default>...<head>\`):
${list2(args2.epic.repos.map((r) => `${r.name}: ${r.clone}, branch ${r.branch}`))}`,
  "Answer `diffed` with each repository and the full head you diffed, exactly as named above.",
  `Each ticket's design:
${list2(args2.epic.tickets.map((t) => `${t.id}: ${t.brief}`))}`
);

// drive-legs.mts
var Stopped = class extends Error {
};
var PHASE = { design: "Design", clarify: "Clarify", decide: "Decide", review: "Review" };
function pinned(kind, label, launch) {
  const schema = DRIVE_SCHEMAS[kind];
  return { ...schema, properties: { ...schema.properties, label: { type: "string", const: label }, launch: { type: "string", const: launch } } };
}
async function run(raw, rt) {
  const args2 = validate(raw);
  const asked = [];
  const result = { launch: args2.launch, leg: args2.leg, asked };
  const ask = async (kind, parts, prompt) => {
    const label = driveLabel(kind, parts);
    asked.push(label);
    const answer2 = await rt.agent(prompt(label), { label, phase: PHASE[kind], agentType: driveAgentOf(parseDriveLabel(label)), schema: pinned(kind, label, args2.launch) });
    if (answer2 === null || answer2 === void 0) throw new Stopped(`${label} gave no answer`);
    return answer2;
  };
  const all = async (thunks, what) => {
    if ((await rt.parallel(thunks)).some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
  };
  try {
    switch (args2.leg) {
      case "design":
        await all(args2.tickets.map((t) => () => ask("design", { ticket: t.id }, (label) => design(args2, label, t))), "the designers");
        break;
      case "clarify":
        await ask("clarify", {}, (label) => clarify(args2, label));
        break;
      case "decide":
        await all(args2.points.map((p) => () => ask("decide", { point: p.id }, (label) => decide(args2, label, p))), "the deciders");
        break;
      case "review":
        await ask("review", { epic: args2.epic.id }, (label) => review(args2, label));
        break;
    }
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    result.stopped = error.message;
    rt.log(`stopped: ${error.message}`);
  }
  return result;
}

// drive-nodes.mts
__result = await run(args, { agent, parallel, log });

return __result;
