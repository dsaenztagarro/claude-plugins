# Principles

**Status:** Accepted

When `relay` gains a check, a guard or a refusal, what a change to it has to say, and what its decision records hold.
How a run works is the workflow-runs record.

## Context

`relay` went from nothing to about 7,700 lines of source in ten days, and much of that guards against failures nobody had seen: each change added the refusal it could imagine.
Every such part can fail on its own, and when it does it stops a run that did nothing wrong.
Its decision record grew the same way, restating the code's mechanism until the decisions were hard to find in it.

## Decisions

### A check is built for a failure a run has shown

A check, a guard or a refusal is built for a failure a run's record shows, never for one it might show.
Until then the rule stays in prose, in the brief of the agent it binds or the skill that states it.
It becomes a check when a record shows it broken and nothing that already runs caught it, and the change that adds the check names that run.

A change that fixes a failure where it starts removes the checks that guarded against it.

Two kinds of check are kept though no run has shown their failure: one that guards what leaves the machine and cannot be taken back, such as a push, a merge or a write to a tracker; and one that guards what speaks for a person or steers an unattended run, which nothing later can tell from an agent's own word.
Each is listed below with its reason.

### A change says what it removes

Every change leaves `relay` more robust and its code simpler.
A brittle part is replaced, not worked around: a convention in free text by a type, a special case by one rule where the value is written, a guard in one reader by a rule at the writer, a list of what is refused by a rule derived from what is declared.
A change adds a mechanism beside an old one only with the reason the old one cannot carry it.

### A view is derived where it is used

What a record means is derived each time it is read, and rendered where it is used.
Nothing stores a derived view for a later step to pass on: a stored copy goes stale, then needs a step to refresh it and a rule to hold whoever forgot.

### A decision record states a position

A record says what was decided and why, each rejected option in one line with why it lost, and each fork left open with the condition that reopens it.
It names no file, function, event or command of the plugin's code: a module's header and its tests state the mechanism, and they change with it.
What a person types or a repository declares is named, since it is the plugin's surface.
How a position changed over time is git's to tell.

## Checks kept though no run showed their failure

- **The session's raw push, pull request and merge are refused while a run or a drive is open.** What they would publish or merge no gate proved, and a merge cannot be taken back.
- **A plugin agent never pushes and never merges.** The same reason, with nobody watching the agent.
- **A plugin agent never records a person's word, and never writes a run's record or the gate's results.** An approval or a fact an agent forged would read as the person's or the gate's, and every later step trusts it.
- **A drive builds only from text whose every writer may write on the repositories it touches.** The text steers commands a drive runs unattended with a person's whole environment.

## Checks removed

Each change that removes one adds a line here: the check, why no run needed it, and what reopens it.

- **Vouching for a launch by the script's identity and the arguments the record printed.** It refused honest launches, a checkout's line endings among them, and the launch id alone ties an answer to its run. Reopens when a run's record shows an answer taken from a launch that was not the run's.
- **A Stop hook holding the session's turn while a launch is unread.** Nothing is unread once the record reads the answers whenever it is asked. Reopens when a run's record shows an answer the record never read.
- **A verifier asked about every finding before its fix.** It gave 34 verdicts and refuted none across a sibling pipeline's six recorded runs, at one serial agent per run. Reopens when a run's record shows a fix round spent on a finding the code refutes.

## Rejected

- **A check for every rule a skill states.** The check outlives the failure it was written for, and then fails only the runs that keep the rule.

## References

`.claude/rules/relay.md` states these rules where a session working on `relay` meets them.
