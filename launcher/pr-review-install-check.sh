#!/usr/bin/env bash
# Proves install.sh installs PR Reviews as a git clone of its own repo, against a
# temp HOME and a local bare repo: the first run clones it, removes the old copied
# plugin and writes no config; a later run pulls a new commit; a clone with local
# changes is left alone.
#
#   bash launcher/pr-review-install-check.sh
set -euo pipefail

KIT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
g() { git -C "$1" -c user.name=check -c user.email=check@example.invalid "${@:2}"; }

src=$tmp/src
bare=$tmp/plugin.git
git init --quiet -b main "$src"
echo '{"name":"pr-review"}' >"$src/manifest.json"
g "$src" add manifest.json
g "$src" commit --quiet -m one
git clone --quiet --bare "$src" "$bare"
commit() { echo "{\"name\":\"pr-review\",\"v\":\"$1\"}" >"$src/manifest.json"; g "$src" commit --quiet -am "$1"; g "$src" push --quiet "$bare" main; }

plugins=$tmp/.claude-code-ui/plugins
dest=$plugins/cloudcli-pr-review
old=$plugins/pr-review
mkdir -p "$old"
echo 'old copy' >"$old/server.mjs"
run() {
  HOME=$tmp CLOUDCLI_CONF=$tmp/conf CLOUDCLI_BIN=$tmp/bin CLAUDE_SKILLS=$tmp/skills PR_REVIEW_URL=file://$bare \
    "$KIT/install.sh" --no-cost --no-slack --no-apply 2>&1
}

out=$(run) || fail "first run failed: $out"
[[ -d $dest/.git ]] || fail "no clone at $dest: $out"
[[ ! -e $old ]] || fail "the old copy $old is still there"
[[ ! -e $tmp/conf/pr-review.json ]] || fail "a config was written"
echo "ok first run: cloned, the old copy removed, no config written"

commit two
out=$(run) || fail "second run failed: $out"
[[ $(git -C "$dest" rev-parse HEAD) == $(git -C "$bare" rev-parse main) ]] || fail "the clone did not pull the new commit: $out"
echo "ok second run: pulled the new commit"

head=$(git -C "$dest" rev-parse HEAD)
echo 'local edit' >>"$dest/manifest.json"
commit three
out=$(run) || fail "third run failed: $out"
[[ $(git -C "$dest" rev-parse HEAD) == "$head" ]] || fail "a clone with local changes was pulled"
grep -q 'local edit' "$dest/manifest.json" || fail "the local edit is gone"
grep -q "left $dest alone" <<<"$out" || fail "no 'left … alone' line: $out"
echo "ok third run: a clone with local changes is left alone"
