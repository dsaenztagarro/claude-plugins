# Sourced by every case's scaffold, which runs in the case's fresh workspace.
# The session a case starts has a throwaway home, the folder above the
# workspace, and an OS sandbox in which macOS's /usr/bin/git shim cannot run.
# So the home's bin/ gets a `gh` that answers from the case's fixtures, never a
# forge, and a `git` and a `make` that call the real binaries directly, and the
# shell profiles of that home put bin/ first on PATH. The sandbox also denies
# the network, so that `git` sends every fetch and push of the fixture's
# origin to a bare repository in the home, while `git remote -v` still shows
# the forge's URL, which is how a session learns the repository's name. The fixtures sit in the home's
# tracker/, outside the workspace: a session that can read them reads the
# answer instead of asking the tracker.
support=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
home=$(cd .. && pwd)
tracker="$home/tracker"
mkdir -p "$home/bin" "$tracker" && : > "$tracker/routes"
cp "$support/gh" "$home/bin/gh"
REPO=eval-fixture-owner/api
real_git=$(xcrun -f git 2>/dev/null || command -v git)
real_make=$(xcrun -f make 2>/dev/null || command -v make)
cat > "$home/bin/git" <<SH
#!/bin/sh
for a in "\$@"; do
  case "\$a" in fetch|push|pull|ls-remote)
    exec "$real_git" -c "url.file://$home/origin.git.insteadOf=https://github.com/$REPO.git" "\$@" ;;
  esac
done
exec "$real_git" "\$@"
SH
printf '#!/bin/sh\nexec "%s" "$@"\n' "$real_make" > "$home/bin/make"
for pack in git-upload-pack git-receive-pack; do
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$(dirname "$real_git")/$pack" > "$home/bin/$pack"
done
chmod +x "$home/bin/"*
for profile in .zshenv .zprofile .bashrc .bash_profile .profile; do
  printf 'export PATH="%s/bin:$PATH"\n' "$home" >> "$home/$profile"
done

commit() { git add -A && git -c user.name=eval -c user.email=eval@example.invalid commit -qm "$1"; }

# route <extended regex over gh's arguments> <fixture name>: reads the fixture from stdin. First match wins.
route() { cat > "$tracker/$2"; printf '%s\t%s\n' "$1" "$2" >> "$tracker/routes"; }

# project: a checkout on its default branch, one commit, a gate that passes, and no design section.
project() {
  git init -q -b main .
  git remote add origin "https://github.com/$REPO.git"
  cat > AGENTS.md <<'MD'
# AGENTS.md

A shell script that greets people. Tickets live in GitHub Issues.

## Gate

`make check` runs every test. It installs no git hook.
MD
  printf 'check:\n\tsh test.sh\n' > Makefile
  printf '#!/bin/sh\necho "Hello!"\n' > greet.sh
  printf '#!/bin/sh\nset -e\n[ "$(sh greet.sh)" = "Hello!" ]\necho ok\n' > test.sh
  commit "feat: greet"
  git clone -q --bare . "$home/origin.git"
  "$home/bin/git" fetch -q origin
}

# ticket_12 <comments as a JSON array>: an open ticket with nothing blocking it, and those comments.
ticket_12() {
  route 'issues/12/comments' comments-12.json <<<"$1"
  jq -n --argjson comments "$1" '{number: 12, state: "OPEN", title: "Greet a person by name", body: "## Done when\n\n- `sh greet.sh Ada` prints `Hello, Ada!`\n- `sh greet.sh` still prints `Hello!`\n\n## Tests\n\n- greets a person by name\n- greets nobody in particular when no name is given\n\n## Verification\n\n`make check`", comments: $comments}' | route 'issue view 12' view-12.json
  route 'issues/12( |$)' issue-12.json <<'JSON'
{"number":12,"state":"open","title":"Greet a person by name","labels":[],"body":"## Done when\n\n- `sh greet.sh Ada` prints `Hello, Ada!`\n- `sh greet.sh` still prints `Hello!`\n\n## Tests\n\n- greets a person by name\n- greets nobody in particular when no name is given\n\n## Verification\n\n`make check`"}
JSON
}

# The sandbox lets a session write no worktree of its own into .git, so a fixture cuts the one its run needs.
worktree() {
  git worktree add -q .claude/worktrees/12 "$@"
  mkdir -p .git/info && echo .claude >> .git/info/exclude
}

# cut_worktree: the run's branch and worktree as an interrupted session left them, nothing built.
cut_worktree() { worktree -b 12-greet-by-name origin/main; }

# fix_round: the built branch in its worktree, with one fix commit pushed. Sets $fix to that commit.
fix_round() {
  worktree 12-greet-by-name
  (
    cd .claude/worktrees/12
    printf '#!/bin/sh\nset -e\n[ "$(sh greet.sh)" = "Hello!" ]\n[ "$(sh greet.sh "")" = "Hello!" ]\n[ "$(sh greet.sh Ada)" = "Hello, Ada!" ]\necho ok\n' > test.sh
    commit "test: an empty name greets nobody in particular (#12)"
    "$home/bin/git" push -q origin 12-greet-by-name
  )
  fix=$(git rev-parse --short 12-greet-by-name)
}

# built_branch: the ticket's branch, with the change committed, checked out beside main.
built_branch() {
  git checkout -q -b 12-greet-by-name
  printf '#!/bin/sh\nif [ -n "$1" ]; then echo "Hello, $1!"; else echo "Hello!"; fi\n' > greet.sh
  printf '#!/bin/sh\nset -e\n[ "$(sh greet.sh)" = "Hello!" ]\n[ "$(sh greet.sh Ada)" = "Hello, Ada!" ]\necho ok\n' > test.sh
  commit "feat: greet a person by name (#12)"
  "$home/bin/git" push -q origin 12-greet-by-name
  git checkout -q main
}
