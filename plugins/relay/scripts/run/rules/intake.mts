// Whose text a drive may build from. A ticket's body steers the designer that writes and approves its live commands,
// so a drive designs and builds only a ticket whose author, and every editor of its body over the whole edit
// history, may write: `admin` or `write` on the repository its issue lives in and every repository it lists (Jira:
// Edit Issues on the issue).
// The same holds for its epic's body, and an epic that fails refuses each of its tickets. A writer that cannot be
// judged (a bot or app, a deleted user, a missing editor) fails it. Comments are never part of the facts.
// The tracker reads the facts; this module is the only one that decides.
import { repositories } from '../../resolver.mts';

/** A body's writer, with what the tracker said of their access: `mayWrite` is meaningful for a user alone. */
export interface Writer { id: string; kind: 'user' | 'bot' | 'unknown'; mayWrite: boolean }

export interface Body { id: string; writers: Writer[] }

/** Why a body may not be built from, or null. */
export function bodyRefusal(body: Body): string | null {
  if (!body.writers.length) return `${body.id} names nobody who wrote it, so no writer's access can be judged`;
  for (const w of body.writers) {
    if (w.kind === 'unknown') return `${body.id} was written or edited by an actor nobody can judge (a deleted user, a missing editor or an account the tracker does not name)`;
    if (w.kind === 'bot') return `${body.id} was written or edited by ${w.id}, an app or bot, and only a user with write access may`;
    if (!w.mayWrite) return `${body.id} was written or edited by ${w.id}, who has no write access`;
  }
  return null;
}

/** Why a ticket may not be designed or built, or null: its epic's body first, then its own. */
export function intakeRefusal(ticket: Body, epic: Body | null): string | null {
  const above = epic ? bodyRefusal(epic) : null;
  return above ? `its epic: ${above}` : bodyRefusal(ticket);
}

/** The repositories a body's writers are judged on: the one its issue lives in, then every one its section lists. */
export function judgedRepos(home: string | null, body: string): string[] {
  return [...new Set([...(home ? [home] : []), ...repositories(home, body)])];
}
