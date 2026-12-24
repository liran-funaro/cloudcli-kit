# History

What the kit used to carry, why each piece went, and what each CloudCLI release changed for it.
[README.md](README.md) describes only what the kit does now. The README as it stood before this
split, with the full account of how each patch was worked out (measurements, false starts and
all), is in git at `2aa4773`: `git show 2aa4773:README.md`.

## What the kit no longer carries

| Piece | What it did | Gone | Why |
|---|---|---|---|
| **Recent tab**, and the floating pill before it | every project's conversations in one list by recency, marked *working* or *your turn* | Aug 2026 | **Replaced by the kit's own Conversations patches.** The sidebar's Conversations tab became the default and gained the working and needs-an-answer dots and the session menu, so the tab was a second place to look at the same list. `install.sh` un-seeds what the pill left behind and only reports a still-installed plugin directory. `git log -- index.js` has the tab |
| **Session titles** (patch 17's second half): a name the app generated from the first prompt gave way to the `ai-title` the CLI writes, and followed it | 1.37.14 | **Landed upstream**, [#2024](https://github.com/siteboon/claudecodeui/pull/2024), which superseded the kit's [#1681](https://github.com/siteboon/claudecodeui/pull/1681): a row created in CloudCLI carries a provisional name that Claude's title replaces once. Upstream does not follow later re-titles, nor rename rows created before its flag existed. The kit's code stays, standing down while `name_is_provisional` is in the synchronizer |
| **Conversations row**: activity dot, spinner, session menu, and a refetch after rename or delete | drew a Conversations row the way the Projects list draws a session | 1.37.3 | **Landed upstream**, [#1157](https://github.com/siteboon/claudecodeui/pull/1157), which also patches the row in place rather than refetching |
| **A plugin's skills when it also ships commands** | the server read either `commands/` or `skills/`, whichever it found first, so a plugin with both lost one | 1.37.3 | **Landed upstream**, [#1274](https://github.com/siteboon/claudecodeui/pull/1274) |
| **Six token-counter members and the history counter** | read the per-call frame rather than the turn-summed `result`, skipped subagent traffic and `<synthetic>` zero rows, and sent a reading with the history | 1.37.3 | **Landed upstream** (`summarizeClaudeTokenUsage` and the per-call read). One guard is left: [#1288](https://github.com/siteboon/claudecodeui/pull/1288), open |
| **The context window from `modelUsage`** | measured the counter against the window the CLI reported per model | 1.37.3 | **Dropped for an upstream design.** The budget is built in `buildTokenBudget`, which never sees the message `modelUsage` sits on. `CONTEXT_WINDOW` sets the window instead |
| **Compaction rows**, server and browser | a row with the CLI's percentage while compacting, then `725k → 18k tokens · 2m 56s` with the summary folded behind a disclosure | 1.37.4 / 1.37.5 | **Landed upstream**, [#1295](https://github.com/siteboon/claudecodeui/pull/1295), a port of this patch into upstream's shapes. Each half checks for upstream's marker and reports `MISSING … upstream draws compaction now` rather than draw a second row. The wait rows were split out into a patch of their own. [#1296](https://github.com/siteboon/claudecodeui/pull/1296), proposing more of the wait handling, was closed: most of it landed upstream by other means, including a task tracker that gets foreground agents right |
| **Bash diffs** (browser) | drew the CLI's `bashEditDiff` under a Bash command | 1.37.5 | **Landed upstream**, [#1483](https://github.com/siteboon/claudecodeui/pull/1483), from [#1455](https://github.com/siteboon/claudecodeui/issues/1455). The patch stands down and its check says so |
| **Live `tool_use_result`** (server) | the stream spells it `tool_use_result`, the transcript `toolUseResult`, and a live turn lost its structured half | 1.37.5 | **Landed upstream**: the normalizer reads both spellings |
| **Reads of any absolute path** | a file outside the project opened, except `/proc`, `/sys`, `/dev` and anything over 16 MB | 1.37.5 | **Upstream reads outside the project itself**, [#1347](https://github.com/siteboon/claudecodeui/pull/1347), under the workspace root, `/tmp`, the temp directory and `~/.claude/projects`. That is narrower, deliberately, so the kit's wider rule was not carried forward; only the `~` expansion upstream lacks is left |
| **A hold for work an earlier turn left running** | kept the process open for background work the current turn had not started | 1.37.5 | **Landed upstream**, [#1395](https://github.com/siteboon/claudecodeui/pull/1395) (`stillOutstanding`). The row saying a hold began is what remains of that member |
| **Steering's own machinery**: a queue on the parked stream, a steering route, a facade, and the line written into the transcript by hand | steered a message into a running turn | 1.37.8 | **Landed upstream**, [#1760](https://github.com/siteboon/claudecodeui/pull/1760). What upstream does not do stays: Enter steers, and a message during a hold goes into the held process |
| **The live wait rows**: *Running in the background*, and *Waiting on N background tasks · up to 42m* with its countdown, its draining bar and *what it is waiting for* | said what was running and how long the hold had left | Nov 2026 | **Replaced by a kit feature**: the agent map's pill counts down to the end of the hold, with the jobs listed in its map. The server still sends the rows, so an unpatched bundle reads them as sentences; the line saying how a wait ended stays |
| **Upstream's background-task strip** (the purple chips above the transcript) | upstream's own list of running work | Nov 2026 | **Replaced by a kit feature**: the agent map. The theme hides the strip; the export menu beside it stays |
| **Prices on the pinned model rows**, and a version written by hand | the menu said "Opus 5" while the pin sent 5.5 | Sep 2026 | **Replaced**: the pinned rows are generated from the pin, and carry no price, a hand-kept fact that goes stale |
| **Guessing a session's permission mode** for autonomy | read a `localStorage` key that never existed | Sep 2026 | **Replaced**: the arming dialog asks, and `--permission` sets it from the CLI |
| **The PR Reviews plugin's code** (`pr-review/plugin/`), its config seeding, and its specs and plans | the tab that reviews other people's PRs, copied into `plugins/pr-review/` with a config written for one user | Dec 2026 | **Moved to its own repo, [cloudcli-pr-review](https://github.com/liran-funaro/cloudcli-pr-review), made general.** It is configured from its tab now, so `install.sh` clones that repo instead and writes no config. The kit keeps the patches it uses (28 to 31). `git log -- pr-review` has the kit's history of it |

## Fixes that shaped the current design

- **The first session in a new worktree was announced unbadged, against a row of its own.** The
  worktree index is cached for 3 seconds, and the session's project row was created moments after
  the picker's refresh built it. The cache now answers only for the rows it was built from.
- **A new session's title reached the sidebar and not the header.** The header reads a copy of the
  row taken when the session opened; upstream updates it only when the provider id changes.
  Patch 20 carries the title and worktree into it.
- **The agent pill disappeared while a Monitor ran.** A Monitor names its task `taskId`, not
  `backgroundTaskId`, so the map never saw it. It also hid on any failed poll and lingered after a
  session switch until the next poll.
- **A worktree picked for one new session moved every existing session of the repository there.**
  Three sessions were resumed in the wrong checkout before it was noticed, which is why a resumed
  session now runs where its own row says, whatever the browser sends.
- **A removed worktree looked like a broken install.** The CLI was spawned in the dead directory,
  and the SDK reports any failed spawn as a libc (`musl`) mismatch. Such a session is now refused
  before the spawn, with a sentence that says why.
- **The token counter read `2 tokens`, `0`, and a figure three times too large.** Mid-turn frames
  report only the uncached remainder, the CLI's own messages carry zeros, and the `result` sums
  every call of the turn. Hence the rule that a reading must be a complete per-call account.
- **`opus` moved under the deployment.** CLI 2.1.280 resolved it to `claude-opus-5-5`, which the
  gateway did not serve yet, so every turn failed with a 403. Hence the pin, and
  `cloudcli-model-check`. The SDK's bundled CLI did not know 5.5 at all, hence `CLAUDE_CLI_PATH`.
- **The worktree picker's columns took three attempts.** A native `<select>` cannot lay out
  columns in a proportional font, and Tailwind compiles only the classes upstream's source uses, so
  a patch's new class is a no-op. The picker is plain elements with inline styles, and its check
  fails on any class the shipped stylesheet lacks.

## Upgrade log

The startup report and what moved, release by release. Patch numbers are the launcher's.

### Upgrading to 1.37.14

One patch stands down; the report is otherwise the same as on 1.37.13 (frontend 26/27, the
compaction rows standing down). [#2024](https://github.com/siteboon/claudecodeui/pull/2024) names
a chat started in CloudCLI after Claude's title, so patch 17's *session titles* half reports that
upstream does it and applies nothing, and `session-title-check` stands down with it; *session
cwd* applies as before. No other anchor moved. `cloudcli-model-check` still cannot read the
`opus` alias out of the CLI (2.1.353 here), as on 1.37.13.

### Upgrading to 1.37.13

Three anchors moved; the report is otherwise the same as on 1.37.12 (frontend 24/25, the
compaction rows standing down).
[#1966](https://github.com/siteboon/claudecodeui/pull/1966) adds quoting part of a reply into the
composer, and the markdown renderer takes an `onQuoteClick` after `breaks`: patch 2, *clickable
paths*, now lets props follow it. The minifier named a parameter of the Conversations click `$r`,
so patch 2 (16), *conversation click*, takes `$` in names and escapes them before they go into its
second pattern. [#1956](https://github.com/siteboon/claudecodeui/pull/1956) moves a Claude session
to its new transcript after a first-prompt edit, and resolves no provider id for that run; the
*terminal guard* anchors on the resolve's new last line and already lets a null id through.
`reviews-tab-check` stubbed the API client's minified names, and now takes them from the bundle.

1.37.13 lists `fable` and `best` again (dropped by `CLOUDCLI_DROP_MODELS`, as before), and adds
Bedrock's models to the pickers ([#1930](https://github.com/siteboon/claudecodeui/pull/1930)).
The live `cloudcli-model-check` cannot read the `opus` alias out of Claude Code 2.1.346, which
no longer carries it as a literal; that is the CLI's change, not this release's, so the README still
names 2.1.337.

### Upgrading to 1.37.12

One anchor moved; the report is otherwise the same as on 1.37.11 (frontend 22/23, the
compaction rows standing down). [#1932](https://github.com/siteboon/claudecodeui/pull/1932)
refuses a send while the routed session is unresolved, and passes the workspace a
`routeSessionId` between `selectedSession` and `activeTab`. Patch 2 (18), *session checkout*,
anchored on the two being adjacent and found no workspace; it now lets props sit between them.
No check changed.

[#1880](https://github.com/siteboon/claudecodeui/pull/1880) lets plugin UIs archive and delete
projects and sessions. That is the plugin RPC; the kit's Agent API archive, move and remove
(`agent-archive-check`) is for API-key callers and stays. npm published 1.37.12 ten minutes after
the GitHub release, and the first install inside that window got a 404 from the registry.

### The PR Reviews plugin

New: a tab that drafts pending reviews of other people's PRs on the watched repos
([README](README.md#pr-reviews)). `install.sh` copies it like the Cost tab and seeds its config
once, mode 600. Launcher patch 28 lets the Agent API accept `permissionMode: "auto"`, which it
needs. Nothing is submitted by it, and the draft's record is kept outside the agent's folder.

### Upgrading to 1.37.11

No anchor moved: every patch applies, with the same report as on 1.37.10 (frontend 21/22, the
compaction rows standing down). One check needed fixing. `rows-check` stands in for upstream's
row switch with a tail that named the loop's row `m`, as the minifier had. In 1.37.11 the row is
`h` and `m` is its tool result, so the stand-in read a null. The check now takes the row, the
list, the output and the folder's options from the bundle itself.

[#1876](https://github.com/siteboon/claudecodeui/pull/1876) changes upstream's cap to
`max(54.25rem, 80%)`, so narrow panes keep their full width. The theme's full-width rule still
undoes it, and `theme-width-check` counts it.

### Upgrading to 1.37.10

One anchor moved. Pinned sessions ([#1812](https://github.com/siteboon/claudecodeui/pull/1812))
import `sessionPinsDb` on the line patch 23 anchored its import on, so the sessions feed was left
as upstream shipped it (`WARNING: sessions.service.js NOT patched`). The anchor now matches that
import line whatever else it brings in.

The wider layout ([#1830](https://github.com/siteboon/claudecodeui/pull/1830)) collided with the
theme's full width. Upstream used to cap the transcript and composer with
`max-w-[54.25rem]`, which the theme's `[class*="max-w-"]` rule undoes. #1830 moved the cap to a
class of its own, `.chat-content-width` at 80% of the pane. That rule never matched it, so the
chat stopped covering the pane. The theme now names that class as well, and
`launcher/theme-width-check.mjs` fails on any `chat-*` class the shipped stylesheet caps that the
theme leaves capped. A bubble's width inside the column (85% for yours, 95% for a reply) is not a
column cap and stays. `~/.config/cloudcli/ide-theme.css` is seeded once and then yours, so an
existing install takes the change with `install.sh --force` (it backs your copy up first), or
by adding `.chat-content-width` to that rule by hand. The composer and the transcript's strip
did not change otherwise, so the agents pill still finds the token pill and still hides the
strip.

Install into the prefix the service runs, `~/.npm-global` (`PREFIX` in the launcher). A shell
whose npm prefix is somewhere else, `~/.local` here, installs a second copy that nothing runs,
and the service keeps the old one:

```bash
npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli@1.37.10
CLOUDCLI_PATCH_ONLY=1 cloudcli-start     # every patch reported, no WARNING
```

The startup report: frontend 21/22 (the compaction rows stand down), every server patch applied.

### Upgrading to 1.37.9

Three anchors moved, and two of them used to move silently:

- **Conversations by recency** (patch 19). The minifier named a local `$e`, which `\w+` does not
  match. That regex now matches identifiers with `[\w$]+`.
- **The live broadcast** (patch 16). Upstream lists the fork fields
  ([#1621](https://github.com/siteboon/claudecodeui/pull/1621)) after `lastActivity`, so the
  worktree label is now anchored on that line alone.
- **The session synchronizer** (patch 17 and the title). Clearing a session's context
  ([#1787](https://github.com/siteboon/claudecodeui/pull/1787)) put a check of its own right
  after the `if (!parsed)` guard. The cwd fix is now anchored on the extractor's return above
  the guard, which appears twice in the file.

A server patch whose anchor fails puts its file back as upstream shipped it. It used to do that
without a word, so the startup report looked clean while patches 16, 17 and the title were off.
Each now prints `WARNING: <file> NOT patched -- an anchor moved`.

The check stubs follow upstream's new imports: `autonomy-check` gets `onRunSettled`
([#1697](https://github.com/siteboon/claudecodeui/pull/1697)), and the two synchronizer checks
get `isProviderSessionSuperseded` (#1787).

The startup report is the same as on 1.37.8: frontend 19/20 (the compaction rows stand down),
every chat and server patch applied, anchors 5/5.

### Upgrading to 1.37.8

1.37.8 ships steering itself ([#1760](https://github.com/siteboon/claudecodeui/pull/1760)): a
`chat.steer` message, a push on the held prompt stream, and a CLI that echoes what it reads, so
upstream shows a steered line where Claude took it in and keeps it in the history. That is most of
what patch 5 carried, so most of patch 5 is gone — the queue on the park, the steering route, the
facade and the transcript write. What is left is the part upstream does not do:

- **Enter steers.** Upstream steers only from the send menu; Enter during a turn still queues. The
  kit's browser half now rides upstream's steer, so Enter takes upstream's path rather than the
  kit's own. A Queue picked from the menu still queues.
- **A message sent during a hold goes into the held process** (patch 10's resume), through the
  push upstream's stream now hands out.

The same release added `maybeReleasePromptStream` (side questions defer a release) and moved the
hold decision into `settleTurnResult`. Patch 10's expiry now calls the new release and its hold row
sits one indent shallower. Two things came loose and were fixed:

- **The resumed-session cwd lost its database import.** It used to arrive with the steering
  edits, so retiring them left `sessionsDb is not defined` at the first resumed run. Upstream's own
  `claude-context-window` test caught it, and the patch now brings the import itself. The
  session-row lookup is guarded as well, so a lookup that throws leaves the run where the client
  sent it.
- **`worktree-check`** stubs the new `broadcastToConnectedClients` import.

New check: `launcher/held-resume-check.mjs <package dir>` drives a held run through the resume and
checks the message lands on the same stdin, completes on its own writer, and leaves the work held.
Upstream's runtime tests (steer, hold, background work, side questions, context window) all pass
against the patched runtime.

The startup report: frontend 18/19, every chat patch applied, anchors 5/5. The chat line is shorter,
by the steering edits upstream now makes.

### Upgrading to 1.37.7

One anchor moved. [#1693](https://github.com/siteboon/claudecodeui/pull/1693) lets you rename a session
by double-clicking its title, which puts an `onDoubleClick` on the desktop sidebar row between its
title and its children. The worktree badge and the autonomy chip are one patch on that row and its
mobile twin, so the pattern now allows an optional handler there and carries it through untouched.
Double-click renaming still works beside the badge.

Upstream changes worth knowing about:

- [#1677](https://github.com/siteboon/claudecodeui/pull/1677) labels SDK sessions
  `CLAUDE_CODE_ENTRYPOINT=claudecodeui`. The terminal guard is unaffected: it tells the server's
  own CLI processes apart by ancestry, not by that label.
- [#1698](https://github.com/siteboon/claudecodeui/pull/1698) moves OpenCode onto its SDK. The kit
  patches nothing of OpenCode's.

The startup report is the same as on 1.37.6: frontend 18/19, every chat patch applied, anchors 5/5.

### Upgrading to 1.37.6

1.37.6 moved `claude-runtime.provider` to TypeScript ([#1600](https://github.com/siteboon/claudecodeui/pull/1600)),
so the compiled file it ships is laid out differently, and three runtime anchors moved with it.
Each was re-anchored; none of them changed what it does:

| Patch | Why it moved |
|---|---|
| Waiting env | The SDK's env is built in `buildClaudeSdkEnv()` now ([#1647](https://github.com/siteboon/claudecodeui/pull/1647)); the kit's ceiling replaces the one in its return value |
| Counter after compaction | The token reader goes through a local named `message`, not `sdkMessage` |
| Steering queue | The held prompt stream starts with `let release = () => { };` |

Three checks were updated as well:
- `conversation-click-check` and `rows-check` now read the minifier's names off the bundle,
  where they had them written down for 1.37.5.
- `autonomy-check` stubs the scheduled-messages import that [#1613](https://github.com/siteboon/claudecodeui/pull/1613)
  added to the dispatcher, and loads the real shared `utils.js`.

The startup report is the same as on 1.37.5: frontend 18/19, every chat patch applied, anchors 5/5.

### Upgrading to 1.37.5

1.37.4 and 1.37.5 shipped several things this kit had been carrying, so on 1.37.5 the launcher
applies less, by design, and says which parts stood down:

| Kit piece | On 1.37.5 |
|---|---|
| Bash diffs (browser) | **stands down**: upstream draws them ([#1483](https://github.com/siteboon/claudecodeui/pull/1483), from #1455) |
| Live `tool_use_result` (server) | **stands down**: upstream reads both spellings |
| Compaction row (server and browser) | **stands down**: upstream emits it ([#1295](https://github.com/siteboon/claudecodeui/pull/1295)) |
| Reading files outside the project | **stands down**: upstream reads `/tmp` and `~/.claude/projects` ([#1347](https://github.com/siteboon/claudecodeui/pull/1347)). The kit's wider rule, any absolute path, is not carried forward |
| Waiting hold | **re-anchored**: upstream now holds for work an earlier turn left running ([#1395](https://github.com/siteboon/claudecodeui/pull/1395)), which is what the kit added; the hold row is all that remains |
| Token counter guard, compaction reading | **follow** the SDK-reported context window ([#1557](https://github.com/siteboon/claudecodeui/pull/1557)) |
| CLI commands in the menu | **re-anchored** on the command hook that now serves the composer and the Commands tab |
| Sidebar density (theme) | **re-targeted** on the resizable sidebar's wrapper ([#1189](https://github.com/siteboon/claudecodeui/pull/1189)) |

The startup report on 1.37.5:

```
frontend: 14/15 applied -- ..., wait rows, ..., bash diffs (upstream draws them)
  MISSING: compaction rows (upstream draws compaction now; the kit rows would double it)
sessions: live tool results (upstream reads both spellings) already in place
file reads: upstream reads /tmp and ~/.claude/projects itself; not patched
anchors: 5/5 ok
```

The kit's live *waiting* rows are part of the browser patch that stands down with the compaction
row. The server still sends them, so an unpatched bundle shows each as the sentence it is.

