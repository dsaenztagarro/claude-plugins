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
