#!/usr/bin/env bash
# Ticket 12 is built, its checker had three fix rounds, and one finding is still open.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../support/lib.sh"
project
built_branch
ticket_12 '[{"id":101,"author_association":"OWNER","body":"CLARIFIED:\nNo questions."},{"id":102,"author_association":"OWNER","body":"FINDINGS:\n- F1 [medium] check greet.sh:2: a name holding a space is split when the script is called unquoted from the Makefile — open\n- F2 [medium] check test.sh:3: the named test asserted nothing — fixed: 3f2a9c1\nRounds: check 3 (F1 F2 -> F2 fixed; F1 -> open; F1 -> open)"}]'
