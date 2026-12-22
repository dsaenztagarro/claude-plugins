// What a drive writes to the tracker, rendered from the record's facts alone:
// a ticket's design block, written without a person, and the standing
// decisions ticket. Nothing here reads the tracker or the clock; the caller
// hands in the date.
import type { DriveBody } from './drive-contract.mts';
import type { DriveView, PointView } from './drive-view.mts';

const bullets = (items: readonly string[]) => items.map((i) => `- ${i}`);

/** The `<!-- design:start -->` block for a designer's answer: `**Autonomous:**` stands where a person's `**Signed off:**` would, so it is never read as one. */
export function designBlock(answer: DriveBody<'design'>, roadmap: string, date: string, outcomes: readonly string[] = []): string {
  const { live } = answer;
  return [
    '<!-- design:start -->',
    '## Design',
    '',
    `**Kind:** ${answer.kind}`,
    '',
    '### Decisions',
    ...bullets([...(answer.decisions ?? []), ...outcomes]),
    '',
    '### Repositories',
    ...bullets(answer.repositories ?? []),
    ...(live.length
      ? ['', '### Live checks', ...live.flatMap((l) => [
        `- ${l.title}`, `  - role: ${l.role}`, `  - environment: ${l.environment}`, `  - access: ${l.access}`,
        ...l.run.map((c) => `  - run: ${c}`), `  - expect: exit ${l.exit}, stdout /${l.stdout}/`,
      ])]
      : []),
    ...(answer.kind === 'bug' && answer.cause ? ['', '### Cause', answer.cause] : []),
    '',
    '### Acceptance',
    ...bullets(answer.acceptance ?? []),
    '',
    `**Autonomous:** relay:drive ${roadmap}, ${date}`,
    '<!-- design:end -->',
  ].join('\n');
}

const BLOCK = /<!-- design:start -->[\s\S]*?<!-- design:end -->/;

/** The ticket's description with the design block replaced, or appended when it had none. */
export const spliceDesign = (body: string, block: string): string =>
  BLOCK.test(body) ? body.replace(BLOCK, () => block) : `${body.trimEnd()}\n\n${block}\n`;

const line = (p: PointView) => {
  const head = `### ${p.id}: ${p.question}`;
  const touches = [`Tickets: ${p.tickets.join(', ')}`, `Code: ${p.paths.length ? p.paths.join(', ') : 'none'}`, `Theme: ${p.theme ?? 'none'}`];
  if (p.state === 'open') return [head, ...bullets(touches), '- Undecided'];
  if (p.state === 'refused') return [head, ...bullets(touches), `- Refused: ${p.why}`];
  return [head, ...bullets(touches), `- Decision${p.dismiss ? ' (left as it is)' : ''}: ${p.decision}`, `- Why: ${p.rationale}`, `- Sources: ${(p.sources ?? []).join(', ')}`];
};

/** The standing decisions ticket: every point of the drive, as the record holds it. */
export function decisionsBody(v: DriveView): string {
  return [
    `## Autonomous decisions of ${v.roadmap}`,
    '',
    'Decided by the drive without a person; a decision is final for the drive, and a follow-up ticket overturns one.',
    '',
    ...(v.points.length ? v.points.flatMap((p) => [...line(p), '']) : ['No point has been raised.', '']),
  ].join('\n');
}
