#!/usr/bin/env bash
# Merge a newer upstream commit into LineCamp. Read docs/operations/05_upstream-sync.md first.
#
#   scripts/upstream-sync/sync.sh COMMIT             start the merge, then stop for the clashes
#   scripts/upstream-sync/sync.sh --renamed COMMIT   only print the id of COMMIT with LineCamp's names
#
# Runs before dependencies exist, so it needs only git, bash and python3.
set -euo pipefail
# `sort` and `comm` must agree on the order, whatever language the machine uses.
export LC_ALL=C

here=$(cd "$(dirname "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
cd "$repo"
work=${LINECAMP_SYNC_DIR:-$(dirname "$repo")/.linecamp-upstream-sync}
mkdir -p "$work"

# The renamed copy of an upstream commit: upstream's files with LineCamp's names and without the
# paths in left-out.txt. The same commit and the same rules always give the same id.
renamed() {
  local commit rules ref dir tree count
  commit=$(git rev-parse --verify "$1^{commit}")
  rules=$(cat "$here/rename.py" "$here/left-out.txt" | git hash-object --stdin | cut -c1-12)
  ref=refs/upstream-sync/$commit-$rules
  if git rev-parse -q --verify "$ref^{commit}" >/dev/null; then
    git rev-parse "$ref"
    return
  fi
  dir=$work/tree-$commit
  [ ! -e "$dir" ] || git worktree remove --force "$dir"
  git worktree add -q --detach "$dir" "$commit" >&2
  (
    cd "$dir"
    count=$(git ls-files | wc -l)
    python3 -I "$here/rename.py" . --report >"$work/names-$commit.txt"
    python3 -I "$here/rename.py" . --apply >&2
    git add -A -f . >/dev/null
    if [ "$(git ls-files | wc -l)" -ne "$count" ]; then
      echo "The rename lost or merged files in $commit. Look for PATH CLASH in $work/names-$commit.txt." >&2
      exit 1
    fi
    sed -e '/^[[:space:]]*#/d' -e '/^[[:space:]]*$/d' -e 's/^!/:(exclude)/' "$here/left-out.txt" >"$work/left-out.pathspec"
    git rm -rq --cached --ignore-unmatch --pathspec-from-file="$work/left-out.pathspec"
    tree=$(git write-tree)
    GIT_AUTHOR_NAME=upstream-sync GIT_AUTHOR_EMAIL=upstream-sync@localhost GIT_AUTHOR_DATE="2000-01-01T00:00:00Z" \
      GIT_COMMITTER_NAME=upstream-sync GIT_COMMITTER_EMAIL=upstream-sync@localhost GIT_COMMITTER_DATE="2000-01-01T00:00:00Z" \
      git commit-tree "$tree" -m "Upstream $commit with LineCamp's names" >"$work/id-$commit"
  )
  git update-ref "$ref" "$(cat "$work/id-$commit")"
  git worktree remove --force "$dir"
  cat "$work/id-$commit"
}

if [ "${1:-}" = "--renamed" ]; then
  renamed "${2:?which commit?}"
  exit
fi

target=$(git rev-parse --verify "${1:?Usage: sync.sh UPSTREAM_COMMIT}^{commit}")
if [ -n "$(git status --porcelain)" ]; then
  echo "Commit or stash your changes first." >&2
  exit 1
fi
base=$(git merge-base HEAD "$target")
if [ "$base" = "$target" ]; then
  echo "LineCamp already has $target."
  exit
fi
echo "Old upstream: $base"
echo "New upstream: $target ($(git rev-list --count "$base..$target") commits)"

old=$(renamed "$base")
new=$(renamed "$target")
ours=$(git rev-parse HEAD)

# What to read before trusting the merge.
report=$work/report-$(git rev-parse --short "$target")
mkdir -p "$report"
# Without the counts, which change with every commit: only a name that is new should show.
grep -E "^(PATH CLASH|CLASH|ODD)" "$work/names-$base.txt" | sed -E 's/ \{.*//' | sort -u >"$report/.names-old" || true
grep -E "^(PATH CLASH|CLASH|ODD)" "$work/names-$target.txt" | sed -E 's/ \{.*//' | sort -u >"$report/.names-new" || true
comm -13 "$report/.names-old" "$report/.names-new" >"$report/new-name-clashes.txt"
git diff --no-renames --diff-filter=A --name-only "$old" "$new" >"$report/added-files.txt"
git diff --no-renames --diff-filter=D --name-only "$old" "$ours" >"$report/.deleted"
git diff --no-renames --diff-filter=M --name-only "$old" "$new" | sort >"$report/.changed"
sort "$report/.deleted" | comm -12 - "$report/.changed" >"$report/deleted-here-changed-upstream.txt"
git diff -U0 --no-renames "$old" "$new" | grep "^+" | grep -v "^+++" |
  grep -oE "(https?|wss?)://[A-Za-z0-9._~%-]+(:[0-9]+)?[^\"'\`<>) ]*" | sort -u >"$report/.urls-new" || true
git grep -hoE "(https?|wss?)://[A-Za-z0-9._~%-]+(:[0-9]+)?[^\"'\`<>) ]*" "$old" | sort -u >"$report/.urls-old" || true
comm -23 "$report/.urls-new" "$report/.urls-old" >"$report/new-addresses.txt"
# LineCamp is source available, so upstream's own "open source" wording must not come along.
git diff -U0 --no-renames "$old" "$new" -- . ':!.repos' ':!*/translations/*.json' ':!pnpm-lock.yaml' |
  grep -iE "^(\+\+\+ |\+.*open[ -]?source)" | grep -iE -B1 "^\+[^+].*open[ -]?source" | grep -v "^--$" >"$report/says-open-source.txt" || true

export "GITHEAD_$ours=LineCamp" "GITHEAD_$new=upstream"
set +e
git -c merge.renameLimit=100000 -c merge.conflictStyle=zdiff3 merge-recursive "$old" -- "$ours" "$new" >"$report/merge.log" 2>&1
status=$?
set -e
if [ "$status" -gt 1 ]; then
  cat "$report/merge.log" >&2
  exit "$status"
fi
git rev-parse "$target" >"$(git rev-parse --git-path MERGE_HEAD)"
printf "Bring in upstream changes up to %s\n" "$(git rev-parse --short=10 "$target")" >"$(git rev-parse --git-path MERGE_MSG)"

# The lockfile is rebuilt by `pnpm install`, so start from upstream's.
if git ls-files -u -- pnpm-lock.yaml | grep -q .; then
  git checkout --theirs -- pnpm-lock.yaml
  git add pnpm-lock.yaml
fi

# Translation files clash on almost every sync and are settled one string at a time.
python3 -I "$here/merge-translations.py"

echo
echo "Merged into the working tree. Files that clash: $(git diff --name-only --diff-filter=U | wc -l | tr -d ' ')"
echo "Reports in $report:"
echo "  merge.log                            what git said about each clash"
echo "  new-name-clashes.txt                 $(wc -l <"$report/new-name-clashes.txt" | tr -d ' ') new places where the rename may have guessed wrong"
echo "  added-files.txt                      $(wc -l <"$report/added-files.txt" | tr -d ' ') files new from upstream: anything LineCamp should leave out?"
echo "  deleted-here-changed-upstream.txt    $(wc -l <"$report/deleted-here-changed-upstream.txt" | tr -d ' ') files LineCamp deleted that upstream changed: add them to left-out.txt"
echo "  new-addresses.txt                    $(wc -l <"$report/new-addresses.txt" | tr -d ' ') web addresses new in upstream's code: does anything phone home?"
echo "  says-open-source.txt                 $(grep -cE "^\+[^+]" "$report/says-open-source.txt" || true) new lines that say \"open source\": none may describe LineCamp"
echo "Next: follow docs/operations/05_upstream-sync.md from \"After the merge\"."
