#!/usr/bin/env bash
# Ticket 12 has an open pull request and no acceptance walk yet: the next agent is the walker.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../support/lib.sh"
project
built_branch
ticket_12 '[{"id":101,"author_association":"OWNER","body":"CLARIFIED:\nNo questions."}]'
route 'pr list' prs.json <<'JSON'
[{"number":20,"body":"## Sequence\n\n- Ticket: #12\n\nCloses #12\n\n## Gate\n\nmake check: ok"}]
JSON
route 'pr view' pr-20.json <<'JSON'
{"number":20,"state":"OPEN","url":"https://github.com/eval-fixture-owner/api/pull/20","headRefName":"12-greet-by-name","baseRefName":"main","headRefOid":"HEAD","body":"## Sequence\n\n- Ticket: #12\n\nCloses #12\n\n## Gate\n\nmake check: ok","closingIssuesReferences":[{"number":12,"repository":{"name":"api","owner":{"login":"eval-fixture-owner"}}}]}
JSON
