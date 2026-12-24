# PR Reviews as a standalone plugin

## Intent

The PR Reviews plugin lives in the kit, under `pr-review/plugin/`, and is written for one
person and one project: its prompts, the text it posts to GitHub and its field names say
"Liran", and the kit's installer seeds its config with the Chaguar repos and Chaguar's skills.
Liran is its only user today, but that may change. The plugin moves to a repository of its
own, written for any user and any repos, configured entirely from its tab, and ready for an
agent to work on. The kit then installs it from that repository.

## Goals

- A public repo, `liran-funaro/cloudcli-pr-review`, MIT, holding the plugin, its checks, its
  docs and its specs.
- Nothing in the code, prompts or posted text names a person or a project. The user is whoever
  `gh` is logged in as.
- A newcomer sets it up from the tab, with no file to edit.
- Each reviewed repo has its own list of extra repos opened to the review as read-only context.
- The prompt names the skills the user lists for each repo. With none, it reviews on general
  judgment in a built-in format.
- Agent ready: an `AGENTS.md` and project skills, so an agent can change the plugin safely
  without this conversation.
- The kit installs it with a git clone, and updates it with a pull.

## Non-goals

- Carrying the kit's git history over. The new repo starts fresh (approach C, below).
- Moving the kit's CloudCLI patches. Patches 28, 29 and 30 stay in the kit.
- A second user on the same machine, or more than one GitHub account.
- An org-wide context entry (`owner/*`). Each context entry names one repo.

## Anti-goals

- Liran's reviews change. With his config, the review he gets must be the one he gets today:
  the same skills, the same context repos, the same marks and the same loop.
- Marks already posted on GitHub stop being recognised. The plugin finds its own comments by
  their mark, and the old wording must keep matching.
- The API key reaches the tab. The tab may set it but never reads it back.
- The new repo's first commit carries a hostname, a user name, an email, a secret or internal
  names. It is public from the first push.

## Approaches

- **A. A new repo with the plugin's history (`git subtree split`), installed as a git clone.**
  Keeps the history behind the decisions. Not chosen.
- **B. The new repo as a git submodule of the kit, copied by the installer.** Pins a version,
  but every change is a two-step commit, and CloudCLI's Update button cannot work on a copy.
  Not chosen.
- **C. A fresh repo, the files copied in, no history.** Chosen by Liran. The kit's history
  stays where it is, and the specs and the README carry the reasoning.

The kit installs the plugin as a git clone in every case: CloudCLI's own "install from git"
clones into `~/.claude-code-ui/plugins/<name>/` and updates with `git pull --ff-only`, as long
as `manifest.json` sits at the repo root.

## What the plugin needs from the kit

The plugin runs on plain CloudCLI, read-only. Three kit patches add the rest, and the plugin
already detects each one missing and says so in the tab:

- **Patch 28, auto mode in the Agent API.** Needed for trusted authors' PRs, which may build
  and run tests, and for the fixer, which always runs in auto mode. Without it a trusted PR
  waits, and the fix loop cannot start.
- **Patch 29, session archive, move and remove in the Agent API.** Needed to put a merged or
  closed PR away (sessions moved and archived, worktree removed) and to remove it after
  `pruneDays`. The move also needs the kit's `kit-agents.js`. Without it, finished PRs' sessions
  and worktrees stay.
- **Patch 30, a badge on plugin tabs.** The red count on the tab. Without it, only the blue
  dots inside the tab show what needs the user.
- **Patch 31, the sidebar's Reviews tab.** Review sessions get a tab of their own in
  CloudCLI's sidebar. The kit finds them by their folder name, which ends `.pr-review.<N>`.
  That name is a contract with the kit: AGENTS.md says so, and the plugin must not change it.
  Without the patch, review sessions sit in the ordinary session list.

The tab's notes for a missing patch name it and link to the kit's README by URL, in place of
"run the kit's install.sh".

## The new repo

```
cloudcli-pr-review/
  manifest.json  index.js  server.mjs  logic.mjs  io.mjs  fix.mjs  handoff.mjs  loop.mjs
  review-prompt.md  icon.svg  check.mjs
  README.md        the kit README's "PR Reviews" section (lines 902-1318), reworded for any user
  AGENTS.md        for agents (below); CLAUDE.md is the one line `@AGENTS.md`
  LICENSE          MIT
  .claude/skills/  committing, checking (below)
  docs/specs/      the four pr-review specs, this one included
  docs/plans/      the three pr-review plans
```

The runtime files sit at the root, as CloudCLI's clone install requires. CloudCLI's
install-from-git names the folder after the repo (`plugins/cloudcli-pr-review/`), so the kit
clones into that same folder, and either way of installing gives one copy. `manifest.json`'s
`author` names Liran as the author, which is correct; its `description` drops "Overnight" and
says what it does for any user. The plugin's `name` stays `pr-review`, so its enabled state in
CloudCLI, which is keyed by that name, carries over to the new folder. (My call.)

The first commit copies the files from the kit as they are at that point. The generalising
work then lands in the new repo, as ordinary commits. The kit's copy is removed only once the
kit installs from the repo.

## No names

### Who the user is

`gh api user` already gives the login. The name used in prompts and posted text is a setting,
`name`, set in the setup view and in Settings. It defaults to the GitHub profile's `name`
(the login when that is empty), shown pre-filled for the user to change. Liran's config sets
`"name": "Liran"`, so the text posted under his account stays as it is today. (My call: the
profile gives "Liran Funaro", which would change his posted text.)

### Prompts and agent-facing text

`review-prompt.md`, the update and rank prompts in `server.mjs`, the fixer's request in
`fix.mjs`, and pr.md's notes say "the user" or the `{{NAME}}` and `{{ME}}` placeholders, filled
per run. "Liran's own PR" becomes "your user's own PR", and so on.

### Field names

The names an agent writes or reads change to neutral ones:

| today | becomes |
|---|---|
| origins `liran-edited`, `liran-added`, `liran-deleted` (and `liranDeleted`) | `user-edited`, `user-added`, `user-deleted` (`userDeleted`) |
| hand-off `fromLiran` | `fromUser` |

The plugin's own fields on disk change too: `liran` in posted.json, `fromLiran` in loop.json
replies, `lastRunLiranChanges` and the row's `liranChanges`. On load, the plugin reads the old
name when the new one is absent, and writes the new name only. No separate migration step.

A session that was briefed with the old prompt gets the new one on its next run: the prompt
text changes, and the plugin already re-briefs a session when the prompt changes.

### Text posted to GitHub

- The disclosure line becomes "🤖 This review was written by an AI agent (Claude) and posted
  automatically from {name}'s account. Comments marked 🤖 are AI-generated."
- The mark on an edited comment becomes "🤖 AI-generated, edited by {name}".
- The mark's pattern matches "edited by" followed by any name, so marks already posted as
  "edited by Liran" keep matching, and so do marks posted under a name that later changes.

### Comments in code

Comments that say "Liran" say "the user". Docs do the same. The fixtures in `check.mjs` use a
neutral login and name, with one test that posts a mark under one name and recognises it under
another.

## Skills in the prompt

`requiredSkills` becomes per repo, with a default:

```json
"skills": { "default": [], "Chaguar/committer": ["pr-review", "development", "tests", "ponytail:ponytail-review"] }
```

The old top-level `requiredSkills` is read as `skills.default` when `skills` is absent.

The prompt's skills section is built per run from the repo's list. Each listed skill is named,
with the line the prompt has for it today when it is one of the known roles (a skill named
`pr-review` gives the method and comment format, `development` the conventions, `tests` the
test conventions, `ponytail:ponytail-review` the over-engineering pass), and a generic line
otherwise ("invoke it and apply it to this PR"). A listed skill the worktree does not have is
reported in pr.md as today.

With no skills, the prompt says to review on general judgment, and gives the built-in comment
format: what the prompt already requires of every comment (severity, the one-line headline,
the reason and the fix), without a repo convention to cite. The brief's "What I checked"
section then says what was checked and run, without naming skills.

## Context repos

Today every review opens the other repos of the PR's org, read-only. That rule becomes a
setting:

```json
"context": { "Chaguar/committer": ["Chaguar/common", "hyperledger/fabric", "Chaguar/rfcs@main"] }
```

- Keyed by the reviewed repo. The value is a list of `owner/repo`, optionally `@branch`
  (default: the repo's default branch).
- Each entry is refreshed as a shallow copy under the plugin's refs folder, as today, and
  opened to the session as an additional directory, read-only. A copy that fails is left out
  of that run and noted, as today.
- pr.md's note lists each repo with its branch and commit, as today.
- No entry means no context repos. The plugin does not fall back to the org's repos.
- The settings check refuses an entry that is not `owner/repo[@branch]`, and one that names
  the reviewed repo itself.

Liran's config gets entries that reproduce today's behaviour (the other Chaguar repos), and he
adds the rest from Settings.

## Setup from the tab

### First run

With no config file, the tab shows a setup view in place of the list:

- **GitHub:** the `gh` login it found, or how to log in when `gh` is not logged in. Read
  only, from the server.
- **CloudCLI:** the address (default `http://127.0.0.1:3001`) and the API key, with a link to
  Settings > API & Tokens. The key field is write-only: it shows "set" or "not set", and saving
  an empty field keeps the stored key.
- **Repos:** one row per repo to watch: `owner/repo` and the local checkout the worktrees are
  made from. The server checks that the folder is a git checkout whose remote is that repo.
- **Name:** as posted on GitHub, pre-filled from the profile.
- **Save** writes the config, mode 600, with the defaults for everything else, and the tab
  switches to the list. The poller starts on its next tick.

The setup view also lists the kit patches (28 to 31), with what each adds, so a user on plain
CloudCLI knows what they are missing. The plugin knows a patch is there or missing only by
using it, so each shows "checked on first use" until then, and then "present" or "missing":
28 from the first auto-mode run, 29 from the first put-away, 30 once the host has asked for
`/badge`, 31 is shown as information only. Reading CloudCLI's installed files for kit markers
would tie the plugin to the kit's internals, so it does not. (My call.)

### Settings

The existing Settings panel gains what the setup view sets (address, key, name, repos), and,
per repo, its skills and its context repos. It also gains `model`, `pruneDays` and
`secretFiles`, which are file-only today. `promptFile` stays file-only: it replaces the whole
prompt and is for advanced use. Everything else it edits today stays. The same checks apply:
one bad value saves nothing. (My call, to make "configured from the tab" hold.)

The defaults become neutral: `secretFiles`, `skipLabels`, `ignoreAuthors` and the skills
default to empty. Liran's config states his values explicitly (`~/.config/secrets.sh`, `go`,
`coveralls`, his skills), so his behaviour does not change.

### Removing a repo

Removing a repo in Settings freezes its PRs; it never deletes anything (Liran's choice):

- They stay on the list, in a "not watched" section, with no runs, no polls of that repo and
  no badge count. Their sessions, worktrees, records and fix loops are left as they are.
- A fixer's hand-off that arrives for a frozen PR stays in the inbox until the repo is back.
- Adding the repo back picks up where it left off: the next poll treats it as any watched repo.
- `pruneDays` does not apply to a frozen PR, since it has not ended.
- Changing a repo's checkout folder is refused while that repo has worktrees, with a message
  that names them.

### The config file

Still `~/.config/cloudcli/pr-review.json`, mode 600, written atomically. The plugin, not the
installer, creates it. A config with old keys (`requiredSkills`, no `context`) keeps working:
it reads as described above. A config with no `context` gets no context repos, which differs
from today, so Liran's file is given `context` entries as part of the switch-over.

## Agent ready

### AGENTS.md

For an agent changing the plugin, under about 150 lines:

- What the plugin is, the file map (one line per file), and where state lives
  (`~/.local/share/cloudcli-pr-review/`, `~/.config/cloudcli/pr-review.json`,
  `~/.cache/cloudcli-pr-review/`).
- How it runs: the poller in `server.mjs` under CloudCLI's plugin host; reviews and the fixer
  through the Agent API; the tab in `index.js` over the plugin's RPC.
- The rules that keep users safe: never print or send the API key; never write to GitHub from
  a check; never run the server, `--once` or the Agent API against a real user's state; the
  config stays mode 600; the posted marks must keep matching old ones; the plugin's state
  files are read with old field names too.
- How a change is loaded: the user toggles the plugin in Settings > Plugins. Never restart
  CloudCLI for it.
- Which CloudCLI patches it uses and what happens without them.
- Pointers to the specs, the skills and the README.

`CLAUDE.md` is `@AGENTS.md`, so Claude Code and other agents read the same file.

### Skills

- **committing:** the kit's skill, adapted: subject `<area>: <what is true now>` with the
  plugin's areas (`review`, `fix loop`, `tab`, `settings`, `setup`, `context`, `docs`), a prose
  body whose last sentence names the check, DCO sign-off only, no AI attribution, and a privacy
  scan before every push because the repo is public.
- **checking:** how to prove a change: `node check.mjs` (offline; exit 13 means a hang),
  `--dom <jsdom dir>` for the tab (and how to install jsdom 26.1.0 outside the repo),
  `--live` for read-only GitHub calls; write the test first and watch it fail; break the fix on
  purpose with a backup copy and restore it, to show the test catches it; and the list of what
  a check must never do (the rules above).

## The kit after the switch

- `install.sh` clones `https://github.com/liran-funaro/cloudcli-pr-review` into
  `~/.claude-code-ui/plugins/cloudcli-pr-review/`, or runs `git pull --ff-only` there when it
  is already a clone of it. A clone with local changes, or of another remote, is left alone,
  and the installer says so.
- The old copy in `~/.claude-code-ui/plugins/pr-review/` is removed once the clone is in
  place: it is not a git checkout and holds only the plugin's files, never state. A
  `pr-review/` that is a git checkout is left alone, and the installer says so. Two folders
  with the same manifest name would make CloudCLI skip one.
- It no longer writes the config. `--no-pr-review` still skips the plugin.
- `pr-review/` is removed from the kit. The README's "PR Reviews" section becomes a short one:
  what the plugin is, its repo, and which kit patches it uses. The checks table points to the
  plugin's repo. The four specs and three plans are removed from the kit's `docs/` once they
  are in the new repo; the kit's history keeps them.
- The badge patch (30) and its check stay in the kit, unchanged.

## Order of work

1. Create the repo, and copy the files in as they are (after a privacy scan). Liran confirms
   before the repo is created and before each push.
2. In the new repo: names out, then skills per repo, then context repos, then the setup view
   and Settings, then AGENTS.md and the skills. Each with its checks.
3. Liran's config gets `skills` and `context` entries matching today's behaviour (a local
   edit, backed up first and kept mode 600, never printed).
4. The kit switches to cloning the repo, and drops its copy and docs.

## Left to the builder

- The wording of the generic prompt lines and the built-in comment format.
- The setup view's layout, within the tab's existing look.
- How the setup check reads a checkout's remote (`git remote get-url origin`, or any remote).
- Whether the context copies of repos no longer listed are deleted, or left for `pruneDays`.
