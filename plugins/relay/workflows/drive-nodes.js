export const meta = {
  name: 'drive-nodes',
  description: 'A relay drive\'s agents over what the drive hands them: the designer for each ticket with no design, the clarifier over the raw points, the decider for each point, the auditor, the navigator or the reviewer of an epic',
  whenToUse: 'Started by the relay drive skill with the arguments `drive.mts args <roadmap>` prints; never on its own',
  phases: [
    { title: 'Design' },
    { title: 'Clarify' },
    { title: 'Decide' },
    { title: 'Audit' },
    { title: 'Navigate' },
    { title: 'Review' },
  ],
}

// Built from workflows/src by dev/build.mts: edit the sources, then `npm --prefix dev run build`.
let __result;

// ../../scripts/run/model.mts
var PLUGIN = "relay";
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
  implement: answer({ summary }),
  gate: answer({
    summary,
    round: { type: "integer", description: "The round the gate printed: the record reads its result from the gate's own file." },
    green: { type: "boolean", description: "Whether the round the gate printed is green." },
    moved: { type: "boolean", description: "Whether the round the gate printed moved any worktree's content." },
    fixable: { type: "boolean", description: "Whether a step of the round is red on the change and green on its base: one a fixer can mend." },
    notNeeded: { type: "array", items: { type: "string" }, description: "The checking agents the round printed as not needed for the change." }
  }, ["round", "green", "moved", "fixable", "notNeeded"]),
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
var DRIVE_LABEL_PARTS = { design: ["ticket"], clarify: [], decide: ["point"], review: ["epic"], audit: ["epic"], navigate: ["epic"] };
var DRIVE_KINDS = Object.keys(DRIVE_LABEL_PARTS);
var DRIVE_AGENT = { design: "designer", clarify: "clarifier", decide: "decider", review: "epic-reviewer", audit: "verification-auditor", navigate: "navigator" };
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
var replan = {
  type: "object",
  description: "The changes to the tracker this answer asks for; every ticket it creates, closes or amends is made by the session, and a ticket a person signed off is never touched.",
  properties: {
    create: {
      type: "array",
      description: "Tickets to create under the epic.",
      items: { type: "object", properties: { title: text("The new ticket's title."), body: text("Its description."), blockedBy: list("Tickets that must merge before it."), blocks: list("Tickets that wait for it: it is placed first.") }, required: ["title", "body", "blockedBy", "blocks"] }
    },
    supersede: {
      type: "array",
      description: "Tickets to close as not planned, each linking its replacement.",
      items: { type: "object", properties: { ticket: text("The ticket to close."), replacement: text("A ticket of this drive, or create:<n> for the n-th ticket of this answer (from 0).") }, required: ["ticket", "replacement"] }
    },
    amend: {
      type: "array",
      description: "Tickets whose description is replaced.",
      items: { type: "object", properties: { ticket: text("The ticket to amend."), body: text("Its whole new description.") }, required: ["ticket", "body"] }
    }
  }
};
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
    dismiss: { type: "boolean", description: "True when the decision is to leave a finding as it is." },
    replan
  }, ["decision", "rationale", "sources"]),
  review: answer({
    approved: { type: "boolean", description: "Whether the epic's diff meets every ticket's design." },
    summary: text("What was checked, and what is missing when not approved."),
    diffed: {
      type: "array",
      description: "One entry per repository: the commit you diffed against the default branch, exactly as the brief names it.",
      items: { type: "object", properties: { repository: text("The repository, as the brief names it."), head: text("The full commit SHA you diffed.") }, required: ["repository", "head"] }
    }
  }, ["approved", "summary", "diffed"]),
  audit: answer({
    lines: {
      type: "array",
      description: "One entry per live line the brief lists with a probe: whether a command alone can run it.",
      items: { type: "object", properties: { ticket: text("The ticket, as the brief names it."), line: text("The line, as the brief names it."), autonomous: { type: "boolean", description: "Whether the line needs nobody to look or act." }, why: text("Why, from the line and the probe recorded beside it.") }, required: ["ticket", "line", "autonomous", "why"] }
    },
    coverage: {
      type: "array",
      description: "One entry per line of the epic's done-when, as the brief gives it: the live lines that prove it, which may be none.",
      items: { type: "object", properties: { done: text("The done-when line, verbatim."), covered: { type: "array", items: { type: "object", properties: { ticket: text("The ticket."), line: text("Its live line.") }, required: ["ticket", "line"] } } }, required: ["done", "covered"] }
    },
    summary: text("What was checked.")
  }, ["lines", "coverage", "summary"]),
  navigate: answer({
    verdict: { type: "string", enum: ["continue", "amend", "insert", "redirect"], description: "Whether the epic goes on as planned, or its plan changes." },
    evidence: list("Each a path:line, a ticket id or a signal the verdict rests on; none means continue."),
    summary: text("What was seen across the epic."),
    replan
  }, ["verdict", "evidence", "summary"])
};

// drive-args.mts
var object = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var text2 = (value) => typeof value === "string" && value.length > 0;
var texts = (value) => Array.isArray(value) && value.every((v) => typeof v === "string");
var each = (value, ok) => Array.isArray(value) && value.every((item) => object(item) && ok(item));
var probeOk = (p) => p === null || object(p) && typeof p.ok === "boolean" && texts(p.problems);
var auditOk = (a) => text2(a.epic) && text2(a.title) && texts(a.doneWhen) && each(a.tickets, (t) => text2(t.id) && typeof t.brief === "string" && each(t.lines, (l) => text2(l.id) && text2(l.digest) && typeof l.title === "string" && probeOk(l.probe)));
var navigateOk = (n) => text2(n.epic) && text2(n.title) && text2(n.reason) && texts(n.crossed) && object(n.heads) && each(n.repos, (r) => text2(r.name) && text2(r.clone) && text2(r.branch)) && text2(n.plan) && each(n.designs, (t) => text2(t.id) && typeof t.brief === "string") && (n.decisions === null || object(n.decisions) && text2(n.decisions.id) && typeof n.decisions.brief === "string");
var CHECKS = {
  launch: text2,
  roadmap: text2,
  folder: text2,
  scripts: text2,
  tickets: (v) => each(v, (t) => text2(t.id) && text2(t.brief)),
  raw: (v) => each(v, (r) => text2(r.id) && text2(r.ticket) && text2(r.source) && text2(r.what) && texts(r.paths)),
  known: texts,
  points: (v) => each(v, (p) => text2(p.id) && text2(p.question) && texts(p.tickets) && texts(p.paths) && text2(p.theme)),
  audit: (v) => v === null || object(v) && auditOk(v),
  navigate: (v) => v === null || object(v) && navigateOk(v),
  epic: (v) => v === null || object(v) && text2(v.id) && object(v.heads) && each(v.repos, (r) => text2(r.name) && text2(r.clone) && text2(r.branch)) && each(v.tickets, (t) => text2(t.id) && typeof t.brief === "string"),
  handed: (v) => each(v, (h) => text2(h.label))
};
function validate(raw) {
  if (!object(raw)) throw new Error("relay:drive-nodes is started with the arguments `drive.mts args <roadmap>` prints, and it was given none");
  const missing = Object.keys(CHECKS).filter((key) => !(key in raw));
  const wrong = Object.entries(CHECKS).filter(([key, check2]) => key in raw && !check2(raw[key])).map(([key]) => key);
  const problems = [...missing.length ? [`missing ${missing.join(", ")}`] : [], ...wrong.length ? [`not as the record prints ${wrong.join(", ")}`] : []];
  if (problems.length) throw new Error(`relay:drive-nodes refused its arguments (${problems.join("; ")}): start it with what \`drive.mts args\` prints`);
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
var audit = (args2, label) => lines(
  header(args2, label),
  `Audit the live lines of epic ${args2.audit.epic} before any ticket of it builds. Each line is listed with the probe the drive recorded for it; judge from the line and that probe, and report no probe result of your own.`,
  `The epic's done-when lines, each to map to the live lines that prove it:
${list2(args2.audit.doneWhen)}`,
  `Each ticket's design, and its live lines with their probes:
${list2(args2.audit.tickets.map((t) => `${t.id}: ${t.brief}
${t.lines.map((l) => `  - ${l.id} ${l.title}: ${l.probe ? l.probe.ok ? "probe green" : `probe red (${l.probe.problems.join("; ")})` : "not probed (already built)"}`).join("\n")}`))}`
);
var navigate = (args2, label) => {
  const n = args2.navigate;
  return lines(
    header(args2, label),
    `Look across epic ${n.epic} (${n.reason}${n.crossed.length ? `: ${n.crossed.join(", ")}` : ""}) and say whether its plan still fits the code: continue, amend, insert or redirect, with the evidence.`,
    `The plan: ${n.plan}`,
    `Each repository's epic branch head, in the drive's clone (diff the default branch against the commit):
${list2(Object.entries(n.heads).map(([name, head]) => `${name}: ${head}, clone ${n.repos.find((r) => r.name === name)?.clone ?? ""}`))}`,
    `Run \`node ${args2.scripts}/drive.mts signals ${args2.roadmap}\` for what the runs and decisions show.`,
    `The designs of the tickets still to build:
${list2(n.designs.map((t) => `${t.id}: ${t.brief}`))}`,
    n.decisions && `The decisions ticket ${n.decisions.id}: ${n.decisions.brief}`
  );
};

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

// start.mts
function pinned(schema, label, launch) {
  const s = schema;
  return { ...s, properties: { ...s.properties, label: { type: "string", const: label }, launch: { type: "string", const: launch } } };
}

// drive-flow.mts
var PHASE = { design: "Design", clarify: "Clarify", decide: "Decide", review: "Review", audit: "Audit", navigate: "Navigate" };
function* driveFlow(args2) {
  const answered = new Set(args2.handed.map((h) => h.label));
  const asked = [];
  const next = [];
  function* ask(kind, parts, prompt) {
    const label = driveLabel(kind, parts);
    if (answered.has(label)) return true;
    asked.push(label);
    const answer2 = yield { ask: { label, kind, prompt: prompt(label), phase: PHASE[kind] } };
    if (answer2 === null || answer2 === void 0) {
      next.push(label);
      throw new Stopped(`${label} gave no answer`);
    }
    return answer2;
  }
  function* all(flows, what) {
    const results = yield { all: flows };
    if (results.some((r) => r === null)) throw new Stopped(`${what} did not all finish`);
  }
  try {
    yield* all(args2.tickets.map((t) => ask("design", { ticket: t.id }, (label) => design(args2, label, t))), "the designers");
    if (args2.raw.length) yield* ask("clarify", {}, (label) => clarify(args2, label));
    yield* all(args2.points.map((p) => ask("decide", { point: p.id }, (label) => decide(args2, label, p))), "the deciders");
    if (args2.audit) yield* ask("audit", { epic: args2.audit.epic }, (label) => audit(args2, label));
    if (args2.navigate) yield* ask("navigate", { epic: args2.navigate.epic }, (label) => navigate(args2, label));
    if (args2.epic) yield* ask("review", { epic: args2.epic.id }, (label) => review(args2, label));
    return { launch: args2.launch, asked, done: true, next };
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    return { launch: args2.launch, asked, done: false, next };
  }
}
async function startDrive(raw, rt) {
  const args2 = validate(raw);
  const result = await conduct(driveFlow(args2), rt, (ask) => ({
    label: ask.label,
    phase: ask.phase,
    agentType: driveAgentOf(parseDriveLabel(ask.label)),
    schema: pinned(DRIVE_SCHEMAS[ask.kind], ask.label, args2.launch)
  }));
  if (!result.done) rt.log(`stopped: ${result.next.join(" ")} gave no answer`);
  return result;
}

// drive-nodes.mts
__result = await startDrive(args, { agent, parallel, log });

return __result;
