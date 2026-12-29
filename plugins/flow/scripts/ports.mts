// The two ports item.mts resolves through; it calls nothing else that knows a
// provider. A Tracker holds tickets, a Forge holds code and pull requests:
// GitHub is both, and Jira is a tracker whose pull requests live on a forge.
// Another provider joins as another adapter, and item.mts does not change.

/** A ticket as a tracker holds it. On a forge's own tracker a pull request is one too. */
export interface Ticket { kind: 'issue' | 'pr'; state: 'open' | 'closed'; body: string }

/** An epic's child as `children` lists it. */
export interface Child { id: string; title: string; body: string; state: 'open' | 'closed'; labels: string[] }

/** A ticket that blocks another, as `blockedBy` lists it. */
export interface Blocker { id: string; title: string; state: 'open' | 'closed' }

/** Who wrote or edited a ticket's body: a person, an app or bot, or an actor the tracker cannot name (a deleted user, a missing editor). */
export interface Actor { id: string; kind: 'user' | 'bot' | 'unknown' }

/** A ticket's place on a forge, when its id says it: GitHub's `owner/repo#12`. */
export interface Place { repo: string; number: number }

export interface Tracker {
  /** Its name in messages, and the word an `AGENTS.md` line uses to name one of its projects. */
  name: string;
  /** The lines it adds to the accepted forms. */
  forms: string[];
  /** The ticket id an argument names in this tracker's own forms, or null. A ticket id is the tracker's own text. */
  parse(arg: string): string | null;
  /** The ids a branch name carries. */
  inBranch(branch: string): string[];
  /** Where a ticket sits on a forge, when its id says it; null for a tracker without repositories. */
  place(id: string): Place | null;
  /** The project a ticket belongs to, for a tracker whose tickets name no repository; null otherwise. */
  project(id: string): string | null;
  lookup(id: string): Promise<Ticket | null>;
  /** An epic's children in the tracker's order, each with its title, description, state and labels; a ticket has none. */
  children(id: string): Promise<Child[]>;
  /** The tickets that block this one, each id in the tracker's full form. */
  blockedBy(id: string): Promise<Blocker[]>;
  /** Who wrote the ticket's body: its author first, then each editor of the body over its whole edit history, in order. A refused read throws with the tracker's reason. */
  actors(id: string): Promise<Actor[]>;
  /** Whether the actor may write on every repository given (GitHub: `admin` or `write`), or to the issue (Jira: Edit Issues). An actor the tracker does not know may not. A refused read throws with the tracker's reason. */
  mayWrite(id: string, actor: string, repos: string[]): Promise<boolean>;
}

export interface Forge {
  name: string;
  /** The `owner/repo` an origin URL points at on this forge, or null. */
  repoOf(origin: string): string | null;
  /** The ticket ids a pull request closes or carries, of any tracker. */
  closes(pr: Place): Promise<string[]>;
  /** The pull requests in `repo` that close or carry the ticket, never one that only mentions it. */
  pullRequests(ticket: string, repo: string, state: 'open' | 'merged'): Promise<number[]>;
}
