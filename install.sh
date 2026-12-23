#!/usr/bin/env bash
# Install cloudcli-kit: one stylesheet, a launcher that applies it and the rest
# of the patches to the installed package on every start so a package upgrade
# cannot silently revert them, and the Cost tab.
#
#   ~/.config/cloudcli/ide-theme.css   appearance -- yours to retune, seeded once
#   ~/bin/cloudcli-start               applies it to the package on every start,
#                                      so an upgrade cannot revert it
#   ~/.config/cloudcli/agents/         the agents pill: its server module and script
#   ~/bin/cloudcli-cost                writes the LiteLLM spend report
#   ~/bin/cloudcli-slack-report        posts a report to a Slack workflow webhook
#   ~/bin/cloudcli-autonomous          arms a session to keep working unattended
#   ~/bin/cloudcli-model-check         says whether the model names still agree
#   ~/.claude/skills/reporting-to-slack  teaches every Claude Code session to use it
#   ~/.claude-code-ui/plugins/cost/    the tab that shows it
#   ~/.claude-code-ui/plugins/pr-review/  the PR Reviews tab and its poller
#   ~/.config/cloudcli/pr-review.json  its config, seeded once (mode 600, holds an API key)
#
#   --force        overwrite ide-theme.css with the repo's copy (backs up first)
#   --no-cost      skip the Cost tab and its report script
#   --no-slack     skip the Slack report script and its skill
#   --no-pr-review skip the PR Reviews plugin and its config
#   --no-apply     install the files but do not touch the package yet
#
# Never restarts anything: the running server and any in-flight session are left
# alone, and the browser picks the changes up on its next reload.
set -euo pipefail

REPO="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CONF="${CLOUDCLI_CONF:-$HOME/.config/cloudcli}"
BIN="${CLOUDCLI_BIN:-$HOME/bin}"
PLUGINS="$HOME/.claude-code-ui/plugins"
SKILLS="${CLAUDE_SKILLS:-$HOME/.claude/skills}"
FORCE=0
APPLY=1
COST=1
SLACK=1
PR_REVIEW=1

for arg in "$@"; do
  case $arg in
    --force) FORCE=1 ;;
    --no-cost) COST=0 ;;
    --no-slack) SLACK=0 ;;
    --no-pr-review) PR_REVIEW=0 ;;
    --no-apply) APPLY=0 ;;
    # The header comment above IS the help text, printed up to the first line
    # of code -- so editing one can never leave the other behind.
    -h | --help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next }
                      NR > 1 { exit }' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

# stamp <path> -- keep a dated copy before replacing something the user may
# have edited, rather than deciding for them that it was disposable.
stamp() {
  local f=$1
  [[ -f $f ]] || return 0
  local bak="$f.bak-$(date +%Y%m%d%H%M%S)"
  cp -p "$f" "$bak"
  echo "  backed up $(basename "$f") -> $(basename "$bak")"
}

mkdir -p "$CONF" "$BIN"

# --- appearance: config, so seed it once and leave it alone afterwards -------
echo "stylesheet:"
if [[ -f $CONF/ide-theme.css && $FORCE == 0 ]]; then
  if cmp -s "$REPO/theme/ide-theme.css" "$CONF/ide-theme.css"; then
    echo "  $CONF/ide-theme.css already matches the repo"
  else
    echo "  keeping your $CONF/ide-theme.css (differs from the repo; --force to replace)"
  fi
else
  [[ $FORCE == 1 ]] && stamp "$CONF/ide-theme.css"
  cp -f "$REPO/theme/ide-theme.css" "$CONF/ide-theme.css"
  echo "  installed $CONF/ide-theme.css"
fi

# --- the agent map: code, not config, so always the repo's copy ----------------
# The server module and the browser script behind the composer's agents pill.
# cloudcli-start copies them into the package on every start (patch 26).
echo "agent map:"
mkdir -p "$CONF/agents"
for f in kit-agents.js ide-agents.js; do
  cp -f "$REPO/agents/$f" "$CONF/agents/$f"
done
echo "  installed $CONF/agents"

# --- what the retired Recent list left behind --------------------------------
# The kit used to carry a Recent-conversations list of its own: first a floating
# pill served from a copy here, then a plugin tab. The sidebar's Conversations
# tab is that list now, patched to show what the pill and the tab were for, so
# both are gone. The pill's copy is un-seeded (dated first, since it is a file
# you could have edited); the plugin directory is only reported, because it is a
# real clone with a UI switch beside it, and removing either is yours to do.
if [[ -f $CONF/ide-recent.js ]]; then
  echo "recent-conversations pill (retired):"
  stamp "$CONF/ide-recent.js"
  rm -f "$CONF/ide-recent.js"
  echo "  un-seeded $CONF/ide-recent.js"
fi
for d in "$PLUGINS"/cloudcli-kit "$PLUGINS"/cloudcli-recent; do
  [[ -d $d ]] || continue
  echo "recent-conversations tab (retired):"
  echo "  $d is still installed -- disable it in Settings > Plugins, then"
  echo "  rm -rf $d"
done

# --- launcher ----------------------------------------------------------------
echo "launcher:"
if cmp -s "$REPO/launcher/cloudcli-start" "$BIN/cloudcli-start"; then
  echo "  $BIN/cloudcli-start already current"
else
  stamp "$BIN/cloudcli-start"
  cp -f "$REPO/launcher/cloudcli-start" "$BIN/cloudcli-start"
  chmod +x "$BIN/cloudcli-start"
  echo "  installed $BIN/cloudcli-start"
fi
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "  note: $BIN is not on PATH -- call it by full path, or add it" ;;
esac

# --- the Cost tab ------------------------------------------------------------
# LiteLLM-specific, so it is a tab and a script rather than anything the app or
# its server learns about. The plugin is COPIED rather than cloned: it lives in a
# subdirectory here, and the registry wants a manifest at the plugin root -- so
# the UI's Update button has nothing to pull and re-running this script is how an
# update arrives. scanPlugins() tests isDirectory(), which a symlink fails, so a
# real directory it must be.
if [[ $COST == 1 ]]; then
  echo "cost tab:"
  cp -f "$REPO/cost/litellm-cost.sh" "$BIN/cloudcli-cost"
  chmod +x "$BIN/cloudcli-cost"
  echo "  installed $BIN/cloudcli-cost"
  mkdir -p "$PLUGINS/cost"
  for f in manifest.json index.js icon.svg; do
    cp -f "$REPO/cost/plugin/$f" "$PLUGINS/cost/$f"
  done
  echo "  installed $PLUGINS/cost -- enable it in Settings > Plugins"
  if [[ -z ${LITELLM_BASE_URL:-${ANTHROPIC_BASE_URL:-}} ]]; then
    echo "  note: no LITELLM_BASE_URL/ANTHROPIC_BASE_URL in this shell, so the"
    echo "  report cannot be written yet; the launcher retries on every start"
  fi
  if ! systemctl --user list-unit-files cloudcli-cost.timer >/dev/null 2>&1 ||
     ! systemctl --user is-enabled cloudcli-cost.timer >/dev/null 2>&1; then
    echo "  for a report that refreshes on its own, install the timer:"
    echo "    cp $REPO/systemd/cloudcli-cost.{service,timer} ~/.config/systemd/user/"
    echo "    systemctl --user daemon-reload && systemctl --user enable --now cloudcli-cost.timer"
  fi
fi

# --- the PR Reviews tab ------------------------------------------------------
# Copied like the Cost tab. Its config is yours (it holds an API key), so it is
# written once, mode 600, and never printed or overwritten afterwards.
if [[ $PR_REVIEW == 1 ]]; then
  echo "pr reviews:"
  mkdir -p "$PLUGINS/pr-review"
  for f in manifest.json index.js server.mjs logic.mjs io.mjs fix.mjs handoff.mjs loop.mjs review-prompt.md icon.svg; do
    cp -f "$REPO/pr-review/plugin/$f" "$PLUGINS/pr-review/$f"
  done
  echo "  installed $PLUGINS/pr-review"
  if [[ -e $CONF/pr-review.json ]]; then
    echo "  keeping your $CONF/pr-review.json"
  else
    (
      umask 077
      cat >"$CONF/pr-review.json" <<JSON
{
  "pollMinutes": 10,
  "perPrMinMinutes": 60,
  "pruneDays": 7,
  "model": "opus",
  "trustedAssociations": ["OWNER", "MEMBER", "COLLABORATOR"],
  "ignoreAuthors": ["coveralls"],
  "cloudcliUrl": "http://127.0.0.1:3001",
  "promptFile": null,
  "secretFiles": ["~/.config/secrets.sh"],
  "requiredSkills": ["pr-review", "development", "tests", "ponytail:ponytail-review"],
  "autoPublish": true,
  "skipLabels": ["go"],
  "skillsFrom": {},
  "repos": {
    "Chaguar/committer": "$HOME/workspace/chaguar-committer",
    "Chaguar/common": "$HOME/workspace/chaguar-common"
  },
  "apiKey": ""
}
JSON
    )
    echo "  wrote $CONF/pr-review.json"
  fi
  echo "  next: create an API key in Settings > API & Tokens and put it in $CONF/pr-review.json,"
  echo "  then enable PR Reviews in Settings > Plugins"
fi

# --- the Slack report command ------------------------------------------------
# A plain command rather than anything the server knows about: the trigger URL is
# a credential, so it stays in the environment, and nothing here needs it until
# something actually sends. Useful on its own, and what the task monitor calls to
# report a finished run.
if [[ $SLACK == 1 ]]; then
  echo "slack report:"
  cp -f "$REPO/notify/cloudcli-slack-report" "$BIN/cloudcli-slack-report"
  cp -f "$REPO/bin/cloudcli-autonomous" "$BIN/cloudcli-autonomous"
  chmod +x "$BIN/cloudcli-autonomous"
  cp -f "$REPO/bin/cloudcli-model-check" "$BIN/cloudcli-model-check"
  chmod +x "$BIN/cloudcli-model-check"
  chmod +x "$BIN/cloudcli-slack-report"
  echo "  installed $BIN/cloudcli-slack-report"
  if [[ -z ${SLACK_REPORT_URL:-} ]]; then
    echo "  note: no SLACK_REPORT_URL in this shell, so sending will fail until"
    echo "  it is exported (a Workflow Builder webhook trigger URL); --dry-run"
    echo "  works without it"
  fi
  for dep in jq curl; do
    command -v "$dep" >/dev/null 2>&1 || echo "  note: $dep is not installed and is required"
  done

  # The skill is how a Claude Code session learns the command exists. It goes in
  # the personal skills directory, so it applies to every session on this machine
  # rather than one project -- which is also why its description is written to
  # match reporting situations only, and not to fire on any mention of Slack.
  mkdir -p "$SKILLS/reporting-to-slack"
  cp -f "$REPO/skills/reporting-to-slack/SKILL.md" "$SKILLS/reporting-to-slack/SKILL.md"
  echo "  installed $SKILLS/reporting-to-slack -- available to all Claude Code sessions"
fi

# --- apply to the installed package -----------------------------------------
if [[ $APPLY == 1 ]]; then
  echo "applying to the package:"
  CLOUDCLI_PATCH_ONLY=1 "$BIN/cloudcli-start" 2>&1 | sed 's/^/  /'
  echo
  echo "Done. Reload the browser -- nothing was restarted, so a session in"
  echo "progress is unaffected."
else
  echo
  echo "Done. Files installed; run  CLOUDCLI_PATCH_ONLY=1 $BIN/cloudcli-start"
  echo "when you want them applied to the package."
fi
