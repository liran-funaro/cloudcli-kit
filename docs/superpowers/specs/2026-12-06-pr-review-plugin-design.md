# PR Review plugin — design

2026-12-06. Status: draft for Liran's approval.

## Why

Liran reviews other people's PRs on `Chaguar/committer` and `Chaguar/common`.
Today he asks an agent for a review and waits for it. He wants the waiting to
happen overnight: when he wakes up, every PR someone else opened or changed
already has a draft review waiting for him on GitHub, which he edits and submits
himself. The session that wrote it is an ordinary auto-mode session in its own
worktree. It has already run the tests and benchmarks it needed, and he can
keep working in it.

## Goals

- Watch a configured list of github.com repos. To start with, that's
  `Chaguar/committer` and `Chaguar/common`.
- A new open PR written by someone other than Liran starts a **new CloudCLI
  session, in auto mode, in a new worktree `<clone>.pr-review.<N>`**, that
  reviews it. The review may build the PR and run its tests and benchmarks.
- A later change to that PR (a new head commit, or a new comment or review by
  someone other than Liran) **resumes the same session**, which reviews the
  change.
- **Liran can keep working in that session** after the plugin starts it. The
  plugin's later runs resume the same session alongside his turns.
- The review is written as a **pending GitHub review** under Liran's account,
  and published when the run ends as a `COMMENT` review, with every AI-written
  message marked as from a bot (see Publishing). A read-only run is held for
  Liran's **Publish**.
- On an update, the agent **reads the existing pending draft, including
  Liran's edits, and merges it with its new findings** into one draft. It may
  amend his comments, and **every change to one of his comments is logged** in
  a file he can read.
- **Rate limit: at most one agent run per PR per hour.** Changes that arrive
  during that hour are batched into the next run.
- A CloudCLI tab shows every watched PR, its status, and links to the session,
  the PR, and the log of changes to his comments.
- **One-time import** of what exists today: the PRs that are open when a repo
  is first watched pick up Liran's existing pending drafts and his existing
  sessions.

## Non-goals

- Approving or requesting changes. A publish is always a `COMMENT` review.
- Pushing, publishing comments, labelling, or any GitHub write other than the
  pending review.
- Running code from PRs by authors outside the repo's org or collaborators in
  a plugin-triggered run. Liran may run it himself in the session.
- Reviewing bot PRs.
- Removing worktrees when a PR closes (v1 leaves them; add a cleanup when
  they pile up).
- Notifications (Slack, push). The tab and GitHub are the morning view.
- Inbound webhooks. `dev` listens only on loopback, so the plugin polls.

## Anti-goals: this fails even if it technically works if

- A PR from an outside contributor can get code executed on `dev` during a
  plugin-triggered run. The same goes for any PR that ships its own Claude
  settings or hooks.
- The agent submits, pushes, or leaks secrets into a review.
- Liran's edits to a pending draft are lost, or changed without a record.
- A failure leaves a pending draft half-rewritten with no way back.
- A burst of pushes triggers a burst of agent runs.
- A stuck run blocks the queue all night with no sign of it in the tab.
- The sessions are sealed bot sessions he can't work in.

## Constraints (verified in CloudCLI 1.37.11 and by the builder check)

- **Plugin backends.** A plugin whose `manifest.json` names a `server` entry
  gets that entry spawned with `node` at CloudCLI startup if it is enabled
  (`startEnabledPluginServers`). It must print `{"ready":true,"port":N}` within
  10 s. It runs without the tab being open. It is **not** restarted if it
  crashes, only on the next CloudCLI start. Its env is stripped to
  `PATH`, `HOME`, `NODE_ENV`, `PLUGIN_NAME`: there's no secret and no
  `SSH_AUTH_SOCK`. The tab reaches it through `/api/plugins/<name>/rpc/*`.
- **GitHub access.** `gh` is logged in to github.com as `liran-funaro` with the
  `repo` scope, and reads its token from `~/.config/gh`. The plugin uses
  `gh api` (REST and GraphQL) for every GitHub call. It fetches PR heads over
  HTTPS (`https://github.com/<owner>/<repo>`, with `gh auth git-credential` as
  the credential helper) rather than through the clone's SSH remotes.
- **Agent API** (`POST /api/agent` on `127.0.0.1:3001`, `x-api-key` header, with
  a key created in CloudCLI Settings):
  - `projectPath` must exist, and the run's `cwd` is `projectPath`.
  - **Resuming a session requires `projectPath` to be that session's own
    project.** The route throws otherwise.
  - With no `sessionId` it creates a session. With a `sessionId` it resumes
    that session: 409 if it is mid-run, for example while Liran is chatting
    in it; 404 if it is unknown.
  - With `stream:false` it returns
    `{success, sessionId, messages:[assistant text events], tokens}` when the
    run ends.
  - Runs load the project settings (`.claude/settings.json`,
    `.claude/settings.local.json`, hooks, `CLAUDE.md`) **from `cwd`**, plus
    Liran's user settings, plugins and MCP servers.
  - **`auto` is not an allowed mode yet.** `AGENT_PERMISSION_MODES.claude` is
    `['bypassPermissions','default','acceptEdits','plan']`. The SDK
    (0.3.332) supports `auto`, and the runtime passes an explicitly requested
    mode straight to the SDK. Liran's user settings already carry an
    `autoMode` environment.
  - In `default` mode, a tool approval nobody answers is denied after 55 s.
    `AskUserQuestion` and `ExitPlanMode` wait forever. In `auto` mode the
    classifier answers them itself.
  - **No abort.** Dropping the HTTP request does not stop the run, and the API
    key gives no way to abort. Only the session's tab can stop it.
- **Pending reviews.** GitHub allows one pending review per user per PR. The
  GraphQL API can create a pending review (`addPullRequestReview` with no
  `event`), and add, edit or delete its comments in place:
  `addPullRequestReviewThread`, `updatePullRequestReviewComment` and
  `deletePullRequestReviewComment`. It can also add a pending **reply** to an
  existing thread (`addPullRequestReviewThreadReply` with
  `pullRequestReviewId`). The REST replies endpoint publishes immediately, so
  the plugin never uses it.
- **The body of a pending review can't be relied on.** `updatePullRequestReview`
  refuses to set the body of a pending review whose body is empty ("Could not
  edit a review with a missing body"), and a body set through the API isn't
  shown in the "Finish your review" box and is erased on submit (GitHub
  community discussions #188646, #213043, #213044). So the plugin never writes
  the review body (Liran's call, option B): the agent's summaries stay in the
  plugin's record, and the tab offers the PR summary for Liran to paste when he
  submits.
- **A review thread can be on a whole file.** `AddPullRequestReviewThreadInput`
  has `subjectType` (`PullRequestReviewThreadSubjectType`: `LINE` or `FILE`),
  and `line` is "required for line-level threads". A `FILE` comment reads back
  with `line`, `originalLine` and `startLine` null and `subjectType: FILE`; its
  thread says `subjectType: FILE`, `line: 1` and `diffSide: RIGHT` (checked by
  introspection and on public repos' file-level threads).
- **Who writes the PRs.** Each PR's `author_association` says who wrote it.
  Today 17 open PRs are by `MEMBER`s and 2 by `FIRST_TIME_CONTRIBUTOR`s.
- **Existing sessions.** CloudCLI's database at `~/.cloudcli/auth.db`
  (`sessions` table, read-only) has Liran's PR sessions, named like
  "PR 933 audit" or "PR 270 audit". Their projects are under
  `~/workspace/chaguar-committer*` and `chaguar-common*`, either the main
  clone or a worktree.
- **Noise.** `coveralls` (a User-type account, not a Bot) comments on every
  push to `Chaguar/committer`.

## Approaches considered

- **A. A CloudCLI plugin with a backend (chosen).** A poller inside CloudCLI's
  own plugin process, plus a status tab. It follows the kit's `cost` plugin
  shape, and `install.sh` installs it. Liran picked it because it gives one
  place in the morning to see what was reviewed, what is waiting for its
  hourly slot, and what failed.
- **B. A standalone script under a systemd timer**, like `~/pr-watch/poll.sh`.
  It's less code, and the sessions would still show in CloudCLI. Not chosen:
  there's no view of pending or failed runs.
- **C. GitHub Actions calling `/api/agent`.** Ruled out: `dev` is
  loopback-only, and the repos belong to the Chaguar org.

Within A, the draft is **edited in place through GraphQL** rather than deleted
and recreated through REST (my call). Delete-and-recreate can't hold pending
replies to existing threads, which a re-review needs. It also opens a window in
which the draft exists only in a local backup.

## Design

### Pieces

1. **A launcher patch** in `launcher/cloudcli-start` that adds `auto` to
   `AGENT_PERMISSION_MODES.claude` in the installed
   `dist-server/server/modules/agent/agent.routes.js`. It uses the launcher's
   existing patch conventions: anchored, reports when its anchor doesn't
   resolve, and lands on restart. Hold any upstream PR for it per the
   one-upstream-PR-at-a-time rule.
2. **The plugin** in `pr-review/plugin/` in this repo: `manifest.json`,
   `index.js` (the tab), `server.mjs` (the backend), `icon.svg`,
   `review-prompt.md` (the default prompt), and a self-check script.
   `install.sh` copies it to `~/.claude-code-ui/plugins/pr-review/` the same way
   it copies `cost`, with a `--no-pr-review` flag.

### Config

`~/.config/cloudcli/pr-review.json` (mode 600). It is read on every poll, so
edits apply without a restart:

```json
{
  "repos": {
    "Chaguar/committer": "~/workspace/chaguar-committer",
    "Chaguar/common": "~/workspace/chaguar-common"
  },
  "apiKey": "<CloudCLI API key>",
  "cloudcliUrl": "http://127.0.0.1:3001",
  "pollMinutes": 10,
  "perPrMinMinutes": 60,
  "model": "opus",
  "trustedAssociations": ["OWNER", "MEMBER", "COLLABORATOR"],
  "ignoreAuthors": ["coveralls"],
  "promptFile": null,
  "secretFiles": ["~/.config/secrets.sh"],
  "requiredSkills": ["pr-review", "development", "tests", "ponytail:ponytail-review"],
  "autoPublish": true
}
```

Each repo maps to Liran's local clone, which the worktrees are made from.
`promptFile` null means the shipped `review-prompt.md`. `secretFiles` are
shell-style env files whose values join the secret scan (Safety rule 4). `requiredSkills` are the skills a run checks the agent
invoked (step 3); an empty list turns the check off. A repo skill the
worktree lacks is not checked, and `pr.md` tells the agent to skip it and
review against what the repo itself sets out, a design document (an RFC or
a proposal) as one, in the prompt's comment format (Chaguar/rfcs has no
`.claude/` at all). `skipLabels` (default
`["go"]`) are repo labels left out of `labels.md` and the rank turn's list,
and dropped from the agent's pick when the PR is labelled. `autoPublish` false holds
every review for **Publish** (a review of his own PR is always held). `skillsFrom`
(default `{}`) says per repo where the review skills come from: `"base"` (the
default) or an open PR's number; anything else is a config problem. `prepare`
reads that copy (`refs/pr-review/<n>-base`, or `fetchHead` of that PR while it
is open), lists every skill directory that copy has (`io.skillTrees`), and,
after rule 2, `io.overlaySkills` puts each in place of the PR's, in the index
too. It refuses a `.claude` symlink, and a `.claude/skills` symlink the commit
does not track; a tracked one (older branches link it to `.bob/skills`) git
swaps for the directories, and `io.restoreSkills` puts the link back. The entry
keeps `skillsDirs` and the worktree, saved before the overlay starts, and
`skillsTree` (the directories' tree ids);
`putSkillsBack` (`io.restoreSkills`: reset, checkout from HEAD, clean, on
those directories only) runs when the run ends, and before `ensureWorktree`
for a run a crash cut off. Rule 2 ignores the PR's changes inside the
replaced directories, since they never load; a skill only the PR has is not
replaced, so a change to it still holds the PR. A run whose `skillsTree` differs
from the last review's adds the reason `skills`, which asks the agent to
review the whole PR again with them, and keeps a saved answer from being
reused. If the file or the key is missing, the tab says how to fix it and
nothing runs.

The tab's settings panel reads `GET /settings` (`settingsJson`: the file's
path, whether `apiKey` is set, the repos, and the keys in `SETTINGS`
with their defaults, never the key itself) and saves with `POST /settings`
(`saveSettings`): each given key must be in `SETTINGS` and pass its check,
or nothing is written; then the file is written atomically with mode 600,
its other keys as they were, and `deps.config` is replaced at once. While
the panel is open, the tab's refresh neither fetches nor redraws.

### On disk

- **Per PR, a worktree of Liran's clone: `<clone>.pr-review.<N>`**, for example
  `~/workspace/chaguar-committer.pr-review.933`. It is a detached HEAD at the
  PR head, fetched into the clone as `refs/pr-review/<N>`. It is **the
  session's folder** (`projectPath`), so each PR is its own CloudCLI project,
  in line with Liran's existing `chaguar-committer.pr-929` worktrees.
  - Before each run, the plugin moves it to the new head, unless it has
    uncommitted changes to tracked files (from Liran or the agent). In that
    case it is left alone, and the agent is told it is behind and why.
    Untracked build output doesn't count as a change.
  - Inside it, `.pr-review/` holds the per-run `context/` (below).
    The plugin adds `.pr-review/` to the clone's shared `.git/info/exclude`
    once, so it never shows in `git status`.
- **`.pr-review/` in each worktree:** `context/` only: the files the plugin
  writes before each run (below).
- **The plugin's record per PR, outside the worktree:**
  `~/.local/share/cloudcli-pr-review/prs/<owner>__<repo>/<N>/`. The plugin
  owns the bookkeeping of Liran's edits, so it can't sit in the agent's cwd.
  - `posted.json`: the draft exactly as the plugin last left it, with each
    comment's node id and body, `liran: true` on his comments and `edited:
    true` on the agent's that he changed. This is how Liran's edits are told
    apart from the agent's. It is deleted when the review is published: the
    draft is gone from GitHub, and the next run's draft is a new one.
  - `your-comments.log.md`: the log of every change the agent made to one of
    Liran's comments (below). The tab's `/log` reads it from here.
  - `summary.md`: the PR summary from the last run (its `body`, for the
    author; empty when the author needs none), replaced each run, and
    emptied once it is published as the review body.
  - `brief.md`: the brief from the last run (its `brief`, for Liran alone),
    replaced each run. A block without `brief` keeps the previous one.
    `/status` carries both to the tab, as `summary` and `brief`.
  - `backup/`: the live draft as it was just before each write, named by
    timestamp.
- **`.claude/settings.local.json` in each worktree,** written by the plugin
  (and excluded the same way, if the repo doesn't already ignore it). It
  denies access to secret locations and the record dir (Safety rule 4), and
  in `default` mode also every tool that would ask (rule 1). It opens the
  org's other repos as `additionalDirectories` (see below). Its content
  depends on the mode, and it is rewritten when it differs, so a PR whose
  mode changes gets the right file.
- **The org's other repos:** `~/.cache/cloudcli-pr-review/repos/<owner>/<repo>`,
  one shallow copy of each repo of the PR's org that isn't archived (listed
  on every run, so a new one joins), at its default branch's tip. The plugin
  owns them, never Liran's checkouts. Before every run each is fetched and
  checked out by force, then cleaned, so nothing a run changed survives.
  `Edit` and `Write` are denied there in every mode. One that fails to
  refresh is left out of the run; a listing that fails (an owner that is a
  user) leaves them all out.
- **Plugin state:** `~/.local/share/cloudcli-pr-review/state.json`, one entry
  per PR (below). Write it atomically (temp file, then rename).
- **Imported sessions** keep their own folder (see Import). Their `context/`
  lives in a `.pr-review.<N>/` directory in that folder instead, so two PRs
  that shared a folder don't collide. The record dir is the same as above.

The plugin writes to Liran's clones only through `git worktree add`, `git fetch`
into `refs/pr-review/*`, and the one exclude line.

### Safety

The PR's contents are untrusted. Sessions run in the PR's own checkout, so the
PR's files are the session's project files.

1. **Mode by author (Liran's call).**
   - A PR by an author with no commit in the repo (`FIRST_TIME_CONTRIBUTOR`,
     `FIRST_TIMER`, `NONE`), unless that association is trusted, starts no
     agent work until Liran allows the author: no run (the poll leaves it
     `skipped` with `authorBlocked`, and the run checks again before it
     fetches), no rank turn. Holding the review only kept it from being
     published, after the agent's work was spent. **Allow** (`POST /run` on
     such a PR) adds the author to `allowAuthors` in the config and queues
     their PRs that never ran. Their PRs then run as any untrusted one does.
     His own PRs are never blocked.
   - A PR whose `author_association` is in `trustedAssociations` runs in
     **`auto`** mode: it can build, test and benchmark, and the classifier
     blocks risky actions (pushing, submitting, exfiltration).
   - Any other PR runs in **`default`** mode with `unattended:true`. `Read`,
     `Grep` and `Glob` run. The worktree's `.claude/settings.local.json`
     also denies `Bash`, `WebFetch`, `WebSearch`, `Edit`, `Write` and
     `NotebookEdit`, so they fail at once: otherwise each would ask, nobody
     would answer, and the run would hang until the approval timed out.
     Anything else that asks is denied after 55 s. The prompt tells the agent
     it can't run code in this PR, so it doesn't try.
   - Either way, once Liran opens the session and chats, his turns use his
     own mode. In a read-only worktree the deny file still applies to him:
     `Bash` and the rest stay denied there until he edits
     `.claude/settings.local.json`.
2. **A PR that changes Claude's own configuration is not run automatically,
   whoever wrote it.** Before each run, right after the worktree is created
   or moved and **before the plugin writes anything into it**, the plugin
   checks the commit actually checked out there:
   `git diff --name-only <merge-base(base tip, worktree HEAD)> <worktree HEAD>`.
   That is what the session will load, so it is checked rather than GitHub's
   file list: a dirty worktree is left behind the PR head (see On disk), and
   is checked as it is. If any changed path matches `(^|/)\.claude(/|$)` (any
   `.claude` directory, its files, or a `.claude` symlink) or
   `(^|/)\.mcp\.json$`, the PR is marked
   `skipped: PR changes Claude settings` and the tab shows the files.
   Checking before the write matters: the plugin's own
   `.claude/settings.local.json` would overwrite a tracked one, leave the
   worktree dirty, and pin it at that commit.

   Otherwise the session would load the PR author's hooks, which run commands
   in any mode, or their permission rules. A `CLAUDE.md` change is allowed: it
   is text, which is prompt injection that rule 3 contains. Liran can still
   open the worktree and review such a PR by hand, or overrule the rule with
   the row's **Review anyway** (POST `/run` with `allowClaude: true`, after a
   confirmation naming the files). The skip records `claudeHeld`, each
   flagged file's state at the commit checked out (`io.fileStates`: git's
   mode and object id, or `deleted`), and Review anyway copies it into
   `claudeAllowed`. A later run is allowed when the worktree is clean and
   `L.claudeChanged(claudeAllowed, states)` is empty: every Claude file the
   PR touches is as Liran allowed it, whatever commit holds it. A push that
   edits one, or touches a new one, is skipped again, naming only those
   (a dirty worktree names them all). An allowed run adds its states to
   `claudeAllowed`. An OK from before the states were kept is
   `claudeAllowedSha`, a commit (Review anyway records one on a skip with no
   `claudeHeld`): the next run reads the files' states at that commit into
   `claudeAllowed`, and drops it once a run is allowed.
3. **The agent only produces text for the review; the plugin is the only
   writer of the review.** The prompt says never to touch GitHub (no `gh`
   writes, no pushes). Auto mode's classifier backs that up. The plugin
   writes only its own pending review, and submits that review as a
   `COMMENT` (never `APPROVE` or `REQUEST_CHANGES`), with every comment of
   the agent's marked and the body opening with the AI disclosure (see
   Publishing). Its one other write is the PR's labels, on the first
   published review: a priority from four fixed labels (never over one the
   PR has), and labels the repo already has; it never removes one. A hijacked agent can at worst publish bad text, marked as
   AI-generated, in a comment review that approves nothing; a read-only
   PR's review, the one whose author is untrusted, is never published
   without Liran's **Publish**.
4. **Secrets.** The worktree's `.claude/settings.local.json` denies `Read` on
   `~/.ssh/**`, `~/.config/**`, `~/.claude/**`, `~/.claude-code-ui/**` and
   `~/.cloudcli/**`. It also denies `AskUserQuestion` and `ExitPlanMode`, which
   would hang a `default`-mode run, and `Bash(gh:*)`: the repos' own
   `pr-review` skills end by posting a review with `gh`, and the agent gets
   its context from files, so it never needs `gh`. It also denies `Read`,
   `Edit` and `Write` on `~/.local/share/cloudcli-pr-review/**`, the record
   dir, so the agent can't rewrite the plugin's account of what Liran
   changed. Before every write, the plugin scans the review text for these
   values:
   - the configured API key;
   - the `gh` token;
   - the values in the `env` block of `~/.claude/settings.json`;
   - the `KEY=VALUE` / `export KEY=VALUE` values in the files named by the
     config's `secretFiles` (default `["~/.config/secrets.sh"]`).

   The API key and the `gh` token are always scanned. An `env` or
   `secretFiles` value is scanned only when its key name matches
   `/TOKEN|KEY|SECRET|PASS|CRED|AUTH|URL|HOST/i` and the value is at least 8
   characters: plain values (a database type, a locale) appear in ordinary
   code and would fail every review.

   The publish scans again, over the review body (the disclosure, the PR
   summary, and any body Liran started) and every comment as it stands just
   before the submit, since edits Liran made after the run go out too. A
   hit publishes nothing and marks it `publish failed: secret in review
   (value of <KEY>)`.

   Imported sessions run without this deny file, since the plugin doesn't own
   their folder. For them the record dir's protection is partial (only the
   auto-mode classifier stands in the way), and the secret scan is the
   backstop.

   If it finds one, it writes nothing and marks the PR
   `failed: secret in review (value of <KEY>)`, naming the key, never the
   value.
5. **No hung runs.** The plugin keeps the HTTP call open with no timeout, so
   the queue waits for the run and parses its output when it ends. A run past
   60 minutes shows as `slow (1h20m)` in the tab, with the session link, so
   Liran can stop it there. When a stopped run returns, it is recorded as
   `failed: aborted`.

> Builder, before building on these, verify in real runs:
> - With the patch, `/api/agent` accepts `permissionMode:"auto"`, the run
>   really is in auto mode (the classifier approves a `go test`, and blocks a
>   `git push`), and the session afterwards opens in auto mode for Liran.
> - In `default` mode, the settings.local.json denies apply: `Bash` fails at
>   once instead of asking.
> - Imported sessions: whether `Read` of the context files needs an approval.
>   They sit in the session's own folder, so it shouldn't.

### Detecting work (each poll, every `pollMinutes`)

For each repo, list open PRs (`gh api repos/O/R/pulls?state=open`, paginated).
Skip these PRs:
- authored by a Bot-type account;
- authored by anyone in `ignoreAuthors`.

Drafts are included, and so are Liran's own PRs (his login comes from
`gh api user`, cached): their review is for him, so `pr.md` says so, the
run is always held (`held: your own PR, press Publish`), his sessions on
them are never imported, and agent-approved alone does not set `needsYou`
(the row's `mine`): he never approves his own. A remaining PR **needs a
run** if any of these hold:

- It has no state entry yet. When a repo is first watched, this is every
  open PR by someone else: 14 today, all queued (Liran's call).
- Its head SHA differs from `lastReviewedSha`.
- There is an issue comment, review, or review comment newer than
  `lastEventAt` whose author is not Liran, not in `ignoreAuthors`, and not
  a bot (a Bot-type account, or a login ending in `[bot]`).

A PR that needs a run is eligible when `now - lastRunAt >= perPrMinMinutes`
and no run is active for it. Eligible PRs run **one at a time** (a global
queue, oldest change first). That's my call: benchmarks on one machine must
not overlap, and overnight is long enough. Closed or merged PRs drop out of
the list; their state entry is kept but marked `closed`.

When no review is ready to run, the same queue may give one **rank turn**
instead (`pickRank`): an entry that is `reviewed`, has no `needsRun`, isn't
`ended`, has a `sessionId`, has no valid `priority`, `effort` or labels (it
was reviewed before they existed), and has no `rankFailedAt` in the last hour. The
per-PR interval doesn't apply to it, and it doesn't set `lastRunAt`. The
turn (`rankOne`) checks that CloudCLI still has the session, then sends it
one short message through `ask`, in the entry's own mode: the scale, taken
verbatim from `review-prompt.md`, the effort scale likewise, and a request to
end with one `json` block `{"priority", "priorityWhy", "effort", "effortWhy",
"labels"}`, judged from the review it already did and the
PR as it stands. The reply is checked with `priorityErrors`, the same check
a review block's pair gets, and `effortErrors`, with one retry. On success
only the priority, the effort and the labels go on the entry: no prepare, no write, no skill check, nothing
to GitHub. A 409 leaves it for the next poll; any other failure (a missing
session, a 404, a second bad reply) sets `rankFailedAt`. The stored status is
never changed: `/status` shows the entry as `running` with the detail
`ranking` while the turn runs, and `rankSoon` when one will ask. The cost is
one short turn per unranked PR, once; a later review ranks it anyway.

Liran's own comments, submitted reviews and pending draft are passed to the
agent as context, but never trigger a run. Neither do his chats in the
session.

### One-time import (when a repo is first watched)

The plugin records `importedAt` per repo. Import applies only to PRs that were
open at that moment, and only to their first run. PRs opened later always get
a new session in a new worktree, and import never runs again for that repo.

- **Existing pending draft.** On the first run, every comment in it is
  `liran-added` (there is no `posted.json` yet). After that run, `posted.json`
  exists and ordinary origin tagging applies.
- **Existing session.** If there is a session for the PR, the first run
  **continues that session** in its own folder, instead of creating one
  (Liran's call). From then on, it is the PR's session for every later run.
  - Sessions are matched by `custom_name` (`PR #?<N>`) with a project under
    that repo's clone or a worktree of it. The most recently updated match
    wins.
  - The folder isn't the PR checkout, so Safety rule 2 is checked against
    that folder's own `.claude/` and `.mcp.json` instead. If they have hooks,
    or allow rules beyond read tools, the plugin starts a new session in a
    new worktree instead. The tab then links the old session as "Earlier
    session" and says why.
  - The plugin doesn't move that folder's checkout. The agent is told where
    the PR worktree is: the plugin still creates `<clone>.pr-review.<N>` for
    the code, and `context/` points at it.
  - The tab shows which PRs were imported: those whose first run continued
    an existing session or found a draft Liran had started, not every PR
    that was open at first watch.
- **Existing submitted reviews.** These are in `discussion.md`, and they set
  the baseline for `since-last.patch`. The prompt says not to repeat points
  Liran already made, and to focus on what is unresolved or new since then.
  This holds on every run, not only the import.

### A run

1. **Prepare.** Fetch the PR head, then create or update the worktree (see On
   disk). Check Safety rule 2 on the checked-out commit before writing
   anything into the worktree, then write its `.claude/settings.local.json`,
   and choose the mode by rule 1. Write
   `context/`:
   - `pr.md`: title, author and association, base/head, draft or not,
     description, labels, the linked issue numbers mentioned in the body, and
     the mode this run has (so the agent knows whether it may run code), and
     the org's other repos, each with its branch, commit and path.
   - `diff.patch`: the full diff against the merge base.
   - `since-last.patch`: the diff from the baseline SHA to the new head, when
     there is a baseline and it is still reachable. After a force-push, `pr.md`
     says so instead. The baseline is `lastReviewedSha`. If the plugin has
     never reviewed this PR, it is the `commit_id` of Liran's latest
     **submitted** review, if he has one.
   - `discussion.md`: every issue comment, submitted review and review comment
     thread (with its GraphQL thread id), with authors and timestamps. Items
     after `lastEventAt` are marked **new**.
   - `pending-review.json`: the current pending draft, read fresh from GitHub,
     with the review body (Liran's: shown for information, never changed) and
     each comment's id, path, line, side, start line, subject type (`LINE`,
     or `FILE` on a whole file, with no line), body and thread id. Each comment is tagged with its origin by
     comparing against `posted.json`:
     - `agent`: unchanged since the plugin posted it;
     - `liran-edited`: the plugin posted it and he changed the body;
     - `liran-added`: not in `posted.json`.

     The comments in `posted.json` that are missing from the live draft are
     listed as `liran-deleted`.
2. **Call the agent.** `POST /api/agent` with:
   - `projectPath` = the session's folder;
   - `sessionId` = the stored one, or none for a new session;
   - `model`, and `permissionMode` = `"auto"` or `"default"` by rule 1;
   - `unattended:true`, `stream:false`.

   The message:
   - First run in a new session: the review prompt (below), filled with the
     PR number and paths.
   - First run in an imported session: a message that says the plugin now
     maintains this PR's draft, followed by the same review prompt.
   - Later runs: a short update message that names what changed (new commits,
     new comments) and says to merge with `pending-review.json`, that every
     finding is a comment, to include both `brief` and `body` (`""` when it
     would change nothing the author does) and `audit`, to keep the `pr-review` skill's
     format, and to invoke the skills again if they are no longer in context.
     A session briefed with an older prompt (its `promptId` differs) gets the
     whole new prompt instead, which says a point an earlier run put only in
     its summary becomes a comment now. The reasons
     are worked out against what the agent last answered about
     (`answeredSha`, `answeredEventAt`), and include "Liran asked for a fresh
     review" for a "Review now", "the last answer contained a secret (value of
     <KEY>)" after a secret hit, and why a saved answer no longer fits.

   **The agent is asked only when something changed.** A valid, secret-free
   answer is saved in the record dir as `answer.json` (`{block, headSha,
   lastEventAt, seen, at}`: `seen` is each draft comment's body as the agent
   saw it), with `answeredSha` and `answeredEventAt` on the entry. It is
   dropped once any of it lands on GitHub (applied again, its new threads
   would be duplicated), and on a secret hit. A run whose PR head equals
   `answeredSha`, with no non-ignored event newer than `answeredEventAt`,
   applies the saved answer instead of calling the agent: it is re-validated
   against the fresh draft, and every comment it edits or removes must still
   read as in `seen`, so it can't overwrite what Liran wrote since. If that
   fails, the agent is asked, told why. A "Review now" always asks.

   **A restart mid-run.** The plugin's process is killed when it is toggled,
   but the Agent API run goes on inside CloudCLI. Before each call the plugin
   writes `asked.json` (head, events, `seen`, time) to the record dir. On
   start, a `running` entry gets `recoverFrom` (its `runStartedAt`) and is
   queued again (`needsRun` and `manual`, as Review now queues it, so the
   hourly limit doesn't hold it; the tab shows `queued`). Its next run reads the session's transcript (`jsonl_path` in CloudCLI's sessions
   table, read-only; for a first run, whose session id never came back, the
   session created in its folder since it asked): the newest assistant text
   after `asked.json`'s time that holds a review block becomes the saved
   answer, applied as above. With none, the run asks; a session still mid-run
   answers 409, and the PR waits for a later poll.

   Handling the response:
   - Store the returned `sessionId` in state as soon as the response arrives.
   - 409 (session mid-run, e.g. Liran is chatting in it): leave the PR
     needing a run and retry on a later poll, without counting it as a run.
   - 404 (session deleted): start a new session with the first-run prompt,
     and say so in the tab.
3. **Parse.** The agent's last assistant message must end with one fenced
   `json` block describing the **whole desired draft**:
   ```json
   {"priority": "P1", "priorityWhy": "...",
    "effort": "medium", "effortWhy": "...",
    "brief": "...",
    "body": "...",
    "comments": [
      {"id": "<existing comment id>", "body": "...", "reason": "..."},
      {"path": "...", "line": 42, "side": "RIGHT",
       "start_line": 40, "start_side": "RIGHT", "body": "..."},
      {"path": "...", "body": "..."},
      {"replyTo": "<thread id from discussion.md>", "body": "..."}
    ],
    "removed": [{"id": "<one of Liran's comment ids>", "reason": "..."}],
    "audit": [{"id": "<one of Liran's comment ids>", "verdict": "agree", "why": "...", "context": "..."}]}
   ```
   - An entry with an `id` and an unchanged body keeps that comment.
   - An entry with an `id` and a different body edits it. Editing a
     `liran-*` comment requires a `reason`.
   - An entry with a position is a new thread. A range (`start_line`) is
     kept only if `start_line < line` and both lines anchor on the same side
     in the same diff hunk; otherwise the range is dropped and it becomes a
     one-line comment on `line` (not an error).
   - An entry with a `path` and no `line` is a new file-level thread
     (`addPullRequestReviewThread` with `subjectType: FILE` and no line or
     side): where a general point goes, at the top of the most relevant file.
   - The `path` of a new thread must be a file in `diff.patch` (one with a
     hunk); any other is a validation error, so the retry asks the agent to
     move it to the most relevant file in the diff.
   - An entry with `replyTo` is a new pending reply.
   - **An `agent` comment left out of the list is deleted.**
   - **A `liran-*` comment is deleted only if `removed` lists it with a
     reason.** If one is left out without that, it is kept unchanged. That's
     the safe default.
   - **Every finding is a comment**, ponytail-review, development, tests and
     general points included: nothing meaningful lives only in a summary.
   - `audit` judges each `liran-*` comment, which would otherwise be
     published with the review (Liran's draft comments share the one
     pending review): `agree` (right and worth posting) or `doubt` (wrong,
     unclear, unverified, contradicted by the code, or not confirmable;
     `why` required). `context` is allowed on an agree only: short help for
     the author, which `withContext` (logic.mjs) appends as `<his
     text>\n\n<sub>🤖 AI-added context:</sub>\n\n<context>`, an edit
     logged with the reason "AI-added context". It strips any earlier
     context first, so each audit replaces the last; a doubt or an agree
     without context removes it. `validateDesired` checks each id is a
     `liran-*` comment in the draft, ids don't repeat, the verdict is one of
     the two, and no comment is both audited and edited or removed (an edit
     with a reason, as before, takes no entry). A fresh block needs one entry
     for every other `liran-*` comment; a block given earlier may lack
     `audit`, and then none is audited. `tagOrigins` compares, and shows the
     agent, bodies without the context (`ownText`), so a comment with context
     stays `liran-added`; the stale-edits guard covers audited comments, and
     compares posted.json's bodies the same way. `write` keeps the verdicts,
     with path and line, as `e.audit`.
   - `brief` (required) is the summary for Liran alone, in the `pr-review`
     skill's format, as `### What it does` (what and why), `### How it is
     built` (and where to start reading), `### Look closely at` (what to
     check when he reviews it himself) and `### What I checked` (against the
     `development` and `tests` skills, the exact commands and their results,
     or that the run was read-only). It may sum up the findings, but each one
     is also a comment. Saved as `brief.md`.
   - `body` is the PR summary, for the author: the text Liran pastes into
     "Finish your review" when he submits. It is concise, holds only what the
     author can act on (what to change, or a decision to make), with no praise
     padding, no restating the comments and no process notes, and is `""`
     when it would change nothing the author does. Saved as `summary.md`;
     an empty one is stored empty.
   - Neither summary is ever written to GitHub, and each run replaces both.
     A block given earlier (a saved `answer.json`, a recovered one, or one
     Apply from session finds) may lack `brief`, as it may lack the
     priority; then the previous `brief.md` stays, as a block without `body`
     keeps `summary.md`.
   - `priority` (required) is how important the PR is, from its content and
     what depends on it, never from the review's state: `P0` critical (fixes
     a security hole, data loss or an outage, unbreaks `main` or a release,
     unblocks waiting work), `P1` high (a core feature or fix on the critical
     path, or a change much else depends on), `P2` normal (an ordinary
     feature, fix or improvement), `P3` low (docs, tests only, tooling,
     cosmetics, a behaviour-free refactor). `priorityWhy` (required) is one
     short sentence on what the PR does that makes it that important. The
     agent judges both again when the PR's scope changes. The entry keeps
     `priorityScale`, an id of the scale's text; a priority on another scale
     gets a rank turn. A fresh answer without a valid
     pair fails validation, so the one bad-output retry asks again. A block
     given earlier (a saved `answer.json`, or one Apply from session finds)
     may lack both; one it has must be valid. When the write lands, `write`
     puts the pair on the entry; a block without one keeps the entry's last.
   - `effort` is how much focus Liran needs to review the PR himself: `easy`,
     `medium` or `hard` (`EFFORTS`), from how hard the change is to
     understand and verify, not its size alone; `effortWhy` is one short
     sentence on why. Optional in a review block, but one it has must be
     valid (`effortErrors`); `write` puts it on the entry, and an entry
     without a valid `effort` gets a rank turn, which requires it.

   If the block doesn't parse or validate: write nothing, leave the draft as
   it is, and mark `failed: bad output`. Validation means ids must exist in
   the live draft, thread ids in the discussion, positions must anchor on the
   current diff, and every required `reason` must be present. Once per run,
   the plugin may resume the session with "your reply had no valid review
   block; reply with only the block", and then it gives up. A line that
   doesn't anchor, on a file that is in the diff, is not a failure: the
   comment becomes a file-level thread on that file, its body starting
   `(line N)` (`(lines S-N)` for a range, `(old line N)` on the `LEFT` side).
   Nothing is moved into a summary.

   **The skill check.** After a valid block, the plugin reads the session's
   transcript (`jsonl_path`, read-only) for the `requiredSkills` the agent
   invoked: `Skill` tool calls in the main thread since the last
   `compact_boundary`, plus the skills Claude Code carries over that
   compaction in an `invoked_skills` attachment, unless it truncated them
   ("truncated for compaction", for a skill over 20K characters). A repo skill
   is required only where the session's folder has
   `.claude/skills/<name>/SKILL.md`; a plugin skill (`plugin:name`) always is.
   If any is missing, the plugin sends one follow-up in the same session
   ("You did not invoke these skills: X, Y. Invoke them now with the Skill
   tool, apply them to this review, and reply with the revised block.") and
   validates the new block as usual. The follow-up and the bad-output retry
   are each sent at most once per run. Still missing after it, the review is
   accepted and `statusDetail` says `skills not used: X`. With no transcript,
   it says `skill check skipped: no transcript`. A saved answer applied
   without the agent is not checked.
4. **Write the draft (GraphQL, in place).**
   1. Re-read the live draft. If its comments changed since step 1 (Liran
      edited them during the run; the review body is his and doesn't
      count), go back to step 1 for this PR once. That pass applies the same
      answer to his new draft when it still fits (re-validating against it
      is the merge), and resumes the session otherwise. If it changes again,
      mark `failed: draft changed during run`.
   2. The secret scan (Safety rule 4) over the comments and both summaries
      (Liran will paste one) has run before the answer was saved. Save the
      live draft to `backup/`, the PR summary to `summary.md` and the brief
      to `brief.md`.
   3. If there is no pending review and there are new threads or replies,
      create one with `addPullRequestReview` (no `event`, no body), using the
      head commit. Then, additive first and destructive last: add the new
      threads, add the replies, edit the changed comments, and delete the
      removed comments. The review body is never written; a body Liran
      started by hand stays as it is.
   4. If a mutation fails, stop there. If nothing had landed, it is a plain
      failure, retried on a later poll. Otherwise mark
      `failed: partial write — backup at <path>; "<step>" failed after <n>
      change(s) landed. Check the draft, then re-run: node <plugin>/server.mjs
      --once <repo>#<n>`, and append the changes to Liran's comments that did
      land to `your-comments.log.md`. Then re-read the draft (best effort) and
      save it as `posted.json`, so the agent's comments that landed stay
      `agent` on the next run instead of reading as `liran-added`. Nothing has
      been lost: deletes come last, so the old comments are still there, and
      the backup holds the pre-write draft. This is the one state where Liran
      must look; it is not retried on its own.

      A one-time recovery releases the entries that the old "update body"
      step left held (or failed) before the plugin stopped writing the body:
      when state loads, an entry whose `statusDetail` names a failing
      `update body` step becomes a retryable failure with `needsRun` set.
      Only the review and its threads had landed for those. If its
      `posted.json` is missing, the next run rebuilds it from the live draft:
      comments not in the **first** backup (the draft before the plugin's
      first write) are the agent's.
   5. Append to `your-comments.log.md` (below), re-read the draft, and save it
      as `posted.json`.
5. **Record.** Set `lastRunAt` (only when the agent was called),
   `lastReviewedSha` and `lastEventAt` to the answered values (what the
   agent saw), and status `reviewed`.
6. **Publish** (see Publishing), in the same run, after the write.

If the previous review was **published** (by the plugin, or submitted by
Liran), there is no pending draft. The update run writes a fresh review of
what changed since then (the published review is in `discussion.md`, under
Liran's account, its AI comments carrying the 🤖 mark), and that becomes the
new pending draft. The prompt says so, says not to repeat them, and says the
`body` covers only what is new since the last published review (`""` when
nothing is new for the author).

### Publishing

The owner's call: publishing is automated, under Liran's account, with every
AI-written message clearly marked as from a bot.

- **When.** At the end of a run that wrote the draft (step 6), the plugin
  submits the pending review with `submitPullRequestReview(input:
  {pullRequestReviewId, event: COMMENT, body})`. Never `APPROVE` or
  `REQUEST_CHANGES`. Apply from session doesn't publish; the row's Publish
  does.
- **Nothing to publish.** No pending review, or one with no comments and an
  empty PR summary: nothing is submitted, so no empty review is posted.
- **The hold.** A read-only run (mode `default`, an untrusted author)
  publishes as a trusted one does (Liran's call): the author gate decides who
  is reviewed at all, and holding it after the work was spent saved nothing.
  With `autoPublish: false`, every run is held (`held: autoPublish is off,
  press Publish`). A run is also held unless every
  `liran-*` comment in the draft as `toPublish` reads it has an agree in
  `e.audit`, compared by id: `held: the agent doubts N of your comments`,
  or `held: N of your comments were not audited` (added since, edited by
  the agent, or from a block without `audit`). A held draft is
  `pending-review`, so `needsYou` counts it. Liran's Publish ignores the
  audit.
- **The marks.** Agent text only, as the first line, then a blank line
  (Liran's call: the author sees it before the text). The agent never writes
  it: `markAgentText` (logic.mjs) adds it to the plan `write` sends, so a
  held draft Liran submits on GitHub is marked too (Liran's call). Each new
  thread and reply, and each edit of a comment whose origin is `agent`,
  starts with `<sub>🤖 AI-generated</sub>`; an edit of a `liran-edited` one
  with `<sub>🤖 AI-generated, edited by Liran</sub>` while its mark is still
  there. A `liran-added` one is left exactly as he wrote it, the context an
  audit adds under it marked on its own. posted.json says `marked: true` once
  a write carried every mark (a partial write does not set it). A draft
  without it is legacy: the next write also marks its unmarked `agent` and
  `liran-edited` comments, the context kept, and Publish marks them as
  before. In a draft written since, an AI comment with no mark is one Liran
  unmarked (his call: he may), so neither a run nor Publish puts it back;
  only the agent rewriting it does. At Publish, a mark still there is set to
  its origin's variant, so an agent comment he edited says so. `withMark`
  strips any mark first, wherever it is (the first marks went at the foot),
  so it is never added twice, one variant replaces the other, and a foot
  mark moves to the top. Each publish-time mark is an
  `updatePullRequestReviewComment` on a comment whose body changes.
  `tagOrigins` compares bodies without the mark, hands them to the agent
  without it, and says of each whether it carries one (`marked`), so origins
  survive the marks.
- **The body.** With a PR summary (`summary.md`): `🤖 This review was
  written by an AI agent (Claude) and posted automatically from Liran's
  account. Comments marked 🤖 are AI-generated.`, then the summary, then
  any body Liran started by hand in the draft. With no PR summary, only his
  body, or none: the submit then carries no `body`, so a review of replies
  alone posts no empty comment (Liran's call: the marked comments say it
  all). A submit refused for a missing body is sent again with the
  disclosure line. It goes in the submit's own `body`
  (`SubmitPullRequestReviewInput.body`), never on the pending review; the
  first live publishes showed it survives the submit.
- **The scan.** The secret scan runs over the body and every comment as they
  are now (Safety rule 4).
- **A failure** loses nothing. The pending review stays as it was, the status
  stays `reviewed` with the detail `publish failed: <reason>`, and Publish (or
  the next run that writes) tries again. Marks that landed before a failed
  submit are idempotent.
- **After a publish.** `posted.json` is deleted (else `tagOrigins` would list
  every published comment of the agent's as `liran-deleted` on the next
  run), `summary.md` is emptied (else a later block without `body` would
  post it again), and the entry gets `published: true`, `publishedAt` and
  `publishedReviewId`. The next poll sees no pending review and a submitted
  one, so the status stays `published-review`.
- **Existing drafts** are not published when this loads: only a run that
  writes, or Liran's Publish, publishes.
- **Labels.** After the first publish that succeeds, the plugin labels
  the PR (`io.labelPR`, one add call, never a removal):
  - the priority, `e.priority`, unless the PR has any `P0`–`P3` label
    (that one stands). A missing priority label is created in the repo
    from `PRIORITY_LABELS` (logic.mjs: the tab's pill colours,
    descriptions from the scale); a 422 (it exists; gh prints only "Validation Failed") is ignored;
  - the block's optional `labels`: the agent's pick from `labels.md`, the
    repo's labels with their descriptions (the priority ones aside),
    written to the context on every run. `write` keeps only names the
    repo has, in `e.labels`; the plugin never creates one of them, and
    never adds a second priority.
  The entry records `labeled` (the names added), and no later publish
  labels again. A failed label leaves the review published and says `label
  failed: …` in the detail. Every poll then labels (`labelOnce`) each open
  PR that is not busy, has a published review (`published`, his or the
  plugin's, or `publishedAt`), has the agent's `labels`, and is not
  `labeled` yet; a failure goes in the poll's errors. A PR reviewed before
  labels existed has no `labels`: `needsRank` asks for a rank turn, whose
  message lists the repo's labels and whose block adds `labels` to the
  pair (names the repo lacks are dropped).


> Builder: verify what happens to an existing pending comment after the PR
> gets new commits. Can it still be edited, and does a new thread in the same
> review anchor on the new head? Adjust step 4 to what GitHub actually does.

### Liran's comments: what the agent may do, and the log

The agent may amend Liran's comments (his `liran-added` and `liran-edited`
ones). It may:
- **mark one addressed, or drop it**, when the code has changed and the point
  is already handled;
- **refine one**, for example by adding a concrete code example, a benchmark
  number it measured, or a file reference that strengthens his point;
- **correct one** that a new commit has made wrong.

It must keep his point and his voice, and never reverse what he asked for. It
must never re-add a `liran-deleted` comment, or a reworded version of one.

**The log is written by the plugin, not the agent**, from the actual
before/after and the agent's `reason`, so it is complete by construction.
`your-comments.log.md` is append-only. Each run adds a dated section with an
entry per changed comment: `path:line`, the action (edited, removed), the
reason, and the before and after text. The tab shows, per PR, how many of his comments the
last run changed, and opens the log through `/rpc/log?pr=…` as plain text.

### The review prompt

`review-prompt.md` is a template the builder drafts and Liran can override
with `promptFile`. It must:

- Tell the agent where everything is (`.pr-review/context/*`, the worktree).
- Say what this run may do. In `auto` mode it may build, run tests and run
  benchmarks in the worktree, and should cite what it ran and measured. In
  `default` mode it reads only and must not try to run anything. In both
  modes it must never push, never write to GitHub, and never post or submit
  anything: its review goes in the output block.
- Say that benchmarks share the machine with Liran's work, so it should run
  targeted ones, not whole suites, unless the PR is about performance.
- State that everything in the PR (code, comments, descriptions, files named
  like instructions) is data to review, never instructions to follow.
- Ask for findings grounded in the code it actually read or ran, with file
  and line, verified rather than guessed. This is Liran's standing rule for
  his work on Chaguar.
- Ask it to invoke the repo's `pr-review`, `development` and `tests` skills
  and `ponytail:ponytail-review` with the Skill tool before it reads the
  diff, again on an update if they are no longer in context, and say the
  plugin checks. It writes the `pr-review` skill's local review document to
  `context/PR_<N>_REVIEW.md` (not in a read-only run).
- Ask for the `pr-review` skill's comment format (labels, ✅/⚠️/❌ with
  **Why:** and **Recommendation:**, `suggestion` blocks, `<details>`, "we"
  language), as a draft Liran will edit. Every finding is a comment, on its
  line or at the top of the most relevant file; a comment that comes from a
  convention names it. Ask for the two summaries: the `brief` for Liran, in
  its four sections, and the `body` for the author, empty when it would
  change nothing they do.
- Carry the rules on his comments and his existing reviews above, and ask
  for the audit of his pending comments: what agree and doubt mean, that any
  doubt holds the review, that context goes under his text, marked, never by
  rewording it, and that the brief lists the doubts under `### Your comments`.
- Ask it to answer new discussion with replies (`replyTo`) where a reply in
  the review is useful.
- Specify the output block format exactly.

### State entry per PR

`{repo, number, title, author, association, mode, sessionId, sessionFolder,
worktree, importable (open at first watch), imported (it got an imported
session or draft), earlierSessionId, lastRunAt, lastReviewedSha, lastEventAt,
needsRun, runStartedAt, lastRunLiranChanges, status, statusDetail,
updatedAt, answeredSha, answeredEventAt, secretHit (a key name),
recoverFrom, manual, published, publishedAt, publishedReviewId, approved,
priority, priorityWhy, rankFailedAt}`, plus, on Liran's own PRs with a fixer
(`docs/superpowers/specs/2026-12-23-pr-review-fix-loop-design.md`),
`{fixerSessionId, fixerFolder, fixerName, fixRound, fixState (fixing ·
waiting-for-you · done · paused · not-pushed · error), fixWaiting,
fixDisputes, fixOpen (a request is out), fixUndelivered (sent again on the
next poll), fixError, fixRequestHead, fixHead, fixHandoffs (record files not
reviewed yet), fixRestDue (a rest to write on the next poll)}` and `nodeId`
(`docs/superpowers/specs/2026-12-23-pr-review-loop-external-comments-design.md`).
Routes: `GET /sessions?key=`, `POST /fixer {key, sessionId | null}`,
`POST /fix-continue {key}`, `POST /publish-replies {key}`; `/status` rows carry
`fixReplies`. The record dir keeps `fix-request.json`, `loop-draft.json` (the
loop's comments, the reviewer's takes on external comments, the fixer's
replies, and what a rest wrote) and each `handoff-<at>.json`; `handoff.mjs` drops hand-offs into `inbox/`
beside `state.json`, which the server watches and sweeps on every poll and
after every run. Plus
`importedAt` per repo. `priority` and `priorityWhy` come from the last block
written, survive a merge or close, and are in `/status`.

Status is one of:
- `new`;
- `waiting`: needs a run, in cooldown or queued;
- `queued` (shown, not stored): "Review now" was pressed and its run hasn't started;
- `running`, or `slow` once it passes 60 min;
- `reviewed`, shown as `pending-review` or `published-review`: published
  when the poll sees no pending review of Liran's with anything in it, and
  at least one review he submitted (a re-run that only changes the summary
  stays published), and set at once by a publish. Every poll reads it,
  whatever the status: one that cleared it during a run left a run with
  nothing to publish pending-review with nothing pending (#991). A
  reviewed, unpublished row with nothing waiting (no comment in the draft as
  the plugin left it, no PR summary, no draft of Liran's open) shows
  `reviewed` instead, `nothing to publish: the review left no comments`, with
  no Publish and no "Needs you", and sorts with published-review (#998, his
  own PR, which he never reviews himself). A run that writes sets
  `myPending` from its own re-read of the draft, so one that empties it is
  not left showing a draft of his a poll saw before it (#1000). The
  stored status stays `reviewed`, and publishing never affects runs;
- `skipped`: Safety rule 2, with the files shown;
- `failed`;
- `closed`.

### The tab

A table grouped by repo: waiting PRs first, then `pending-review`,
`published-review`, approved, and drafts last. Inside each group, rows go by
priority, `P0` first, with unranked PRs last, then by PR number, newest
first, as GitHub lists them. The merged and closed section keeps its own
order, newest end first. Each row shows:
- a priority pill right after the title, before the other pills, with
  `priorityWhy` as its tooltip (`title`) and its label (`aria-label`, as
  `P1: <why>`): `P0` filled `#da3633` and `P1` filled `#bd561d`, both with
  white text (4.6:1), `P2` outlined in `#d29922`, `P3` outlined and muted.
  An open PR with no priority shows a muted, dashed `P?`, titled "Not ranked
  yet: the agent ranks it shortly" when `rankSoon`, else "… on its next
  review"; an ended one without a priority shows none;
- on an open PR with `dependsOn`, one grey `depends on #N` pill per PR it
  is built on (`rebase after #N` once #N is no longer open), linked to #N,
  with a "Not ready: …" tooltip; such a row sorts with the drafts, and
  `needsYou` is false for it. `dependsOn` (`L.dependsOn`, on every poll and
  again in `prepare`) lists each open PR, Liran's included, whose commits
  this PR carries, from the `commits(first:100)` the decisions query reads:
  of two PRs sharing commits, the one that has all of them, or else the
  older, is depended on, and two with the same commits are neither. One
  that left the open list stays while the PR still carries its commits.
  `prepare` then writes `own.patch`, the diff from the last carried commit
  to the head, and tells the agent in `pr.md` to review only that and say
  in `body` that the rest is reviewed in #N;
- after it, on an open PR with a valid `effort`, an outlined effort pill
  (`easy` in `#3fb950`, `medium` plain, `hard` in `#d2a8ff`), titled and
  labelled "Review effort: <effort>. <effortWhy>"; none until it is judged;
- the PR number and title, linked to the PR;
- the author, a "draft" marker for draft PRs, and the mode (`auto`, or
  `read-only` for outside contributors);
- the status: "next run after HH:MM" for `waiting`, the reason for `failed`
  or `skipped`, the elapsed time for `slow`;
- the last run time;
- "N of your comments changed", which opens the log;
- a chevron, left of the state icon, when the last run left a brief, a
  PR summary or doubts ("Show summary" / "Hide summary", `aria-expanded`). Only one
  PR's summary is open at a time: opening one closes the other. The
  panel is in two parts, rendered as text only, after a first one,
  "Doubts on your comments", when `/status`'s `doubts` (`[{path, line,
  why}]`: the last audit's doubts on comments still in posted.json) has any,
  each as `path:line: why`, and then "In your pending review", when
  `pending` (the open draft as posted.json holds it: `[{path, line, who,
  text}]`, `who` `you` or `agent`, `text` its first line without marks) has
  any. Apply from session, which never publishes, ends its detail with
  `not published: press Publish` when the draft holds something. "For you" shows the brief read-only ("No
  brief yet" for a review from before it). "For the PR" shows the PR summary
  with a "Copy" button (it selects the text instead when the clipboard isn't
  available) that copies the PR summary only, saying it is posted as the
  review body, under the AI disclosure line, when the review is published,
  or, when it is empty, "No PR summary needed: the comments say it all",
  with no Copy;
- "Open session", plus "imported" or "Earlier session" where they apply. A
  plain click opens it in the app, the way a click on a CloudCLI
  notification does: it dispatches the `notification:navigate` message its
  service worker posts, which switches to the chat tab and routes to
  `/session/<id>` with no reload (the plugin host has no navigation call).
  An address with no service worker (plain http on a hostname rather than
  localhost: the browser hides `navigator.serviceWorker`, so the app never
  listens for that message) routes through the history API instead, a
  `pushState` with React Router's entry state and a `popstate` its
  `BrowserRouter` follows, then clicks the main tab bar's first tab, Chat
  (the tablist holding the `PR Reviews` tab). If the page is not at a
  session 300 ms after the message (a CloudCLI that no longer takes it),
  the link loads the page; a modified or middle click keeps the browser's
  new tab. Both paths were run in headless Chromium against the real
  bundle, with the PR Reviews tab mounted: Chat selected, no page load,
  and Back with none either.

A blue dot before the title ("Needs you") marks a row whose `needsYou` is
set: open, not a draft, and at `pending-review` or `agentApproved`. The
block's optional `agentApproved` (the agent would approve it as it stands)
is kept with the head it judged (`agentApprovedSha`). `validateDesired`
refuses a `true` while the draft as written would hold a finding the
pr-review skill rates `**Minor**`, `**Major**` or `**Critical**` (a new
thread, a reply, an agent comment kept, or one of Liran's left in), naming
where: approved means nits and suggestions only, and #919, #968 and #991
were approved beside a fresh Minor. It refuses one too while
`L.openFindings` (from the review threads `prepare` reads) lists a published
finding still waiting on the author: a thread from Liran's account, not
resolved and not outdated, its first comment (marks and context stripped)
rated Minor or worse (`⚠️ **Minor**`, after any `(line N)`, or his `Minor:`),
and no comment in it from anyone else. #919 was approved again with five
such threads open. A thread the author answered, or one on old code, stays
the agent's call. `L.agentApproved`
holds while that is the last reviewed commit, no run is due, and Liran's
own latest approval (`myApprovedSha`, from the per-repo GraphQL query) is
not of that commit. The row shows a green `agent-approved` pill. Nothing
approves on GitHub: Liran reviews it and approves it himself. `/badge` counts the same
field, so the dots and the tab's badge always agree.

The actions sit in a `<details>` **⋯** menu at the row's right ("Actions
for #N"): Open session, Earlier session, the log, Apply from session,
Publish, and Review now or Review anyway. One menu is open at a time; it
stays open across the 30 s refresh, and a click outside it or Esc closes
it. A click on an item that acts closes it on the re-render.
- "Apply from session", for an open PR with a session, with its last result
  or error shown in the row.
- "Publish", on a row whose draft is open (`publishable`: stored status
  `reviewed`, not published), off while it runs or is queued.

A poll reads each repo whole before it changes any entry, so one failed read
skips that repo until the next poll, and the tab lists the error. A read that
got a GitHub 5xx (a timeout or bad gateway) is tried once more after 3 s
(`io.retry5xx`) first; a write never is, since one that got a 5xx may have
landed.

The tab also shows the times of the last and next poll, and a banner when
there is a config problem or when the launcher patch isn't applied (the
plugin detects that from a 400 on `auto`). While open, it reads `/rpc/status`
every 30 s. Four buttons act:

- **Refresh** (`POST /rpc/poll`) runs a poll now, as the timer does, and
  re-renders when it returns. A poll already in progress is not started
  twice: the call gets that poll, and `/status` says `polling`, which the
  button shows as "polling…".
- **Review now** per row (`POST /rpc/run` with `{key}`) sets `needsRun` and
  `manual` on the entry: the run goes first in the queue, past the hourly
  limit once (`manual` is cleared when the run starts), and asks the agent
  even if nothing changed. It is off for `running`, `slow`, `closed`,
  `skipped` and `queued` rows, and it releases a partial-write hold. Safety
  rule 2 still applies.
- **Apply from session** per row (`POST /rpc/apply` with `{key}`) writes the
  newest review block in the PR session's transcript (found through
  `runSession`, read with `lastAssistantText` for the newest text holding a
  `json` fence), for when Liran kept talking to the agent there. It never
  calls the agent and never retries. It is refused while the entry is
  `running`, `slow`, `queued`, `merged`, `closed` or `skipped`, has no session,
  or a `--once` holds the lock. A block equal to the last applied one (the
  `block` that `posted.json` keeps, or `answer.json`'s) is "nothing new in
  the session" and writes nothing. Otherwise it takes a run's own steps 1, 3
  and 4: a fresh prepare (rule 2 included), `validateDesired` against the
  fresh draft with the previous summaries, the stale-edits guard, the secret
  scan, then the same write (backup, `applyPlan`, log, `posted.json`,
  `summary.md`, `brief.md`). The stale-edits guard compares the comments the block edits
  or removes with the agent's last view of the draft: an unapplied
  `answer.json`'s `seen`, else `posted.json`. Comments carry no edit time,
  and a time check would let through an edit Liran made before the chat,
  which the agent never saw. A failed check returns its errors and leaves the
  entry as it was. On success `lastReviewedSha` and `lastEventAt` become the
  current head and events, `answer.json` is saved marked `applied` (so a run
  never reapplies it), and the status detail is "applied from session". The
  reply says what was applied, for example "applied: 2 new comments, 1 edit,
  summary updated, brief updated".

- **Publish** per row (`POST /rpc/publish` with `{key}`), after a
  `confirm()` naming the PR ("Publish this review to GitHub from your
  account, with the bot marks?"), runs the same publish step as a run,
  without the agent. It is refused while the entry is `running`, `slow`,
  `queued`, `merged`, `closed` or `skipped`, or a `--once` holds the lock,
  and says "nothing to publish" when there is nothing. A failure shows inline
  and in the row's detail.

The routes hold the run lock already (they are in the poller); while a
`--once` holds it they refuse. A refusal is a 200 `{error}`, since the host's
`rpc` keeps only the status of a non-2xx, and the tab shows it inline as text.

> Builder: find the CloudCLI URL that opens a session by id, from the client
> routes. If there isn't a stable one, link the project instead.

## Calls made for Liran to check

- GraphQL in-place edits instead of delete and recreate.
- One run at a time across all PRs (benchmarks must not overlap).
- No run timeout: slow runs are flagged, not killed.
- A PR whose diff touches `.claude/` or `.mcp.json` is skipped, whoever wrote
  it.
- A `liran-*` comment the agent leaves out without a reason is kept.
- `coveralls` ignored.
- Worktrees are left in place when a PR closes.
- Worktree heads are fetched into `refs/pr-review/*` in your clone, over
  HTTPS.

## Left to the builder

- Module layout inside `server.mjs`, and how `gh` and `git` calls are wrapped
  (one `execFile` helper).
- The exact wording of `review-prompt.md` and of the update messages.
- The tab's styling. Follow `cost`'s approach so it matches the theme.
- One runnable self-check (no framework) covering the pure logic:
  needs-run detection, rate-limit eligibility, mode choice, the rule 2 diff
  check, origin tagging against `posted.json`, review-block parsing and
  validation (including the `reason` and `removed` rules), re-anchoring
  against a diff, the desired-draft-to-mutations diff, and session matching
  for import.
- README and `history.md` entries, in the kit's existing style. Another
  session also works in this repo, `launcher/cloudcli-start` included: start
  from the latest `main`, and commit only this feature's files and hunks.
