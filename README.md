# cloudcli-kit

Opinionated customisations for [CloudCLI UI](https://github.com/siteboon/claudecodeui) — a
stylesheet, a launcher that re-applies it and everything below on every start so a package
upgrade cannot silently revert them, and a Cost tab for the LiteLLM proxy behind it.

Surfaces, accent, typography, inline code, full-width chat. Conversations as the sidebar's
default, its rows drawn the way the Projects list draws a session — the activity dot, the
spinner, the session menu — plus the project each one belongs to. Each model described,
priced, and pruned in the model menu. The CLI's own commands — `/compact` among them — in the
composer's command menu. Enter for a newline, ⌘/Ctrl+Enter to send. A Stop that always stops,
and a message typed mid-turn steering the turn it lands in. Compaction drawn where it happens —
a bar and a percentage while it runs, then what it cost, with the summary folded behind a disclosure instead of
dropped into the conversation. A turn that ends waiting on background work says so, counts down,
and takes your next message into the same process instead of killing what it was waiting for. A Cost tab showing what the proxy has billed. A command that reports
a finished run to Slack, and a skill that teaches every Claude Code session to reach for it. One command:
`./install.sh`.

## Why a launcher and not a plugin

CloudCLI has a plugin API, and the kit uses it for exactly one thing: the [Cost
tab](#the-cost-tab). A tab is what that API is for. It once carried a second one — a
**Recent** tab listing every project's conversations by recency, with a chip on the ones that
had stopped to ask you something — and that one is [retired](#the-retired-recent-tab),
because the sidebar's own Conversations tab, patched as described below, is that list in the
place you already look.

Everything else here a plugin could not do. Its module is fetched and `import()`ed **when its
tab is activated**, and torn down via `unmount()` when you navigate away — exactly right for
a tab, and structurally wrong for the rest:

- **A stylesheet must be in effect at first paint, on every page load.** As a plugin it
  would apply only after you visited the tab, and only until you left it.
- **The accent substitution reads the app's own CSS bundle off disk.** Recolouring
  `--primary` alone leaves ~106 hardcoded `bg-blue-600` / `text-blue-400` rules behind and
  the UI comes out two-toned, so the launcher rewrites every one of them into the new hue
  *at equal relative luminance* — contrast is then preserved by construction rather than by
  eye. That is a filesystem job, not a browser job.
- **The model options live in the server's own module.** Dropping one, or giving one a
  description worth reading, is an edit to a file on disk. No plugin surface reaches it.
- **Seven of the tweaks are inside the app bundle.** The sidebar's Projects/Conversations
  switch is React state; the model menu never passes the description to the menu component
  that would render it; a Conversations row is drawn without the activity, the spinner or the
  menu its sibling rows have, and nothing refetches that list when one of those actions
  changes something; the composer's command menu is assembled from three sources, none of
  which is the CLI's own commands; the sidebar footer has no row for what the proxy has billed
  today; and the Enter key sends by default. None of the first six is reachable from CSS, and
  a plugin runs too late and in the wrong scope to change any of them — the very rows and menus
  it would have to reach are rendered and gone before its module is fetched, and the footer is
  not a tab, so a plugin cannot put anything in it at all. The seventh *is* stored in the
  browser, but a plugin could only overwrite the value you chose — the bundle edit changes the
  default and leaves your choice alone.

So it is one stylesheet, a launcher, and one tab. The upside of doing it this way rather than forking
CloudCLI: nothing here lives in a file upstream also edits, so there is never a merge —
upgrading is `npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli` and one launcher run. (Upstream ships a
release roughly every 4–5 days, and does not commit `dist/`, so a fork would mean a weekly
merge *plus* a vite + tsc build with two native modules.)

## What this needs

| | |
|---|---|
| **Node.js 20+ and npm** | CloudCLI is an npm package; the launcher installs it for you if it is missing |
| **A logged-in `claude` CLI on `PATH`** | CloudCLI spawns it per turn and resolves it from `PATH` (`CLAUDE_CLI_PATH` overrides). Install it from [claude.com/claude-code](https://claude.com/claude-code) and run `claude` once to log in |
| **bash and python3** | the launcher is bash; its patches are python |
| **curl and jq** | the Cost tab's report script and the Slack report command — `--no-cost` and `--no-slack` skip them |
| **Linux, or macOS without the units** | everything is POSIX except `systemd/`, which is Linux; on macOS run the launcher directly or wrap it in a launchd plist |

Written against **CloudCLI 1.37.11** and **Claude Code 2.1.332** (first written against 1.37.3). The bundle and server patches
are anchored on text upstream chose, so a later release can move an anchor: the launcher then
reports that patch as `MISSING`, applies the rest, and leaves the file it could not patch
untouched — see [the anchor self-check](#the-anchor-self-check). Nothing here forks or vendors
CloudCLI; it patches the installed package in place, on every start.

## Upgrading to 1.37.11

No anchor moved: every patch applies, with the same report as on 1.37.10 (frontend 21/22, the
compaction rows standing down). One check needed fixing. `rows-check` stands in for upstream's
row switch with a tail that named the loop's row `m`, as the minifier had. In 1.37.11 the row is
`h` and `m` is its tool result, so the stand-in read a null. The check now takes the row, the
list, the output and the folder's options from the bundle itself.

[#1876](https://github.com/siteboon/claudecodeui/pull/1876) changes upstream's cap to
`max(54.25rem, 80%)`, so narrow panes keep their full width. The theme's full-width rule still
undoes it, and `theme-width-check` counts it.

## Upgrading to 1.37.10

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

## Upgrading to 1.37.9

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

## Upgrading to 1.37.8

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

## Upgrading to 1.37.7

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

## Upgrading to 1.37.6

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

## Upgrading to 1.37.5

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

## Deploy

Running it on a **remote dev box** and reaching it from a laptop is the case two longer guides
cover end to end — the security model, the service, verification, the tunnel, upgrades and
troubleshooting:

- [**Claude Code Web UI on a Remote Server**](docs/remote-server.md) — why a third-party UI at
  all when your access is an LLM gateway, what CloudCLI can reach on the box, keeping it on
  loopback, and running it under systemd.
- [**Remote Dev Server Browser Access over SSH**](docs/browser-over-ssh.md) — one SSH SOCKS
  proxy and a small Chrome extension, so the browser uses the server's own hostname and every
  loopback port works without a tunnel per service. On a Mac, `client/install.sh` installs the
  extension and a launchd agent that keeps the proxy up across sleep and VPN drops.

The short version follows.

### 1. CloudCLI itself

```bash
npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli
```

Or skip it: `cloudcli-start` installs the package into the same prefix on its first run if it
is not there.

**Mind the prefix.** The launcher, its patches and the Cost report all address one install:
`$CLOUDCLI_PREFIX`, default `~/.npm-global`. If your `~/.npmrc` sets a different `prefix=`,
a bare `npm install -g` upgrades a copy nothing runs — pass `--prefix` explicitly, or point
`CLOUDCLI_PREFIX` at wherever your install lives.

### 2. The kit

```bash
git clone https://github.com/liran-funaro/cloudcli-kit.git
cd cloudcli-kit
./install.sh
```

That seeds one file and installs the launcher, the report script and the Cost tab:

```
~/.config/cloudcli/ide-theme.css   appearance — yours to retune, seeded once
~/bin/cloudcli-start               applies everything to the package on every start
~/bin/cloudcli-cost                writes the LiteLLM spend report the Cost tab shows
~/.claude-code-ui/plugins/cost/    that tab
```

Nothing is restarted, so it is safe to run while a session is in progress; reload the browser
to see the result. `--no-cost` leaves the tab out, `--no-apply` installs the files without
touching the package, and `--force` replaces a stylesheet you have edited (dating the old one
first). Add `~/bin` to `PATH` if it is not there.

### 3. Run it

```bash
~/bin/cloudcli-start            # HOST=127.0.0.1 PORT=3001 unless you set them
```

It patches, prints what it applied, and execs the server. Open
[http://127.0.0.1:3001](http://127.0.0.1:3001) and create the login CloudCLI asks for on first
run — that account lives in `~/.cloudcli/auth.db`, which is CloudCLI's, not this kit's.

**Keep it on loopback.** CloudCLI runs Claude Code with your credentials and your filesystem;
the unit below binds `127.0.0.1` deliberately, and reaching it from elsewhere should mean an
SSH tunnel rather than a wider `HOST`.

### 4. Under systemd, optionally

```bash
cp systemd/cloudcli.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now cloudcli
loginctl enable-linger "$USER"          # so it keeps running after you log out
```

The unit is a copy, not something `install.sh` puts in place: a unit file is yours, and
overwriting one is not a launcher's business. It runs the launcher through a login shell, so
whatever your profile exports (gateway URL, tokens, `PATH`) is what the server and the CLI it
spawns will see.

### 5. The Cost tab, if you run a LiteLLM proxy

The tab frames a page that `cloudcli-cost` writes; the script needs two things in its
environment and nothing else:

```bash
export LITELLM_BASE_URL=https://your-proxy.example.com   # or ANTHROPIC_BASE_URL
export LITELLM_TOKEN=<your-virtual-key>                  # or ANTHROPIC_AUTH_TOKEN
~/bin/cloudcli-cost                                      # writes the page once
```

Then enable **Cost** in Settings → Plugins. For a report that refreshes itself:

```bash
cp systemd/cloudcli-cost.service systemd/cloudcli-cost.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now cloudcli-cost.timer
```

No proxy, no token, or a proxy that refuses those endpoints: the page says so and the rest of
the kit is unaffected. `LITELLM_TOKEN_FILE` reads the key from a file instead, and
`LITELLM_TEAM_ID` picks the team when the key belongs to more than one.

### 6. Slack reporting, if you want a run to reach your phone

One variable, and a dry run that proves the payload without posting:

```bash
export SLACK_REPORT_URL=https://hooks.slack.com/triggers/...   # Workflow Builder trigger
cloudcli-slack-report -n -t "hello" -m ":wave: checking"       # prints the payload, sends nothing
cloudcli-slack-report -t "hello" -m ":wave: checking"          # actually posts
```

The trigger has to declare the five variables the command sends — see
[Reporting to Slack](#reporting-to-slack) for the list and the two traps worth knowing before you
wire it. `./install.sh --no-slack` skips the command and its skill; no
variable set means `--dry-run` still works and a real send exits 3 rather than failing quietly.

### Updating

```bash
npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli   # CloudCLI
git -C cloudcli-kit pull && cloudcli-kit/install.sh           # the kit
```

An upgrade replaces the files the kit patches, which is the whole reason the launcher patches
on every start rather than once — restart the server and it is all back. Kit updates work the
same way: every start re-patches from the copies the package shipped, so the launcher's own
edits can change between versions without stacking up.

### Going back to upstream

Every layer is reversible without reinstalling anything:

```bash
CLOUDCLI_FRONTEND=0 ~/bin/cloudcli-start    # upstream's bundle, untouched
CLOUDCLI_STEER=0 ~/bin/cloudcli-start       # drop the steering and held-run edits
CLOUDCLI_LINKS=0 ~/bin/cloudcli-start       # drop the clickable paths and the reads for them
rm ~/.config/cloudcli/ide-theme.css         # un-link the stylesheet on the next start
```

And to remove the kit altogether: delete `~/bin/cloudcli-start`, `~/bin/cloudcli-cost` and
`~/.claude-code-ui/plugins/cost/`, then reinstall the package (or copy each
`<file>.kitorig` in `dist-server/` back over its file) and start `~/.npm-global/bin/cloudcli`
directly.

## The retired Recent tab

The tab was a plugin — one file, a shadow root, no build step — and it existed because
CloudCLI's sidebar did not show what it showed: every project's conversations in one
recency-ordered list, each marked *working* if the server had it in
`/api/providers/sessions/running`, or *your turn* if it was not running and its transcript
had been touched in the last 6 hours (`lastActivity` comes off the JSONL's mtime, which
advances while Claude writes, so a recently stopped session is the one that just asked).

The sidebar's Conversations tab is that list, and the patches below give it the rest: it is
the tab you land on, its rows carry the working and needs-an-answer dots, and each row has
the session menu the Projects list always had. So the tab was a second place to look at the
same thing, in a corner of the window, and it is gone — `git log -- index.js` if you ever
want it back.

The launcher un-seeds what its earlier floating-pill version left behind, and `install.sh`
reports a still-installed plugin directory rather than deleting it: that is a clone with a
switch beside it in Settings → Plugins, and removing either is yours to do.

## Nine small edits in the bundle

Three are things the app already almost does; one is a default worth flipping; one is a menu
that never listed what the CLI can do; one puts a number on the page that was only ever a
command away; one draws two things the app never mentioned at all:

Two more used to live here and no longer do: the **Conversations row** and its **rename/delete
refresh** landed upstream in 1.37.3 as
[#1157](https://github.com/siteboon/claudecodeui/pull/1157), so the kit stopped carrying them —
the app draws that row itself now, and patches the row in place rather than refetching.

- **Conversations, not Projects, as the sidebar's default.** The switch is `useState` that is
  never persisted, so it reset to Projects on every load.
- **The model's description in the model menu.** Every option already carries one, and the
  menu-item component already renders one when given it — the effort menu right next door
  passes exactly that prop. The model menu just never did.
- **The CLI's own commands, in the command menu.** That menu offers three things — six
  built-ins the *server* implements, the provider's skills, and whatever sits in
  `.claude/commands` — and never the commands the **CLI** implements. `/compact` above all,
  which is the one you reach for when a session grows long. Nothing was broken, only
  invisible: typing `/compact` in full and pressing Enter already worked, because a query
  matching nothing falls through to an ordinary send and the CLI reads slash commands from the
  same stream-json channel the server already talks to. So the menu was the whole gap. Five
  are listed — `/compact`, `/context`, `/usage`, `/model`, `/clear` — each checked against the
  CLI on that channel, each answered by the CLI itself with no model call. They are *inserted*
  into the composer rather than executed, which is how the menu already treats a skill: the
  app has no handler for them and needs none, since sending the line is what does the work.
  Claude sessions only; the other providers would take them for a prompt.

  Both of the app's *would I execute this?* tests have to learn the new type — the menu's,
  which is a named predicate, and the composer's, which inlines `type !== "skill"` when a typed
  line starts with a slash. Missing the second makes listing a command worse than not listing
  it: the line that used to fall through to the CLI starts matching something the app tries to
  execute, and the server refuses it for having no file behind it
  (*Command path is required for custom commands*).

  The list is short and hand-kept because a substitution cannot do better. The CLI advertises
  its whole list — 63 on this machine, skills and plugins included — in the `init` frame of
  every run, and reading *that* is the honest fix: the server drops the frame before the
  browser sees it, and a patched server module would only land on the next restart. That one
  belongs upstream.
- **Today's spend and the cycle, permanently in the sidebar footer.** The [Cost
  tab](#the-cost-tab) is the whole report; this is what is worth seeing without going to look
  for it — `today $257.68 · cycle 37.5%`, with the cap, the reset date and the team's figure in
  its tooltip — in a row of
  exactly the shape the footer already stacks, above Settings. It reads the json sidecar
  `cloudcli-cost` writes beside the report — one number, rather than a page whose markup the
  chip would then depend on — and refreshes every 60s. No key reaches the browser: the file is
  already on disk, written by something that had one.

  React state would be the obvious way to hold that number and the obvious way to get it wrong
  from a substitution: hooks must be declared unconditionally and in order, inside a component
  whose minified name is a guess away from being wrong. A `ref` callback needs none of that.
  React hands it the node on mount and `null` on unmount, so the first mount starts one
  interval for the page's lifetime — guarded, so re-mounting the sidebar cannot start a second
  — and every later render re-fills the node from what was already fetched, which is why the
  number survives a re-render instead of blinking back to a dash. With no report on disk it
  reads `today —`, and says why in its tooltip.
- **Compaction and waiting, drawn where they happen.** The browser half of [patch
  9](#compaction-said-out-loud) and [patch 10](#waiting-said-out-loud) — one edit each in the
  mapper and the row renderer, shared because the two rows are the same shape: a dot, a
  sentence, a number, a bar, a disclosure. A compaction gets the CLI's own percentage while it
  runs, and the
  summary folded behind *full summary* — the disclosure standing in for the CLI's ctrl+o.
  Two rows are folded into one on the way: the boundary and the summary that follows it are
  separate records, and a summary sitting alone (an older session, compacted before the CLI
  wrote boundaries) still gets a row of its own to fold into. A bar with a finished
  compaction after it is dropped rather than drawn, so history never shows one that will
  never stop.

  A wait is the same row read the other way: the number counts **down** to a deadline the
  server chose and the bar drains toward it, because unlike a compaction that deadline is a
  real one. Behind its disclosure is what is being waited for, one line per task, from the
  CLI's own list. Only the newest countdown survives the mapper, so history never shows a
  clock that will never stop.

  The look is not in the patch. It is `.kit-row-*` in
  [`theme/ide-theme.css`](theme/ide-theme.css), loaded after the app's own stylesheet and
  built from the app's variables — so it follows the theme with no dark-mode copy, and can be
  retuned without re-patching. The elapsed counter ticks from a `ref` callback for the same
  reason the [spend chip](#the-cost-tab) does, with one interval for the page that stops
  itself as soon as no row is left to update.
- **Enter for a newline, ⌘/Ctrl+Enter to send.** This one the app does have a setting for —
  Quick Settings (the tab on the right edge of the window) → Input Settings → *Send by
  Ctrl+Enter* — it just defaults off, so every browser starts out sending on Enter. The patch
  flips that one default and nothing else, which makes its reach precise: the preferences hook
  persists the whole object to `localStorage.uiPreferences` on its **first render**, so a
  profile that has already opened the app has `sendByCtrlEnter:false` written down, and a
  stored value wins. There it takes one flip of the toggle, once. The patch is what a *fresh*
  profile starts from — new browser, private window, another machine, cleared site storage —
  and it leaves the toggle working in both directions, which is the point of changing the
  default rather than the behaviour. Shift+Enter is a newline in either mode; it has never sent.

The bundle is **never written to**. Each start makes a patched *copy* beside it, named by the
md5 of its own contents (`assets/ide-<md5>.js`), and points `index.html` at that:

- Patching in place would not reach the browser. `/assets/` is served
  `Cache-Control: immutable` **and** the bundled service worker is cache-first there, so a
  browser that already has the entry chunk never asks again. A new name is a new cache entry,
  and `index.html` is served `no-store`, so one reload picks it up.
- Working from a pristine original makes the patch idempotent, and leaves something to fall
  back to: the copy is `node --check`ed, and on failure `index.html` is pointed back at
  upstream's own file. `CLOUDCLI_FRONTEND=0` does the same on purpose.

Each substitution must match its anchor **exactly once** — in a minified bundle there is no
way to tell the intended site from a coincidence — and the run says what it did:

```
frontend: 9/9 applied -- sidebar default, model description, ctrl+enter to send,
enter steers, cli commands, cost chip, compaction and wait rows (wait rows only from 1.37.5),
clickable paths, token chip dash
```

Nine because three of them belong to patches described below rather than here: *enter
steers* to steering, *clickable paths* to the paths patch and its server half, and *token
chip dash* to the token counter. `CLOUDCLI_STEER=0` leaves the first out, `CLOUDCLI_LINKS=0`
the second, and the count comes down with them.


Several are read from more than one anchor, and no minified name is guessed: each comes from a
site that says which is which — the row that carries the cost chip names the JSX factory, the
markdown renderer names its own plugin array, the token chip names its formatter. A name that
appears more than once is accepted only when every occurrence agrees on it, and a patch whose
names did not resolve is skipped and reported rather than applied on a guess.

## The model menu

The menu takes two patches, and only one of them is in the bundle. Making it *render* a
description is the bundle edit above; the description itself comes from a **server** module —
the option list, each entry with a label and a description — so the launcher rewrites the text
there, adding the one thing nothing on the machine knows: what a model costs.

```
Opus            Opus 5, 1M context. Best for everyday, complex tasks. $5/$25 per Mtok.
Haiku           Haiku 4.5, 200K context. Fastest for quick answers. $1/$5 per Mtok.
```

```
models: dropped fable, best; described 7
```

Prices are Anthropic's list rates per million input/output tokens; a gateway or a
subscription may bill differently, and the table in the launcher is the place to correct that.
The same pass drops options a deployment cannot serve — `CLOUDCLI_DROP_MODELS`, default
`fable best`, because with Fable gone `best` is just a second Opus that still advertises Fable
in its description. The edit is brace-matched, checked with `node --check`, and reverted
automatically if it would break syntax.

**A browser reload does not pick this one up.** It is a server module, already in node's memory,
so it lands on the next server start — which the launcher will not force while a session is
live. The two patches below are server modules too, and land the same way.

## A Stop that always stops

Stop — the button, and Esc — calls the SDK's `interrupt()`, which is not a signal but a control
request *written to the CLI's stdin*. So it is answered only while the child is alive and
reading, and a child that has wound down has nowhere to answer from: the promise never settles,
so the session is never removed, so the abort handler never returns and the client never
receives its terminal `complete`. The UI sits on *processing*, Esc does nothing, and every later
Stop wedges on the same session. Only a server restart clears it.

Upstream 1.37.2 narrowed the window — it holds stdin open for the turn, and for up to half an
hour past it when the turn left background work running — where 1.37.1 closed it at the first
`result` of every text-only turn. Narrower is not closed: a run whose child has exited, or one
too busy to read, still wedges.

So the patch gives the control request two seconds and then stops asking: it closes the
transport, which needs no cooperation from the child. This one is not gated and not optional —
it is a hang, and a transport whose child already answered is one the SDK closes next anyway.

```
[KIT] interrupt() unanswered for <session> (timed out); closing the transport
```

That line is the only sign it was needed. Stop working is what it looks like otherwise.

## Steering a turn in flight

```bash
CLOUDCLI_STEER=0 cloudcli-start     # to turn it off
```

On by default. Since 1.37.8 steering is upstream's own
([#1760](https://github.com/siteboon/claudecodeui/pull/1760)): a message steered into a running
turn is pushed onto the CLI's held stdin with priority `next`, read at the next tool call, shown
where Claude read it, and kept in the history. A turn that ends before another tool call runs it
as a follow-up turn on the same process. The kit carried all of this itself before 1.37.8 — a
queue on the parked stream, a route, and a line written into the transcript by hand — and dropped
it once upstream had it.

What upstream leaves out is the default. Upstream steers only when **Steer** is picked from the
send menu; Enter during a turn queues the message until the turn ends. The kit's browser half
makes Enter steer, by letting a plain send pass the composer's own steer test, so it travels
upstream's path all the way:

- **Queue still queues.** An explicit choice from the menu is not overridden.
- **What upstream will not steer, the kit does not either.** A slash command, or a provider that
  cannot steer, queues the way it always did.
- **Queue keeps a key.** On a Mac, Ctrl+Enter queues, beside Cmd+Enter (or Enter) steering. The
  send menu labels them that way: the send key on Steer, `⌃↵` on Queue. Elsewhere Ctrl+Enter is
  the send key, so Queue stays a menu choice there.
- **An escape hatch per tab.** `__cloudcliSteer = false` in the console puts Enter back on
  upstream's queue, and the menu back on upstream's labels, with no reload.

`launcher/steer-keys-check.mjs <patched ide-*.js>` evaluates the steer test, the key tag and both
menu labels straight out of the served bundle.

The rest of patch 5 is the other use of the same pipe. A message can land when the turn is over
but the process is still held for its background work. That is not a steer — the run is idle, not
mid-turn — and upstream starts a new run for it, which kills the work being waited on. The kit
pushes it into the same parked stdin instead; [see patch 10](#waiting-said-out-loud).

```
frontend: ... enter steers, steer menu keys ...
chat: applied ... steering channel, steering pusher, steering export, waiting resume,
steering passthrough, waiting route
```

Every one of those edits is **reversed** by `CLOUDCLI_STEER=0`, back to byte-identical with what
upstream shipped, so turning it off is a restart, not a reinstall.

## Compaction, said out loud

Compaction is the one thing the CLI does that CloudCLI never mentions. The normalizer knows
deltas, text, thinking, tool calls and tool results, and returns nothing at all for a `system`
event — so both records that describe a compaction are dropped on the floor, and the only trace
left in the conversation is the summary itself: a 24 KB assistant bubble, arriving with nothing
in front of it to say what it is or where it came from.

Two records, one row. The status the CLI sends when it starts compacting becomes a row that says
so, with a bar and a percentage; the boundary it sends when it is done becomes a row with the numbers — and the
numbers are worth having, because a compaction is the most expensive thing a long session does
without being asked:

```
Compacted · auto · 725k → 18k tokens · 2m 56s        ▸ full summary
```

`trigger` says whether you asked for it or the window did. Everything the row shows is in the
message's `content`, so an unpatched bundle renders it as the sentence it is; the `compact`
field beside it is only how the browser half draws it.

The field survives the trip because the server's own `createNormalizedMessage` spreads what it
is given, and 1.37.3's row mapper is where it would be lost — it builds each row from an
explicit list of fields. So the browser half anchors on that mapper's second loop, from its
header to the `switch`, and carries **everything upstream does inside it through untouched**:
the tool-result lookup, the subagent map and the projection cache are the matched text, replayed
verbatim. The patch adds two fields to the row template and one branch before the switch. A row
that branch pushes never reaches the projection cache, so it is rebuilt on every render — which
is what keeps a live countdown honest.

That loop grew a cache and a subagent map in #1206 and will grow again, which is why the anchor
stops at the switch rather than restating the loop. `launcher/rows-check.mjs` lifts the patched
loop out of the shipped bundle and runs it — real compaction rows read out of a real transcript
by the patched server module, plus the ordering rules by hand:

```
$ node launcher/rows-check.mjs <patched ide-*.js> <package dir> <transcript.jsonl>
real transcript: 19 compact rows carried through, 6206 rows total
all checks passed
``` The
metadata is spelled `compact_metadata` in the live stream and `compactMetadata` in the
transcript, so both are read — one branch serves the live turn and the history refetch that
replaces it, because upstream normalizes both through the same function.

The percentage is an estimate, and it is the CLI's estimate. Nothing in the stream reports real
progress: the CLI is told that compaction started and, much later, what it cost — exactly what
CloudCLI is told. So the number under its spinner is a curve over elapsed time,
`min(95, round((1 - e^(-t/90)) * 100))`, and that is what fills the bar here, lifted formula and
all out of the CLI binary. It eases toward a ceiling of 95% it never passes, so a compaction that
runs long never reads as finished, and the elapsed counter runs beside it as the one reading that
is not a guess:

```
● Compacting conversation…                                    2m 56s
  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬░░░░  86%
```

Copying the curve rather than inventing one is the whole point: the same compaction reads the
same in both windows. One 1-second interval drives every row on the page, and both numbers and
the width come from the row's own timestamp — so a re-render, or a second tab opened halfway
through, shows the same figures — and it stops itself as soon as no row is left to update.

Not gated on `CLOUDCLI_STEER`, and nothing to turn off — it adds a line to the transcript's own
account of itself and takes nothing away. Like the patches above it, the server half lands on
the next server start:

```
sessions: applied compaction, history token counter
```

## Waiting, said out loud

```bash
CLOUDCLI_STEER=0 cloudcli-start     # leaves the rows and the ceiling, drops the resume
```

A turn that ends with background work still running is the one case where CloudCLI shows a
finished turn and means *still waiting*. Upstream does the hard part: at the turn's `result` it
holds the CLI's stdin open — up to `BG_WAIT_CEILING_MS`, thirty minutes — precisely so a
monitor or a background shell can finish and push a follow-up turn. But the client is told
`complete` when that first `result` lands, and **nothing** is sent when the hold begins, when it
runs out, or when the work reports back. A session waiting on a test looks exactly like a
session that stopped.

It is not a rare corner. In one long-running session here — eight days, 10,845 records — the
agent handed work off to the background 46 times and **14 of those handoffs died silently**,
each one ending the same way: a `Monitor` or a backgrounded `Bash`, a last assistant line, then
a gap of 0 to 187 minutes, then a human typing *continue* and getting

> No completion record was found for this background shell command from the previous session. It
> may have been stopped (via the UI, Monitor timeout, or agent teardown — these leave no
> transcript marker)…

Three things were wrong, so patch 10 is three things.

**The wait is drawn.** The hold, the report-back, and the expiry each become an ordinary
assistant row, so the transcript says what the session is doing. Since the agent map, the two
live rows (what is running, and the countdown) are drawn by its pill instead, and the browser
drops them; the server still sends them, so an unpatched bundle reads them as sentences:

```
● Running in the background · errors in deploy.log                        3m 12s
  ▸ what is running

● Waiting on 1 background task · up to 42m                          41m 12s left
  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬  ▸ what it is waiting for

● Background work reported back after 4m 12s
● Background work never reported back · waited 42m
```

The countdown and the draining bar come from the deadline the server actually chose, and behind
the disclosure is the CLI's own task list — `local_bash · run the suite` — so the row names what
it is waiting for rather than just that it waits. Everything it says is in the message's
`content`, so an unpatched bundle reads it as the sentence it is. These rows are live only: they
are CloudCLI's account of its own hold, not records in the CLI's transcript, so a reload after
the fact shows the transcript's version of events (the CLI's task notifications) rather than
these.

The first of those rows answers a different question from the rest: not *is this session still
waiting* but **what has it got running right now**. The CLI keeps that list itself and sends it
on every change — it is how the hold row knows what to name — but the kit only ever spoke it at
the hold, so while a turn was still working you had the tool call that armed each piece of work
and nothing that said which were still outstanding. Now a growing list says so, with an elapsed
clock and no bar, because at that point there is no deadline to drain towards: the ceiling is
chosen when the turn ends and the hold begins. Only the newest of these rows survives in the
view — the browser half drops the ones a later wait row has overtaken — so it reads as the
current state rather than as a pile of events, and the hold, the report-back or the expiry
replaces it in turn.

**The wait lasts as long as the work said it needs.** Thirty minutes is upstream's figure for
work that never reports; it is not a figure the *tools* agree with. The same session armed
monitors for 25, 30, 40 and 50 minutes — and a silent 50-minute monitor inside a 30-minute hold
cannot report before its container is torn down. The kit reads what each turn armed (a
`Monitor`'s `timeout_ms`, or the outer bound for a `persistent: true` one) and stretches that
run's hold to it plus two minutes, bounded at an hour, and hands the CLI the same bound so the
server's per-run figure is always the one that decides. The timer still measures *silence*, so a
chatty monitor is never cut off at all.

**Your next message goes into the same process.** This is the part that was destroying work.
The registry marks a run `completed` when that first `complete` passes through it, so a message
typed during the hold was not steering — it started a *new* run, and a new run supersedes the
held one: `addSession` interrupts it and releases its stdin, and the CLI takes every background
shell and monitor it was tracking down with it. Prodding a waiting session was the thing that
guaranteed the answer *no completion record*.

So the send path asks first. If the session has a run whose turn is over but whose process is
still held, the message is pushed into that same parked stdin, and the turn it starts belongs to
the new run — the loop swaps which writer it reports to, owes that run a `complete`, and the
countdown row is replaced by

```
● Continued in the same process · 1 task still running
```

What the CLI does with a frame pushed into a parked stream is not inferred. A probe against
2.1.235 armed a background shell, waited for the `result`, then pushed a second turn: the CLI ran
it as an ordinary turn, **wrote it into its own transcript**, and the shell
armed by the turn before it survived and reported back afterwards, in a third turn. Three turns,
one process, nothing lost.

The resume pushes through the pusher patch 5 records, so it is gated with steering, and the rows
and the ceiling are not: `CLOUDCLI_STEER=0` leaves a session that still says what it is waiting for
and still waits long enough, and goes back to superseding the process when you speak.

```
chat: applied stop always stops, waiting ceiling, waiting env, waiting state, waiting expiry,
waiting tasks, waiting hold, ... steering channel, steering pusher, steering export,
waiting resume, steering passthrough, waiting route
[KIT] <session> took a message into its held run (8 chars)
```

Two notes on what a resumed turn is not. It carries text only — a message with attachments still
starts a fresh run, because the parked stream takes frames rather than uploads — and it runs with
the model and effort its process was started with, so a model changed in the composer applies to
the next *new* run, exactly as with a mid-turn steer.

## A path in the chat, clickable

```bash
CLOUDCLI_LINKS=0 cloudcli-start     # to turn it off, both halves
```

An agent hands you paths constantly: the file it changed, the line it means, the report it
wrote for you to read. Claude Code is asked to write them as `file:line` precisely because a
terminal and an IDE both make that a link you can follow. In CloudCLI it was text — select it,
copy it, go find it yourself.

The renderer was most of the way there. A markdown **link** whose target looks like a file
already opens that file in the editor panel: it checks the href, then the link text, and hands
either to the app's own `openFileInEditor`, which resolves it against the project's own file
list before opening. What it never sees is a path that was not written as a link — which is
every path an agent actually writes.

So the browser half adds no handler, no route and no component. One rehype plugin, running
after the markdown tree is built, hands upstream's own `<a>` handler the shape it already
knows:

- path-looking **text** becomes an anchor;
- an inline **`code`** span whose whole content is a path is wrapped in one, keeping the code
  element as the anchor's child — so it still renders as the chip it was, with one class added
  for the stylesheet to find.

The click, the project-relative resolution and the editor panel are all upstream's.

What counts as a path is deliberately asymmetric, because the two forms carry different intent.
In prose: an absolute path, a `~/` or `./` one, a relative one with a file extension, a bare
filename whose extension is one of a listed set, or anything with a `:line` suffix. In
backticks, which is someone naming a file on purpose: any path with a slash, plus that same set
of bare filenames. So `and/or`, `24/7` and `TCP/IP` stay words, `Math.min` and `Service.Run`
stay identifiers, `2.1.235` stays a version, `api.anthropic` stays a hostname, `Node.js` stays
a runtime, and mime types are excluded by name. Existing links and KaTeX are left alone, and so
are fenced code blocks — not out of caution but because that component joins its children into
one string for the copy button and the highlighter, so an element inserted among them would
break both. A fenced block is something you copy, not something you click.

Measured against 400 assistant messages from real transcripts on this machine: 62% of every
path-shaped string outside a code block becomes a link, and what is left is almost entirely
not paths — `0/0` and `271/487/283/425` from a test summary, `12/29` from a checklist,
`-c/--commit` from a usage line, `Math.min` and `chat.send` from prose about code. Which is the
trade being made on purpose: a missed path costs a copy-paste, an over-eager one costs a pane
that says the file is not there.

It still guesses, and a guess is cheap in one direction only: `/api/file-tree/projects` in a
sentence about routes becomes a link that opens a pane saying the file is not there. That is
the whole cost, and it is why a chip stays a chip — the stylesheet gives a path in backticks
the cursor and an underline on hover rather than a second colour, so a sentence full of file
names does not turn blue.

### The read behind it

A link is worth nothing if the read behind it is refused, and one of them was. The file-tree
API confines every path to the project root, so the report an agent wrote into `/tmp` came back
`403 Path must be under project root` — the reported case, and the reason this patch has a
server half at all.

One function gets a fallback, and only for reads: an **absolute** path that resolves outside
the project root is read anyway. A relative path stays relative to the project, and every
write, rename, delete and upload goes through upstream's check untouched — so the project root
remains the only place this server will *change* anything. What it refuses are the two ways a
read can hurt the server itself: `/proc`, `/sys` and `/dev`, where a file reports a size it
does not have and a read can never end, and anything over 16 MB, which is not a thing to hand
a browser as text. The blob route that previews an image or a PDF gets the same fallback and no
size cap, because it streams.

The bound that matters here is the one on the process, not the one on the person: the same
logged-in session can already run `cat` in the Shell tab, so this hands the UI no reach it did
not have — which is also why it is worth being deliberate about, and why it is one flag. On a
deployment where that reasoning does not hold, `CLOUDCLI_LINKS=0` puts the file back
byte-identical with what upstream shipped and leaves the links unmade.

One consequence worth knowing: a file outside the project opens, but does not save. The editor
still offers its Save button and the server still refuses it, with the message above.

**Since 1.37.4 upstream reads outside the project itself.** Its reader takes an absolute path
under the workspace root (your home directory by default), `/tmp`, the temp directory or
`~/.claude/projects`. That is narrower than the kit's fallback, so the fallback is not carried
forward. What upstream's reader misses is `~`. `path.isAbsolute('~/x')` is false, so
`~/notes/review.md` was joined onto the project root and came back
`File not found`. On those versions the patch is a single edit: a leading `~` becomes the home
directory before upstream's own checks run. Writes are untouched; a `~/` path there is still a
folder named `~` inside the project. `launcher/file-read-check.mjs <package dir>` reads a `~/`
path through the installed service and checks that a write to the same file is still refused.

```
file reads: upstream reader, ~ expanded
```

```
frontend: 11/11 applied -- ..., clickable paths
file reads: applied
```

Like every server-side patch, this one lands on the next server start; the browser half is live
on the next reload.

## The token counter, and the three ways it read wrong

The number beside the composer had three ways to be wrong, and two of them said `0`
for a session holding half a million tokens.

**A message the CLI wrote itself.** The counter is republished from every message
carrying a usage object. The CLI writes some of those itself — model `<synthetic>`,
one for the interrupt notice, one for an API error, one for the usage-limit line —
and each carries a usage object with zeros in every field. Upstream published it
like any other, so pressing Stop zeroed the counter until the next real turn.
Counted over every transcript on this machine: **54 of 18,200 usage-bearing records**
would push a number under 5,000 into it, and all 54 are that one shape — the lowest
real reading in the corpus is 42,535, so the floor is not a matter of judgement.

**Two frames, and neither one is a context reading.** This is the `2 tokens` seen while a
turn is thinking. A five-call turn, captured on this deployment:

```
assistant  keys=[input_tokens, output_tokens]                                 ->   5,473
assistant  keys=[input_tokens, output_tokens]                                 ->   5,473
assistant  keys=[input_tokens, output_tokens]                                 ->       2
assistant  keys=[input_tokens, output_tokens]                                 ->       2
assistant  keys=[input_tokens, output_tokens]                                 ->       2
result     input=5479 cache_creation=39270 cache_read=111775 output=312       -> 156,836
           iterations: 0                    modelUsage.contextWindow: 1000000
```

The mid-turn frames carry `input_tokens` and `output_tokens` and *nothing else* — no
`cache_creation_input_tokens`, no `cache_read_input_tokens` — so what they report is the
**uncached remainder**, two or three tokens once the cache is warm, with the output not counted
yet. And the `result` is not the corrected version of them: it is a **sum over every call in
the turn**. That 156,836 is a conversation that ended on nearer 45,000 — the count of calls,
not the size of the context. Publishing either is a wrong number, in opposite directions, and
the second one is the one this kit published for a while and called complete.

One rule, then, and it is about shape rather than size: **a reading has to be a complete
per-call account.** No input at all is a message the CLI wrote itself. No cache fields at all
is a frame that has counted only part of its input. Every one of the 18,091 usage records in
the CLI's own transcripts carries all four fields, so their absence is the signal.

The aggregate is not discarded so much as unpacked: `usage.iterations` holds the per-call
figures it was summed from, and the newest `message` entry there — past the `compaction` and
`advisor_message` sub-inferences, whose usage is their own call's — *is* a per-call account.
Where that array is populated it is the live reading. Where it is empty, which is this stack on
both captured turns, nothing is published at all and the counter keeps its last complete
figure, which the transcript supplies through the history refresh below. That shape is
[thevinchi's, from claudecodeui#1125](https://github.com/siteboon/claudecodeui/pull/1125),
reached from the aggregate's side; the cache-field test is what that approach needs on a stack
whose per-call frames arrive partial, and is [issue
#1208](https://github.com/siteboon/claudecodeui/issues/1208).

**No reading, and something worse than none.** The chip renders unconditionally and
computes its number as `used || input + output`, so given nothing it prints `0 tokens`;
upstream's own formatter maps anything `<= 0` to `"0"`. That accounts for the gap between
switching to a session and its numbers arriving — but not for a counter that drops to zero
*after every completed turn*, which is [upstream issue
#1182](https://github.com/siteboon/claudecodeui/issues/1182): the frontend's session slot is
initialised with `tokenUsage: null`, and all three consumers gate on `!== undefined`, so every
history refresh writes that `null` straight over a live reading. A Claude session's history
carried no usage of its own to displace it with, where the Codex provider's already does.

Two halves here, and neither is the whole fix. The server sends a reading with the history:
`fetchHistory` has just read the whole transcript, and the last usage recorded there is
precisely what the live counter last showed, so it goes out on the same `tokenUsage` field Codex
uses, which the sessions service spreads through and the frontend store already carries — no new
route, no new state. That turns the clobber into a write of the right number. And the chip gets
an *unknown* state: a dash, not a zero, for the moment before any of it has arrived. The button
stays where it is and still opens the token dialog; it just stops asserting a number it does not
have.

What this does **not** claim is the cold open. Upstream already serves that: the frontend
fetches `GET /api/providers/sessions/:id/token-usage` on every session change, and
`readClaudeTokenUsage` scans the transcript backwards exactly as this does. Measured against it
over all 21 transcripts here, the two agree on 19 and neither finds a reading in the other 2.
The one thing that reader can still get wrong is the shape above: it breaks at the last
assistant record carrying a usage object, and a `<synthetic>` record carries one full of zeros.

While reading all this, the window being measured against was `CONTEXT_WINDOW`, whose default
is 160,000 — so a 1M-context model spent every long session measured against a sixth of its
window. The kit used to lift the real number out of `modelUsage`, where the CLI reports one
entry per model with a `contextWindow` on each. On 1.37.3 that pickup is gone: the budget is
built in `buildTokenBudget`, which is handed a usage payload and never sees the message the
`modelUsage` sits on, so re-adding it would mean threading the message through a function that
deliberately takes none. The window comes from `CONTEXT_WINDOW` again — set it per deployment
(`Environment=CONTEXT_WINDOW=1000000` in the unit here). The cost of that is honest to state: a
session switched to a smaller model reads against the configured number rather than its own.

**What 1.37.3 does itself, and this no longer patches.** Upstream now reads the per-call
assistant frame rather than the turn-summed `result`, skips subagent traffic and the
`<synthetic>` all-zero rows, and hands a reading back with each page of history
(`summarizeClaudeTokenUsage`, which skips sidechains and zero rows exactly as the kit's own
reader did). Six of this patch's members and the whole history-counter patch went with it.

**What is left is one guard.** Upstream still publishes a *partial* account: a frame whose cache
fields are absent, whose `input_tokens` is therefore only the uncached remainder — 2 against a
warm cache — which is how the badge lands on single digits and stays there. The kit requires
both cache halves to be reported (presence, not value: a cold first request reports both as
zero) and a prompt above zero, and publishes nothing otherwise, so the last complete reading
stands. That is
[claudecodeui#1288](https://github.com/siteboon/claudecodeui/pull/1288), open upstream; when it
lands, this member follows the six.

```
frontend: 9/9 applied -- ..., clickable paths, token chip dash
chat: applied ..., token counter guard, token counter fallback, ...
sessions: applied compaction
```

Neither half is gated on a flag: together they remove wrong numbers and add none. The browser
half lands on the next reload, the server half on the next restart.

**After a compaction.** The compaction row said `724k → 18k` while the chip went on showing
724k, until the next call finished. A compaction replaces the context, and nothing the counter
read said so: it republishes only from a complete per-call assistant frame, and the one call a
compaction makes — the summary — is its own sub-inference and rightly skipped. The history
reader had the same gap on the way back in, walking backwards past the boundary to the call
before it. Measured on a real transcript cut at its boundaries:

```
pre 724871 -> post 18189    reader said 723775, now 18189
pre 168680 -> post 10983    reader said 168222, now 10983
pre 166939 -> post 16109    reader said 166299, now 16109
```

The boundary carries the new size itself — `compact_metadata.post_tokens` on the stream,
`compactMetadata.postTokens` in the transcript — so both halves read it: live, the boundary
event is published as a reading; on reload, a boundary met before any usage is newer than all of
it. The live half also counts it as the turn's reading, which matters for a turn that is *only*
a compaction (`/compact`): with no assistant frame the counter falls back to the `result`'s bill,
which sums the summarising call. `node launcher/compaction-counter-check.mjs` runs both halves
as installed.

## Compaction — landed upstream, and this stands down for it

[claudecodeui#1295](https://github.com/siteboon/claudecodeui/pull/1295) merged the
compaction row: the provider emits it, the client folds the summary into it, and the three
rows one compaction produces are reconciled in whichever order they arrive. That is this
kit's patch, ported into upstream's shapes (`CompactionInfo`, i18n keys, its own row idiom).

1.37.3 predates the merge, so both halves still apply here. The release that carries it
would draw a row of its own beside the kit's, so each half now checks for upstream's marker
first and reports itself gone instead:

```
MISSING: compaction and wait rows (upstream draws compaction now; the kit rows would double it)
MISSING: compaction (upstream emits the row now)
```

On 1.37.4 and 1.37.5 the wait rows went out with the compaction rows, because the two were
one patch. That was a loss, not a trade: upstream's activity indicator and its background-tasks
strip say *that* work is running, but not the hold's countdown, its ceiling, or the record of
how each wait ended, and without the browser half the server's wait rows arrived as bare
sentences ("Waiting on 1 background task · up to 30m"). So the wait half is now a patch of its
own: it goes in ahead of upstream's compaction folder in the same loop, with the same
overtaking rule, and draws the same row. `rows-check` exercises it on the served bundle. [#1296](https://github.com/siteboon/claudecodeui/pull/1296)
proposed keeping that and was closed — most of it landed upstream by better means, including
a task tracker that gets the foreground-`Agent` case right where the kit's rule did not.

## A plugin's skills, when it also ships commands — landed upstream

A plugin may ship `commands/`, `skills/`, or both, and the CLI reads both. The server read
whichever it found first, and its commands reader takes `.md` only — so a plugin whose commands
are in another agent's format lost both halves at once, contributing nothing to the command menu
with no error to say why (`ponytail`, six `commands/*.toml` and six real skills, was exactly
that). Dropping one `continue` fixed it.

That is in 1.37.3 as [#1274](https://github.com/siteboon/claudecodeui/pull/1274), so the kit no
longer patches it. Kept here as the reason the launcher's report is one line shorter than it was.

## Worktrees, under the repository they belong to

```bash
CLOUDCLI_WORKTREES=0 cloudcli-start     # one project per worktree, as upstream builds it
```

A worktree is a checkout of the same repository, so a project per worktree splits one piece of
work across rows that cannot see each other — six of them here for `acme-server` alone.
The projects list folds every checkout into the repository's own row and reads their sessions
as one list, newest first, with the worktree named on each row:

```
▾ acme-server
    ● fix the flaky test     .wt-1      2m
    ● cache size probe       .storage   1h
    ● tidy the teardown                 3h
```

Discovery is git's rather than a registry of ours — `rev-parse --git-common-dir` says which
repository a path belongs to, `worktree list --porcelain` says what else belongs to it — so a
tree made with a plain `git worktree add` is tracked with no project added for it. Both calls
fork, so the answer is cached for 30 seconds; the sidebar asks on every refresh. "Load more"
reads the same union, or page two falls back to the main checkout and repeats it.

**A worktree that was deleted** keeps its sessions attributed, which took some looking. Git is
no help: `worktree list` no longer names it. Nor is the transcript, which records `cwd` (the
vanished path, nothing new) and `gitBranch` — and that branch is usually deleted with the
worktree, as `storage/drop-unused-index` was here, present in no repository any
more. What survives is the path and the convention that made it, so an orphan is attributed to
the longest repository path it extends, with a separator required after it (`acme-common`
does not claim `acme-commonwealth`). That is an inference from naming rather than evidence,
so it applies **only to paths that no longer exist**: nothing live is ever reclassified, and a
path on another machine — `/Users/…/acme-server` — is left alone rather than merged into
the local repository's row.

**Which checkout a new session runs in** is then a question the row can no longer answer, so
the panel that asks the rest of it does: a new conversation opens with the provider/model card
at the top of the transcript, and the select sits directly under that card, above the
*ready with …* line. That panel exists only until the first message, so nothing has to gate the
select — it disappears with the panel, which is right: an existing session already runs
somewhere and a select cannot move it. Choosing one sets `cwd` on the next send, which is
all the server needs — `projectPath` for a session comes from the transcript's own `cwd`
(`claude-session-synchronizer.provider.ts`), so a session started in `.wt-2` records itself
there and comes back badged like every other worktree session. A repository with one checkout
shows no select at all.

Each option names the checkout and **the branch it has out**, which is what tells two of them
apart when the directory names do not:

```
worktree [ main · release/2.x ⌄ ]
           ┌──────────┬────────────────────────┐
           │ main     │ release/2.x            │
           │ .signing │ feat/faster-signing    │
           │ .storage │ design/storage         │
           │ .wt-2    │ detached               │
           └──────────┴────────────────────────┘
```

`git worktree list --porcelain` reports the branch in the same call that reports the paths, so
this costs a few lines of parsing and no extra process; `detached` is reported as such. A
**removed worktree is not offered**: its sessions stay folded under the repository, but nothing
can be started in a directory that is gone, so the list holds only checkouts still on disk.

The list is **re-read every time it opens**. It travels with the projects list, which the page
otherwise fetches once and then only on a reconnect, so a worktree added or removed after the
page loaded used to need a browser reload. Opening the picker now runs upstream's silent
projects refresh, the open project takes the fresh list (upstream folds a fresh row into the
selected one field by field, and the checkouts were not one of its fields), and the server's
cache of `git worktree list` lasts 3 seconds rather than 30.

The columns are **laid out, not spelled out**, and that took two false starts worth recording. A
native `<select>` has nothing but option text to work with, so the first attempt padded each label
to the widest one with non-breaking spaces and drew a bar between the columns — which aligns only
in a monospace face. `font-mono` on the select styles the closed control and nothing else: the open
list is the browser's own widget. Setting the face inline on every `<option>` did not reach it
either, which is the platform's answer and not a bug to keep working around.

So the list is ordinary elements — `<details>` for the open/closed state, one non-shrinking span
per column, a `border-l` divider on the second — and the columns line up in whatever font the
browser chooses, monospace or not. With one catch that cost a third attempt: **Tailwind compiles
only the classes upstream's own source mentions**, so `min-w-[10rem]`, `max-h-72`, `list-none` and
even `text-[12px]` are no-ops in the shipped CSS. A patch can use the classes that are already
there and must put anything else in an inline style. The check now reads the shipped stylesheet and
fails on any class in the picker that is not in it. No React state: the choice already lives in localStorage and on
the global the send reads, so the click writes the summary text, shuts the disclosure, and that is
the whole widget. One document listener closes it when you click elsewhere, which `<details>` does
not do by itself.

The list travels with the project row rather than being fetched, because the client cannot
reach `/api/worktrees` without the app's own auth helper — and it includes worktrees that were
never registered as projects, which is how `.parser`, `.metrics` and `/tmp/baseline`
appear here without anyone adding them.

**The live path coalesces too.** `session_upserted` named the session's *own* project, so the
first message of a session in a worktree made the sidebar grow a row for that worktree — which
the next refresh took away again, since the coalesced list does not contain it. The broadcast
now names the repository and carries the worktree label, so the row appears in the right place,
badged, without waiting for a reload. Both halves share one grouping index rather than forking
git twice.

That index is cached for 3 seconds, and **a cache is only as good as the rows it was built
from**. The first session in a fresh worktree adds that checkout's project row moments after the
picker's refresh built the index. An index without the row placed the new session nowhere, so it
was announced unbadged against a row of its own, and the badge only appeared after a reload. The
cache now answers only for the project rows it was built from, and a new row rebuilds it.

**The header follows the same update.** The title above the transcript, and the checkout named
under it, are read from a copy of the sidebar row taken when the session was opened. Upstream
updates that copy only when the provider id changes, so a new session's title reached the
sidebar and not the header until a reload. Patch 20 carries the title and worktree of the open
session's `session_upserted` into the header, and only when one of them changed: the chat replays
its search jump on every new copy. `launcher/header-sync-check.mjs` runs that statement out of
the served bundle.

`launcher/worktree-check.mjs` runs the patched service against a real temporary repository with
real worktrees, one of them removed properly mid-test, plus a lookalike directory and a
foreign-root path that must both stay separate.

The **Conversations tab and deep links** have to agree with the fold as well. Their feed named a
session's project from its own path, so a worktree session arrived with the id of a project the
fold had hidden. The click found no such project, and upstream's fallback selected a bare
`{id}` under whatever project was open. The header then read "New Session" and showed the main
checkout, while the sidebar row, drawn from the folded list, was right. The feed, the archived
list and the session details now carry the repository's project **id** (patch 23), while the
name and path stay the checkout's own, so the row still says `repo.wt-1`. And
**everything in the workspace** runs in the session's own checkout: the header, Files, the
editor, Shell and Source Control used to be handed the open project, the repository, so git
status showed the main checkout's branch and opening a file the tree listed from the worktree
failed with "Path must be under project root". Each checkout in the folded row now carries
its own project id, and the workspace swaps it in once, at the top, when the open session
lives in a worktree; the header then names `repo.wt-1`. The live update that follows a
session opening carries a bare project with no checkout list, and folding it into the open one
used to drop the list. The swap then found no worktree and the header fell back to `repo`
about a second later. Only a row that carries the list replaces it now.
`launcher/session-checkout-check.mjs` checks both: nothing downstream still reads the
repository, and a bare update keeps the checkouts. The click also falls
back to the project whose sessions hold the id, so a row the feed got wrong still opens with its
title and worktree badge. Only what is *shown* was wrong: a resumed session already ran in its
own worktree, because the server takes the directory from the session row (patch 22).
`launcher/conversation-click-check.mjs` runs the patched handler out of the served bundle.

## The directory a transcript belongs to

```bash
CLOUDCLI_SESSION_CWD=0 cloudcli-start   # first line wins, as upstream builds it
```

A session's project comes from the **first** `cwd` in its transcript, which is the wrong end of
the file. A transcript can carry history in from somewhere else — a session resumed from another
machine keeps those early lines — and then the session is filed under a path that does not exist
on this host. One session here opened with 4,000 lines naming `/Users/<me>/workspace/…` before
the first local line, and appeared under a `acme-server` project of its own instead of
the repository it was actually running in.

The transcript's own directory is the reliable answer: Claude names it after the cwd, with every
character that is not a letter or digit turned into `-`. That encoding cannot be decoded — `-`
could have been `/` or `.` — but a candidate *can* be encoded and compared, so the patch takes
the first `cwd` in the file that encodes to the directory's name and keeps the old behaviour when
none does. The file is only read when the first line already disagrees, which is almost never.

A project row left empty by the correction stays in the list until you delete it in the UI; the
kit does not write to `auth.db`.

`launcher/session-cwd-check.mjs` drives the patched synchronizer over transcripts built for it:
carried-in history first, an ordinary transcript that must not be re-read, a dotted worktree path
recovered with its dot intact, a directory matching nothing that must keep the first `cwd`, and a
transcript with no `cwd` at all, which is not a session.

## A session's title, the one the CLI writes

A session started in the app is named from the first four words of its first message. The CLI
names it better: it writes an `ai-title` line into the transcript, and re-writes it as the
conversation moves on. That is the title the VS Code extension shows. Upstream reads `ai-title`,
but only for a session that has no name yet, and an app-created session always has one: the
placeholder. So the AI title never reached the sidebar.

Now a name the app **generated** gives way to the transcript's title, and follows it when the CLI
re-titles the session. A name someone **typed** never does: a rename in the UI is stored in the
database and nowhere in the transcript, so the transcript has no say over it. "Generated" is told
apart without a column of its own. It is the name the app would build from this session's first
prompt, or the title the synchronizer itself set last time. A `/rename` in the CLI outranks the AI
title, as upstream ranks them. Only the end of the transcript is read (256 KB), since the newest
title is there and a long transcript is rewritten on every turn.

Sessions renamed by hand before this landed keep their names. It applies from the next
transcript write of each session, so an old session whose name is still its placeholder picks up
its title the next time it is used. `launcher/session-title-check.mjs` drives the patched
synchronizer over seven transcripts: a placeholder replaced, then re-titled, a typed name kept, a
UI rename after titling kept, a CLI `/rename`, no title yet, and a first prompt with an image.

## Autonomous sessions, which survive the server

```bash
cloudcli-autonomous <session-id> --until 'monday 09:00' [--cost 50]
cloudcli-autonomous --list
cloudcli-autonomous --stop <session-id>
CLOUDCLI_AUTONOMY=0 cloudcli-start          # no loop, no route, no chip
```

Claude's own CLI picks a session back up where it left off. CloudCLI does not: a run lives in
memory, so a crash, an upgrade or one of this launcher's own restarts ends the work and nothing
says so. A session left to run over a weekend can be idle by Friday evening, and you find out on
Monday.

**Autonomous mode is per session.** Click the clock on a session's row — faint on every row, solid
on an armed one. Both sidebar tabs have it: Projects and Conversations render *different* rows (the
worktree badge's two-site edit covers only the first), so the chip is two patches. The row is the
one place the session id was already in scope without threading a prop through three components.

The dialog that opens asks three things. **When you are back** (a date picker). **What permissions
the turns run with** — `auto`, which is what this deployment defaults to and the only mode that
suits being away: the SDK resolves each call itself and never asks the browser
(`claude-runtime.provider.js:1033`). The alternatives are spelled out next to it, including what
"ask, exactly as now" means when nobody is there to answer — the request is denied 55 seconds later
and the session stops. It is a question rather than an inheritance because Claude keeps no
per-session mode anywhere the browser can read; an earlier version of this guessed at a
`localStorage` key that does not exist, and inherited nothing. And **the exact turn that will be
sent**, in a read-only box that updates as you change the date. It is not a copy of the prompt: the
server hands over `kitAutNudge`'s own output through a route built for it, so what you read cannot
drift from what the loop sends. Then say when you are back, and from then on the loop keeps that session moving: every pass, an armed
session that is not already running gets a turn asking it to continue. Recovering a killed run is
the same act from the other direction — the transcript is the state, so nothing has to be
remembered about what the dead process was doing.

The turn tells the agent what it is working under: the user is away until the stated time and will
not answer, decide the things you would have asked and say which way you decided, check the disk
before redoing anything that writes (your last tool call may have been cut off mid-flight), and
end with **`KIT-DONE`** when the work is finished or **`KIT-BLOCKED`** when it genuinely cannot go
on. Either sentinel disarms the session, as does a session that no longer exists.

**Slack is for information, not for turns.** The nudge says so in as many words — a milestone, a
decision made on the user's behalf, something broken, the work finished — and explicitly rules out
reporting that it was nudged, started, or is still working. How often to report is then the agent's
judgement, which is the right place for it.

What the *kit* posts is deterministic and therefore rationed: **one heartbeat a day per session** —
turns run, and cycle spend since arming — because that is all a loop can state as fact, and a
minute-by-minute version of it is noise. The clock starts at arming, so the first line lands a day
in rather than a minute in. The one report that ignores the ration is the last one: a session
stopping (done, blocked, over budget, gone) is news whenever it happens, and it carries the same two
numbers.

**Two guards, because nothing else bounds an unattended loop.** Never more than one nudge a minute
per session, and a spend ceiling read from the Cost report's own json sidecar. The ceiling measures
the key's whole cycle rather than this session alone, which is the honest reading of "what has this
weekend cost" and the only figure that exists — a per-session number would have to come from
somewhere the proxy does not publish.

**A turn nobody is watching still has to be allowed to run.** A nudge reaches the runtime the way a
typed message does, and the runtime approves a tool call without asking in exactly two cases: the
permission mode says so, or the call matches the tool allow-list. Everything else opens a prompt in
the browser and, after 55 seconds with no answer, is denied with *Permission request timed out* —
which is what an away user's session looks like by construction. So both halves travel with the
nudge. The **mode** is read at arming time from the session row, because it lives in the browser and
nowhere else (`localStorage`, keyed by the session id); a session sitting in Auto Mode goes on
running in Auto Mode, where the classifier decides per call and no human is needed. The
**allow-list** is a user preference, so the loop reads it fresh from the database on every nudge —
an entry added while the user is away applies to the next turn. Arming from the CLI cannot see the
browser's mode, so `cloudcli-autonomous` without `--permission` leaves the turns on `default`, which
asks; that is what `--permission auto` is for.

**Permissions are the thing that decides whether any of this works.** CloudCLI installs its own
`canUseTool`, so the CLI's own permission settings do not apply to a run the app drives: a tool is
allowed without asking only in `auto`/`bypassPermissions`, or when the call matches the allow-list
in the `claudePermissions` preference. Anything else is asked, and an unanswered request is denied
after 55 seconds. The loop therefore sends the user's own tool settings with every nudge — the
composer sends them per message and the server keeps no copy, so a turn started here would
otherwise run with an empty allow-list — and a turn that ends on `Permission request timed out`
disarms the session as blocked instead of nudging into a wall for the rest of the weekend.

**What it does not do.** It does not resume a turn mid-tool-call: the nudge is a new turn and the
model reads its own transcript. It does not widen permissions — it copies what the session already
had, and `--permission` is the deliberate way to change that, never a side effect of clicking the
chip. A session that asks for every tool goes on asking into an empty room and stops at the 55-second
denial, which is the correct outcome for a setting the user chose. It does not start the server; `Restart=always` on the unit does that, which the
kit's template now sets. And if the machine is off, none of this helps.

The state is one file, `~/.cloudcli/kit-autonomy.json`, read on every pass — so arming and
disarming take effect within a minute and need no restart. The loop rides on the scheduled-message
dispatcher, which already owns a poll timer and already had to solve "fire what came due while the
server was down"; the chip's read/write route borrows that module's router, which is already
mounted behind `authenticateToken`.

`launcher/autonomy-check.mjs` drives the patched loop over real state files and transcripts: an
idle armed session is nudged exactly once, a running one is left alone, each sentinel disarms, the
ceiling fires, a vanished session disarms, the minimum gap holds off a second nudge and then lets
the next through, a session's own nudge text wins, the turn carries the mode it was armed with and the
allow-list from preferences, and a corrupt state file is a no-op rather than a crash.

## The Conversations tab, in recency order

The Conversations tab is fetched once, when it opens, and upstream folds only **renames** into it
afterwards. So a conversation that just got a message stayed where it was, and a new one did not
show up, until the page was reloaded.

The projects list beside it is kept current: the session watcher sends a `session_upserted` for
every transcript write, and each one carries the session's `lastActivity`, or adds a session the
list had not seen. The memo that folds the renames now also takes each row's `lastActivity` from
there, adds sessions newer than anything the tab holds (an old session the projects list happens
to carry is not added, or the tab would fill with history), and sorts newest first. When nothing
moved, it returns the same array, so the list does not re-render.
`launcher/conversations-recency-check.mjs` runs the patched memo out of the served bundle.

## A time on every reply

The VS Code extension stamps each prompt and each response with its time. CloudCLI has every
message's timestamp, but shows it only on a message that is not grouped with the row before
it, and a reply that follows a tool call always is. So most replies had no time at all. Patch 21
shows the time in every reply's footer, beside the model label. Tool rows have no footer, and
the extension stamps none either. A time that is not today's has its date in front ("Nov 23,
3:42:15 PM"), with the year only when it is another year's. The user-message and reply times
also carry the full date on hover.
`node launcher/reply-times-check.mjs <package dir>` reads the served bundle.

## The agent map

Upstream shows running background work as a strip of purple chips at the top of the transcript,
and an agent as a card in it. Nothing shows them all together, and a job's output is gone once
its chip is. The map replaces the strip, which it hides. The kit adds a pill beside the composer's token-count pill. While anything runs, it counts
the running agents and jobs ("2 agents · 1 job") with a green dot. When idle, it shows how many
agents the session had, with a grey dot, or red if one failed. Clicking it opens a map:

- **Agents:** a tree of who spawned whom, starting from the main session. Each agent shows its
  name, model, context tokens (its latest reading) and runtime. Siblings are sorted as the VS
  Code extension sorts them: working first, then failed, then finished, newest first. Click one
  for what it did: its tool calls and notes in order, then the answer its parent got back.
- **Active jobs:** the background jobs running now, each with a status dot, the description or
  command, the type (`shell`, `monitor`) and the runtime.
- **Recently finished:** jobs that ended in the last 15 minutes, newest first. They leave after
  that. The VS Code extension drops a job the moment it ends; a short wait leaves time to read
  its output.

Click a job for its output: the last 64 KB, refreshed while it runs, or the whole file (up to
4 MB) on request.

**How long the work has.** When a turn ends with work still running, CloudCLI holds the CLI
open for it (patch 10) until a deadline, then lets the process go, and the work with it. While
that hold is on, the pill counts down to it ("1 job · 24m left"), and the map says until when.
Without a hold, a Monitor's own expiry is shown instead ("ends in 12m"), and each Monitor's row
says when it ends. The countdown used to be a "Waiting on …" row in the transcript, with "what it
is waiting for" folded under it, and "Running in the background" before it. Those live rows are
gone; the one line saying how a wait ended stays.

**A running job never leaves the pill.** A Monitor names its task `taskId` in its tool result,
not `backgroundTaskId` as a background shell does. The map read only the latter, so a session
waiting on a Monitor looked idle, and the pill went away 15 minutes after the last shell job
ended. Monitors are read now, with their deadline. And whatever the runtime's tracker still
holds is listed even when no transcript line explains it, so a tool the reader does not know
still shows as a running job.

**Stop.** A running job or agent has a ✕ on its row and a Stop button in its view. A stop goes
through the runtime's own `stopClaudeSDKTask`, which only counts it once the task has left the
runtime's tracker. A task the tracker no longer holds is not running any more. That is the
leftover chip of claudecodeui#1656. Its ✕ redraws the map rather than reporting an error, and
it offers no ✕ in the first place.

**A refresh loses nothing.** Upstream kept its count of running work in the page, so a reload
lost it until the next poll. The map is built on the server from the session's files and the
runtime's tracker, so a reload simply asks again. Background work counts as running only while
that tracker holds it. A job whose end never reached the transcript (its CLI restarted under it)
therefore reads `stopped`, not `running`, for as long as the session lives. An `Agent` call runs
in the background unless it says `run_in_background: false`, as the runtime reads it. Its tool
result is then only the launch acknowledgement, so its end comes from its notification and its
answer from its own last message.

**The pill belongs to the session on screen.** It used to notice a switch only at its next
3-second poll, and the observer that puts it back after a re-render drew the last session's map
in the meantime. A switch is now noticed when the page re-renders for it. The old map goes at
once, and an answer that arrives afterwards for the session left behind is dropped. A failed
poll (a restart, a transcript not indexed yet) keeps the last map rather than hiding the pill;
the server says why in the journal, once per change (`[KIT] agent map <id>: …`). Only one poll
per session is out at a time. The readers are kept least recently used first, so moving between
sessions does not evict the transcript on screen and re-read it on the next poll.

Everything is read from what Claude Code writes to disk: the session's transcript, and
`<session>/subagents/agent-<id>.jsonl` with its `.meta.json`, which names the call that
spawned the agent. That call is what places it in the tree.

- **Reads are incremental.** Transcripts only grow, so each poll reads only what was appended.
  On a 260 MB transcript the first read takes about 2 s; each poll after it takes milliseconds,
  and about 5 MB stays in memory.
- **Status comes from the live run.** Work that never reported an end counts as running only
  while the session's process is up. Otherwise it reads `stopped`.
- **Only named files are opened.** A job's output is read only from the path its own
  transcript gave for it. Everything in the panel is set as text, never as markup.

Two files the kit owns do the work, so the minified bundle is not touched.
`agents/kit-agents.js` is installed as `dist-server/server/kit-agents.js` and mounted at
`/api/kit/agents` behind the app's own `authenticateToken`. `agents/ide-agents.js` is served
as `/ide-agents.js` and linked into `index.html`. The only upstream edit is the import and
mount in `server/index.js`. `install.sh` puts both files in `~/.config/cloudcli/agents/`, and
`CLOUDCLI_AGENTS=0` takes all of it back out. `node agents/agent-map-check.mjs <package dir>`
builds a session on disk and checks the jobs, the tree, the statuses, the output and the
activity through the installed module. `node agents/pill-check.mjs <jsdom dir>` runs the browser
script in a page shaped like the composer: where the pill goes, what it says, the section order
and the 15-minute expiry, plus Stop and the hidden strip. `node agents/refresh-check.mjs
<package dir>` drives the real runtime with a scripted CLI. It starts a background job and agent,
ends the turn, and reads the real route as two page loads would: both see the work running. It
then stops the job through the runtime, and checks that both loads see the hold's deadline.

## A session runs where it lives

The worktree picker sets the directory for a **new** session — and, as written, for every other
send in the project too. Its choice lives per project, on a global the send reads, and nothing
asked whether a session already existed. So once a worktree had been picked for one new
session, every existing session in that repository was resumed there on its next message: its
badge still naming its own worktree, the agent somewhere else, finding its `CLAUDE.md` "gone" and
its branch missing. Three sessions went that way into the same checkout before it was noticed.

Two halves. The send includes the picker's `cwd` only while no session is selected. And the
server no longer takes the browser's word for a resumed session at all: the session's row
records the directory its transcript belongs to (see *The directory a transcript belongs to*),
so that is where a resumed turn runs, and a mismatch is logged
(`[KIT] <id> runs in <home>, not <sent> as sent`). A new session still goes where it was sent.

A home that no longer exists — a removed worktree — is refused before anything is spawned:

```
This session's directory no longer exists: ~/workspace/repo.wt-2. It was probably a worktree
that has since been removed. Start a new session in a checkout that still exists.
```

It used to be left to the caller, which meant the CLI was spawned in that same dead directory.
The spawn failed with `ENOENT`, and the SDK reports any failed spawn of its native binary as a
libc mismatch ("native binary … exists but failed to launch … musl"), which sends you looking at
the wrong thing entirely. `node launcher/session-home-check.mjs` checks the shipped send and runs
the patched mapper against a fake sessions table.

## A session a terminal has open

The CLI keeps a registry of its live processes — `~/.claude/sessions/<pid>.json`, one file per
process, naming the session it has open, how it was started, and its tmux pane. The app never
read it, so sending a message from the browser to a session a terminal CLI was running *resumed
it a second time*: two agents on one conversation, writing the same files and the same
transcript, neither knowing about the other.

Every turn the app starts passes one function — the composer, the queue and the autonomy loop
alike — so the check sits there, before anything is spawned. A registry entry for this session
whose process is alive, is the same process (the kernel start time guards a reused pid), and was
not spawned by this server is a refusal, and no run:

```
Not sent: this session is open in a terminal CLI, pid 12345, tmux main:@0.%0. Sending from
here would start a second agent on the same conversation, working the same files. Send it in
that terminal, or exit the CLI there and send it again here.
```

The server's own runs register in the same directory, so ancestry is what tells them apart: a
process with this server among its parents is ours, and never blocks. `CLOUDCLI_TERMINAL_GUARD=0`
turns the check off. `node launcher/terminal-guard-check.mjs` runs the shipped helper against a
temporary registry, with a real reparented process as the terminal and a real child as one of
ours.

*Refused*, not *delivered*. Each CLI also opens a messaging socket, but what arrives there is a
message from another session — shown to the agent as such, and held for approval in some modes —
not a turn you typed. Routing the browser through it would hand the agent your words with less
authority than they have, which is worse than saying plainly where to type them.

## What a Bash command changed

In `auto` and `bypassPermissions` modes the CLI snapshots the repository around every Bash call
and records what the command did to the files it touched — the same unified hunks an Edit
carries — as `toolUseResult.bashEditDiff`. That is the diff the terminal draws under a Bash
command, above *Allowed by auto mode classifier*. The app's Bash row drew the command and its
output and nothing else, so a file an agent rewrote with `sed` or a heredoc left no trace in the
chat at all — which, with auto mode steering file edits through Bash, is most of them.

Two halves, because two things were missing:

- **The row.** Below the command, open by default, one disclosure per file, with the sign in a
  red/green gutter, hunks separated, and a count of any files the CLI left out. Every class is
  one upstream's own Edit diff already uses, so the shipped CSS has compiled all of them.
- **The live turn.** The history loader reads the transcript, which spells the field
  `toolUseResult`; a live turn's result comes from the SDK stream, which spells it
  `tool_use_result`, and the normalizer read only the first. So a live result reached the
  browser without its structured half — the diff among it — until the session was reloaded
  from disk. The normalizer reads both now. This one is a server module and lands on restart.
  Upstream `main` already reads both spellings (after 1.37.3), so this half retires itself on
  the release that carries it. The rendering is filed as
  [#1455](https://github.com/siteboon/claudecodeui/issues/1455).

When the CLI computes none: outside `auto`/`bypassPermissions` unless `bashEditDiffEnabled`
(settings) or `CLAUDE_CODE_BASH_EDIT_DIFF` (env) turns it on. No diff recorded, no row drawn.

`node launcher/bash-diff-check.mjs <patched ide-*.js> <package dir>` renders the shipped helper
through a fake JSX runtime and checks every class against the shipped stylesheet.

## The model alias, pinned

```bash
CLOUDCLI_MODEL_PIN=none cloudcli-start          # send the alias through untouched
CLOUDCLI_MODEL_PIN=claude-opus-4-8 cloudcli-start   # pin somewhere else
```

The CLI resolves a bare family alias to the **newest** model in it, and it moves that target
without asking: 2.1.280 moved `opus` from `claude-opus-5` to `claude-opus-5-5`. Behind a
gateway that allow-lists models per team, the next turn after a CLI auto-update fails outright:

```
API Error: 403 team not allowed to access model. This team can only access
models=[…'aws/claude-opus-5'…]. Tried to access claude-opus-5-5
```

Measured against the proxy when it happened: `claude-opus-5` answers 200, `claude-opus-5-5`
answers 403 — so it is the alias that moved, not the key that broke (the key had been fine
all along, which is worth saying because the proxy reports its own failures as auth errors
too; see the Cost tab above).

So `default`, `best`, `opus` and `opus[1m]` are pinned to the newest Opus the gateway serves,
at the one point where the model goes to the SDK — after the effort lookup, which keys on the
catalog's own value and has to keep seeing it. A resumed session carrying the old alias is
covered as well, since every run passes there. `[1m]` is preserved, so the pinned id keeps the
1M context the option promised.

The pin names a model rather than following the CLI, so it also has to be *moved* when the
gateway catches up. The team was listed for `claude-opus-5-5` on 2026-09-27 — the proxy answers
200 for it and lists `aws/claude-opus-5-5` — so the unit names that:

```
Environment=CLAUDE_CLI_PATH=%h/.local/bin/claude
Environment=CLOUDCLI_MODEL_PIN=claude-opus-5-5
```

The second line alone is not enough, and this is the part worth remembering: the SDK ships its
own CLI, and `claude-agent-sdk` 0.3.263 resolves `opus` to `claude-opus-5` and has never heard
of 5.5 — handed it anyway, it runs but warns `[claude-code:unrecognized_model]` and assumes a
200k window for auto-compact, which silently truncates a session the model would have carried
to 1M. `CLAUDE_CLI_PATH` (which the app already honours, `claude-runtime.provider.js:271`)
points it at the installed CLI, whose catalog knows the model and its window. Verified through
the gateway before and after: `models billed: ['claude-opus-5-5[1m]']`.

The menu used to state the version by hand — the kit's own table said "Opus 5, 1M context
pinned" while the pin was sending 5.5 — so the four pinned rows are **generated from the pin**
now and cannot disagree with what runs:

```
Default (recommended)   Runs as Opus 5.5 (claude-opus-5-5) -- pinned by this deployment, not the CLI default.
Opus                    Runs as Opus 5.5 (claude-opus-5-5). Best for everyday, complex tasks.
Opus (1M context)       Runs as Opus 5.5 (claude-opus-5-5[1m]) -- 1M context pinned.
```

They carry no price, because a price is one more hand-written fact that goes stale on a model
this file has never heard of. `CLOUDCLI_MODEL_PIN=none` swaps them for wording that promises
only what it can keep: whatever the CLI resolves, which moves on CLI updates. The startup line
names the target too — `models: described 6; aliases run as claude-opus-5-5`.

That covers the menu lying. The other half is the four places that name a version drifting
apart, which is silent by nature — a turn just runs a model nobody picked:

```bash
cloudcli-model-check --gateway
#   web sessions (CLOUDCLI_MODEL_PIN)  claude-opus-5-5
#   the CLI's own `opus` alias         claude-opus-5-5
#   terminal sessions (settings.json)  claude-opus-5-5[1m]
#   newest Opus the gateway serves     aws/claude-opus-5-5
#
# Agreed: every source names the same Opus version.
```

It exits 1 when they disagree, naming the newest version among them, and again when the gateway
starts serving something newer than the pin — which is the moment to move it, and the moment
this whole section was written about. `--self-check` covers the version comparison.

Terminal sessions do not go through the server, so `~/.claude/settings.json` decides there. Two
picker rows sit one digit apart — **"Opus 5 (1M context)"** writes the explicit
`claude-opus-5[1m]`, and **"Opus (1M context)"** writes the alias `opus[1m]` — so choosing the
first pins Opus 5 for as long as it is chosen, whatever the CLI's default has moved to.

## The Cost tab

A LiteLLM proxy bills per token, and nothing in CloudCLI knows that. So the kit
carries [`cost/litellm-cost.sh`](cost/litellm-cost.sh) — the terminal dashboard
`litellm-spend.sh` with the terminal taken out: the same three queries against
`/user/info`, `/key/list` and `/user/daily/activity`, the same jq, rendering one
standalone HTML page instead of columns — and arranged around the **budget cycle**,
which is the thing being tracked. Where the cycle stands against its cap for your
keys and for the team, with the burn rate and where that lands by reset; then today,
yesterday and the week; then one table per key and one per member within the cycle, by
model, and the token and cache figures. A month-by-month table stays for trend, and that is the
only place a total appears.

Two figures describe a cycle and they do not agree, which the page says rather than
hides. The **counters** — a key's `spend`, a team's `spend` — are live, per request,
and are what a cap is enforced against: those are the budget. The **ledger**
(`/user/daily/activity`, `/team/daily/activity`) aggregates per UTC day and is the
only source for a per-day or per-member figure. Summing the ledger from the cycle's
start lands a few percent under the counter, and no boundary reconciles them — tested
across a week of candidate start dates, where one key's ledger sum came out identical for
three consecutive starts while its counter sat $58 above all of them. So counters answer
*how much of the budget is gone*, the ledger answers *where it went*, and each table
says which it is reading.

The cycle window itself is derived from the API: `budget_reset_at` minus
`budget_duration`, taken from the team when it has a budget and from your keys
otherwise.

Your keys are **one** table joining both sources rather than two side by side: cap and
what is left of it can only come from a counter, today and the week can only come from
the ledger, and where both have a cycle figure the counter wins because that is what
the proxy enforces. A key rotated or deleted inside the cycle has no counter left, so
it is marked `· ledger`, keeps its ledger figure, and shows no cap to run into.

**This is the one part of the kit that must never go upstream.** A LiteLLM ledger
is not something CloudCLI knows or should know about, which is also why the report
is a *file the app serves* rather than a route the app implements: nothing in the
server or the bundle is patched for it.

Last comes the team, for reference: **spend per member, over every key billing
against it** — not only yours. One row per person, their keys listed succinctly
beside it, then spend, today, requests and last activity, with your own row marked.
It is a separate pair of queries (`/team/info` and `/team/daily/activity`) and a
separate failure: a key with no team, or a proxy that refuses a member those
endpoints, loses that section and nothing else.

Per *member* takes a match, because the ledger names a key by alias and never by
owner. The rule is narrow and stated on the page: the alias up to its first
separator, against the email's local part or that part's first dot-segment, and only
where exactly one member matches — on the proxy this was written against that resolves 14 of
26 aliases, folding `Ada`, `Ada-Mac` and `Ada - Full` into one row. An alias nothing matches
**stays its own row**, so the member column reads as an email when it is a person
and as an alias when it is a guess declined. Attributing someone's spend to whoever's
name looked closest would be worse than leaving it unattributed.

What it still cannot show, it says. Reading another member's user record needs an
admin key (a member key gets `403`, checked), so for keys that are not yours there is
no cap and no reset date; the team's own counter against its cap is the reset-scoped
figure that does exist.

Three pieces, each doing only its own job:

| | |
|---|---|
| `~/bin/cloudcli-cost` | queries the proxy (five endpoints; the two team ones are optional), writes `dist/cost.html` and `dist/cost.json`. Reads the key and base URL from the environment (`ANTHROPIC_AUTH_TOKEN` / `LITELLM_TOKEN`, `ANTHROPIC_BASE_URL` / `LITELLM_BASE_URL`, or `LITELLM_TOKEN_FILE`), and passes the token to curl over **stdin**, so it never lands in `ps` or in what it writes. The key is picked afresh on every run: it tries the token file, then `LITELLM_TOKEN`, then the `ANTHROPIC_AUTH_TOKEN` in Claude Code's `settings.json`, then the one in the environment. It uses the first one the proxy doesn't refuse. A key rotated into the settings but not into a shell's secrets file is picked up by itself. `--which-key` names the source it would use; `node cost/key-check.mjs` checks the order |
| the **Cost** tab | a plugin that frames that page, says how old it is, and reloads it every 60s |
| the sidebar chip | today's figure and how much of the cycle is gone, permanently above Settings — a bundle edit, described with the others below |
| `cloudcli-cost.timer` | rewrites both files every 5 minutes |

The launcher writes a report at every start too, so the tab has something from the
first reload — best-effort by construction, since a package upgrade wipes `dist/`
and a shell without the proxy variables cannot query anything. Neither is a reason
to refuse to start; when the query fails the page says why, which is more use in a
tab than a 404. `CLOUDCLI_COST=0` skips the step, `CLOUDCLI_COST_OUT` moves the
page.

The tab frames the page rather than injecting it, which is the opposite of what
the retired Recent tab did — and for the opposite reason. That one rendered JSON
it fetched, so inheriting the app's CSS variables through a shadow boundary was
exactly right. This one shows a document that already has a stylesheet, and an
iframe is the only boundary that keeps two stylesheets apart. Custom properties do
not cross into a frame, so the theme is passed in the URL instead and the page
reads it from there.

Nothing sandboxes that frame, deliberately: it is a file this kit writes, in the
app's own origin, and it needs its own script for the theme. What makes that safe
is at the other end — every value the proxy supplies (key aliases, model names,
the account email, an error message) is HTML-escaped as the page is written.

```bash
./install.sh                    # includes the tab; --no-cost leaves it out
cloudcli-cost --out /tmp/x.html # look at the page without touching the deployed one

# refresh on its own, rather than only at launcher start:
cp systemd/cloudcli-cost.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now cloudcli-cost.timer
```

The plugin is **copied** into `~/.claude-code-ui/plugins/cost/`, not cloned: it
lives in a subdirectory here and the registry wants a manifest at the plugin root,
so the UI's **Update** button has nothing to pull and re-running `install.sh` is
how a change arrives. Enable it once in Settings → Plugins.


**A failed run keeps the last good page.** The proxy's own upstream trouble arrives as
`Authentication Error, All connection attempts failed`, which is not an authentication
problem and reads like a broken deployment when it lands in the tab. Measured over a week
here: 44 of 1840 runs carried a notice like that, none of them a real credential failure, so
each request now gets one retry, and a run that still fails leaves a report younger than
30 minutes where it is. Past that the notice is the truth and replaces it.

## Reporting to Slack

A long run finishes after you have left the desk, and the terminal it finished in is not
where you are. So the kit carries [`notify/cloudcli-slack-report`](notify/cloudcli-slack-report),
installed as `~/bin/cloudcli-slack-report`: a headline, a status line and a short detail block,
posted to a **Workflow Builder webhook trigger**.

A command rather than a tab, for the same reason the stylesheet is not a plugin — the recipient
is a phone, and the sender is usually something running unattended, so neither end is the
browser the plugin API can reach.

    cloudcli-slack-report -t "Tests failed" -m ":x: 2 of 47 failing" \
      -s "- both failures are in auth/session, not the new code
    - token refresh 401s since the clock-skew change"
    cloudcli-slack-report -t "Deploy finished" -m ":rocket: staging up, 4m12s"
    cloudcli-slack-report -n ...        # print the payload, send nothing

`-t` and `-m` are required, everything else has a default; `--help` lists the rest. Repo and
branch come from the git checkout, so **outside a repository, pass `-C DIR`**: a systemd unit's
working directory is not the repository being reported on, and without it both report as `n/a`.
Only an explicit `-s -` reads stdin, because a report with no detail block is the normal case and
auto-reading stdin would hang any caller that left a pipe open. `SLACK_REPORT_URL` holds the trigger URL and is read from the
environment, so a unit wants `/bin/bash -lc` for the same reason the two existing units do — the
credential stays in one file rather than being copied into a unit.

### What the Slack side has to look like

The trigger declares the variables; this command sends them. Declare five Text variables:
`title`, `message`, `summary`, `repo`, `branch`. Undeclared keys are ignored, so declaring a
subset is fine — but **every declared variable must arrive non-empty**, which is why the command
falls back to `n/a` and `—` rather than sending a field blank.

Two things measured rather than assumed. **Styling belongs in the workflow editor**: text passed
through a variable keeps newlines, indentation and `:emoji:`, and loses `*bold*` — it arrives
literal. And **link buttons were tried and dropped**: they take vertical space on the phone the
report is read on, and because a button's label is fixed in the editor while only its URL can be
a variable, five buttons meant five more variables to keep non-empty. What the report can't say
in its own lines, it doesn't say.

### The shape is checked, not suggested

`-m` is one line of at most 14 words; `-s` is at most 5 bullets, each starting `- ` and at most 12
words. Anything else **exits 2 and names the offending line**. This started as advice in the skill
and drifted back to walls of prose twice, so it lives in the command now — a rule an agent can
read is a rule an agent can rationalise, and the report is read on a phone in about two seconds.
It rejects rather than truncates: a truncated report looks exactly like a complete one.
[`notify/test-cloudcli-slack-report`](notify/test-cloudcli-slack-report) covers the accept and
reject cases; the three limits are constants at the top of the command.

### `{"ok":true}` is not delivery

The trigger answers `200` with `{"ok":true}` once it has accepted the payload and started the
workflow. A step can still fail afterwards and nothing reaches Slack. The command reports `sent`
on that basis, and `sent` is all it means. When a report never arrives, the workflow's **run
history** is the place that says why — a step reporting *"received invalid or missing data"* is
almost always a declared variable that arrived empty, or one the payload never sent at all.

Delivery is one-way. Slack carries the notification out; nothing comes back into the session
through it.

### The skill

[`skills/reporting-to-slack/SKILL.md`](skills/reporting-to-slack/SKILL.md) installs to
`~/.claude/skills/`, which is per-user rather than per-project — the command is on your `PATH`
for every repository, so the skill that mentions it should be too. It carries when a report is
worth sending, the flags, and the two traps above.

Its description is written to match reporting situations only — a finished run, an unattended
job, an explicit ask — and not any mention of Slack, because a skill that loads in every session
is a skill whose triggers are worth being narrow about.

## Retuning the appearance

Edit `~/.config/cloudcli/ide-theme.css`, then:

```bash
CLOUDCLI_PATCH_ONLY=1 ~/bin/cloudcli-start
```

Applies to the installed package, starts nothing, leaves a running server and an in-flight
session alone. Reload the browser. Change the accent in one place — `--primary` — and the
~106 blue utilities follow. Copy the result back into `theme/ide-theme.css` to keep the repo
the source of truth.

For a page you don't want to reload at all, paste into the browser console:

```js
document.head.insertAdjacentHTML('beforeend',
  '<link rel="stylesheet" href="/ide-theme.css?live=' + Date.now() + '">')
```

## The anchor self-check

Every override hangs off something upstream *happens* to do — a Tailwind class (`md:w-72`,
`font-serif`, `prose-invert`), a CSS variable (`--primary`), the colour name the accent
substitution rewrites (`blue-`). None of that is a published interface, so an
upgrade can move one and the override would go quietly ineffective. That is the one genuine
weakness of patching rather than forking, so the launcher checks each anchor by name and
says so:

```
anchors: 5/5 ok
```

If it reports `MISSING`, that override no longer applies and the selector in
`theme/ide-theme.css` needs re-pointing at whatever replaced it. The check only reports — it
never edits.

## Notes

- **JetBrains Mono** must be installed on the machine running the *browser*, not the server.
- The stylesheet lands at the **dist root**, not `dist/assets/`: the bundled service worker is
  cache-first for `/assets/` and network-first elsewhere, so a file there could be served
  stale. The server also sends `Cache-Control: immutable` for every static file, which is why
  its tag carries an md5 version query. The patched bundle is the exception — it has to sit in
  `dist/assets/` beside the sibling chunks it imports relatively, so it is versioned by md5 in
  its *name* instead, which is a new URL and therefore a new cache entry either way.
- The launcher checks that the server's three native dependencies (`better-sqlite3`,
  `bcrypt`, `node-pty`) actually load before starting. npm 11 warns about dependencies
  whose install scripts it hasn't recorded as approved, and says a future release will block
  them — which would produce an install that imports fine and then fails on its first query.
  If the check trips it prints the `npm rebuild` line to fix it and starts nothing.
- **Upgrading CloudCLI:** `npm install -g @cloudcli-ai/cloudcli` installs to npm's *own*
  prefix, which is not necessarily where the running install lives (`npm prefix -g` reads
  `~/.npmrc`; the launcher looks in `~/.npm-global` unless `CLOUDCLI_PREFIX` says otherwise).
  Name it — `npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli` — or you will upgrade
  a copy nothing runs and wonder why the version did not change. Then re-run `install.sh` (or
  `CLOUDCLI_PATCH_ONLY=1 cloudcli-start`): an upgrade replaces `dist` and `dist-server`, so
  every patch above has to be re-applied, which is the whole reason the launcher applies them
  at start rather than once. The frontend half is live on the next browser reload; the server
  half needs a restart.
- Everything is an environment knob, read on every start: `CLOUDCLI_PATCH_ONLY=1` (apply and
  exit), `CLOUDCLI_FRONTEND=0` (serve upstream's bundle untouched), `CLOUDCLI_STEER=0`
  (steering off, see above), `CLOUDCLI_LINKS=0` (clickable paths off, and the read they need
  with them), `CLOUDCLI_AGENTS=0` (the agents pill and its route off), `CLOUDCLI_DROP_MODELS` (see above), and `CLOUDCLI_THEME` (a stylesheet
  somewhere other than `~/.config/cloudcli`).
  `CLOUDCLI_PREFIX` and `CLOUDCLI_CONF` move the paths themselves, for an install that is not
  where the launcher looks.
- Delete `~/.config/cloudcli/ide-theme.css` and the next launcher run cleanly un-links it.
  Earlier versions served a Recent list of their own — a floating pill, then a plugin tab —
  and both scripts clean up after the pill on a machine that ran it.
- [`docs/`](docs) holds the two deployment guides linked above; they describe the same launcher
  this repository carries rather than a copy of it, so there is one place for each fact.
- [`systemd/cloudcli.service`](systemd/cloudcli.service) is the user unit this is deployed
  under, kept here as a copy rather than installed by `install.sh` — putting a unit in place
  is enabling and starting a service, which is a decision, not a file operation. Copy it to
  `~/.config/systemd/user/`, then `systemctl --user daemon-reload && systemctl --user enable
  --now cloudcli`. It binds loopback, starts through a login shell so `PATH`/node and the
  gateway environment apply, and names `CLOUDCLI_STEER=0` in a comment as the way to reverse
  steering. Nothing reconciles it: a divergence between that copy and the running unit is
  yours to notice, which is the price of the kit not touching your services.

## Licence

MIT — see [LICENSE](LICENSE) — for what this repository contains: the launcher, the stylesheet,
the report script, the plugin and the docs.

CloudCLI UI itself is AGPL-3.0, and no copy of it is distributed here. Two things are worth
stating plainly rather than implying, since both are how the kit works at all: the launcher
**quotes verbatim fragments of CloudCLI's source** — the anchor each patch matches on, a few
lines apiece — and on every start it **edits the installed package in place** on the machine it
runs on. The generated accent rules are derived there too, and never distributed. If you
redistribute the kit itself, that quoting is the part to take a view on.
