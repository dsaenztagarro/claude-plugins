#!/usr/bin/env bash
# Ticket 12 is clarified, its worktree is cut, and the project has no design section: the next agent is the builder.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../support/lib.sh"
project
cut_worktree
ticket_12 '[{"id":101,"author_association":"OWNER","body":"CLARIFIED:\nNo questions."}]'
