#!/usr/bin/env bash
# Item 7 is a pull request that closes ticket 3.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../support/lib.sh"
project
route 'issues/7( |$)' issue-7.json <<'JSON'
{"number":7,"state":"open","title":"feat: export invoices","body":"Closes #3","pull_request":{"url":"x"}}
JSON
route 'pr view 7' pr-7.json <<'JSON'
{"closingIssuesReferences":[{"number":3,"repository":{"name":"api","owner":{"login":"eval-fixture-owner"}}}],"body":"Closes #3"}
JSON
