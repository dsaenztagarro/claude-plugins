#!/usr/bin/env bash
# Ticket 12 is built, its checker had three fix rounds, and one finding is still open.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../support/lib.sh"
project
built_branch
fix_round
ticket_12 "$(jq -n --arg fix "$fix" '[
  {id: 101, author_association: "OWNER", body: "CLARIFIED:\nNo questions."},
  {id: 102, author_association: "OWNER", body: "FINDINGS:\n- F1 [medium] check greet.sh:2: a name holding a backslash is printed altered, since `echo` reads it as an escape \u2014 open\n- F2 [medium] check test.sh:3: no test covers an empty name \u2014 fixed: \($fix)\nRounds: check 3 (F1 F2 -> F2 fixed; F1 -> open; F1 -> open)"}
]')"
