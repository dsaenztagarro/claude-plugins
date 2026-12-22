---
paths:
  - "plugins/relay/**"
---

# Changing relay

Every change leaves `relay` more robust and its code simpler.
A brittle part — a convention in free text, a special case, a guard in one reader, a list of what is refused — is replaced by a type, one rule where the value is written, or a rule derived from what is already declared.

A check, a guard or a refusal is added only for a failure a run's record shows and nothing that already runs caught: the change names that run, and a rule no run has shown broken stays in prose.
The exceptions guard what leaves the machine and cannot be taken back, or what speaks for a person or steers an unattended run, and the principles record lists each.
A change that fixes a failure where it starts removes the checks that guarded against it.

A view derived from a record is rendered where it is used, never stored for a later step to pass on.

A change says what it removes, and adds a mechanism beside an old one only with the reason the old one cannot carry it.
Its pull request states the source lines it removed and added.

A decision record states the position and names no file, function, event or command of the plugin's code.

The reasoning is in `docs/adr/principles.md`.
