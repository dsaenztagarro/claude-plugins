// The brief each drive agent is handed: the data of this launch only. How an
// agent works, and what it must never do, is in its file under agents/.
import type { DriveArgs, Briefed, Point, Raw } from './drive-args.mts';

const lines = (...parts: (string | false | null | undefined)[]) => parts.filter((p): p is string => typeof p === 'string').join('\n');
const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

const header = (args: DriveArgs, label: string) =>
  `Drive ${args.roadmap}, launch ${args.launch}. Your answer carries label "${label}" and launch "${args.launch}", verbatim.`;

export const design = (args: DriveArgs, label: string, ticket: Briefed) => lines(
  header(args, label),
  `The ticket as the tracker holds it: ${ticket.brief}. It has no design a person signed off; design it without asking.`,
);

export const clarify = (args: DriveArgs, label: string) => lines(
  header(args, label),
  `Merge these raw points, and attach every ticket each affects. The tickets of this drive: ${args.known.join(', ')}.`,
  list(args.raw.map((r: Raw) => `${r.id} (${r.source}, ${r.ticket}) ${r.paths.join(' ')}: ${r.what}`)),
);

export const decide = (args: DriveArgs, label: string, point: Point) => lines(
  header(args, label),
  `Decide point ${point.id}: ${point.question}`,
  `Tickets it affects: ${point.tickets.join(', ')}.`,
  point.paths.length > 0 && `Code it touches: ${point.paths.join(', ')}.`,
  point.theme !== 'none' && `Decision record: ${point.theme}.`,
);

export const review = (args: DriveArgs, label: string) => lines(
  header(args, label),
  `Review epic ${args.epic!.id} at the heads below against each ticket's design.`,
  `Heads, by repository (the commit to review, not the branch):\n${list(Object.entries(args.epic!.heads).map(([name, head]) => `${name}: ${head}`))}`,
  `Repositories, each a clone to diff in; fetch the head first when the clone lacks it, then diff the default branch against that commit (\`<default>...<head>\`):\n${list(args.epic!.repos.map((r) => `${r.name}: ${r.clone}, branch ${r.branch}`))}`,
  'Answer `diffed` with each repository and the full head you diffed, exactly as named above.',
  `Each ticket's design:\n${list(args.epic!.tickets.map((t) => `${t.id}: ${t.brief}`))}`,
);

export const audit = (args: DriveArgs, label: string) => lines(
  header(args, label),
  `Audit the live lines of epic ${args.audit!.epic} before any ticket of it builds. Each line is listed with the probe the drive recorded for it; judge from the line and that probe, and report no probe result of your own.`,
  `The epic's done-when lines, each to map to the live lines that prove it:\n${list(args.audit!.doneWhen)}`,
  `Each ticket's design, and its live lines with their probes:\n${list(args.audit!.tickets.map((t) => `${t.id}: ${t.brief}\n${t.lines.map((l) => `  - ${l.id} ${l.title}: ${l.probe ? (l.probe.ok ? 'probe green' : `probe red (${l.probe.problems.join('; ')})`) : 'not probed (already built)'}`).join('\n')}`))}`,
);

export const navigate = (args: DriveArgs, label: string) => {
  const n = args.navigate!;
  return lines(
    header(args, label),
    `Look across epic ${n.epic} (${n.reason}${n.crossed.length ? `: ${n.crossed.join(', ')}` : ''}) and say whether its plan still fits the code: continue, amend, insert or redirect, with the evidence.`,
    `The plan: ${n.plan}`,
    `Each repository's epic branch head, in the drive's clone (diff the default branch against the commit):\n${list(Object.entries(n.heads).map(([name, head]) => `${name}: ${head}, clone ${n.repos.find((r) => r.name === name)?.clone ?? ''}`))}`,
    `Run \`node ${args.scripts}/drive.mts signals ${args.roadmap}\` for what the runs and decisions show.`,
    `The designs of the tickets still to build:\n${list(n.designs.map((t) => `${t.id}: ${t.brief}`))}`,
    n.decisions && `The decisions ticket ${n.decisions.id}: ${n.decisions.brief}`,
  );
};
