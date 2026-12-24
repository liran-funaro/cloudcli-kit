# cloudcli-kit

Customisations for [CloudCLI UI](https://github.com/siteboon/claudecodeui): a stylesheet, a
launcher that patches the installed package on every start (so an upgrade cannot quietly revert
anything), a Cost tab for the LiteLLM proxy behind it, and a few commands around it. One
command installs it: `./install.sh`.

Written against **CloudCLI 1.37.14** and **Claude Code 2.1.337**. Nothing here forks or vendors
CloudCLI. What changed between releases, and every piece the kit no longer carries with the
reason it went, is in [history.md](history.md).

## What it adds

| | What you get | Off switch |
|---|---|---|
| [Appearance](#appearance) | surfaces, accent, typography, inline code, a chat that uses the whole pane | delete the stylesheet |
| [Sidebar and composer](#the-sidebar-and-composer) | Conversations as the default tab, model descriptions, the CLI's own commands, ⌘/Ctrl+Enter to send, today's spend in the footer, view tabs that fit a small screen, a count on a plugin's tab | `CLOUDCLI_FRONTEND=0` |
| [The model menu and the pinned alias](#the-model-menu-and-the-pinned-alias) | every option described, unservable ones dropped, `opus` pinned to the version the gateway serves | `CLOUDCLI_MODEL_PIN=none`, `CLOUDCLI_DROP_MODELS=` |
| [A Stop that always stops](#a-stop-that-always-stops) | Stop ends the turn and everything the session runs, and cannot wedge | — |
| [Steering](#steering) | Enter steers a running turn; a message during a hold goes into the held process | `CLOUDCLI_STEER=0` |
| [Waiting on background work](#waiting-on-background-work) | a hold as long as the work said it needs, and a line saying how it ended | — |
| [The agent map](#the-agent-map) | a pill beside the token count: agents, background jobs, their output, a countdown, Stop | `CLOUDCLI_AGENTS=0` |
| [Clickable paths](#clickable-paths) | a file path in a message opens the file, `~/` included | `CLOUDCLI_LINKS=0` |
| [The token counter](#the-token-counter) | only complete readings, a dash instead of a false zero, the right number after a compaction | — |
| [Worktrees](#worktrees) | every checkout folded under its repository, badged, with a picker for new sessions | `CLOUDCLI_WORKTREES=0` |
| [Sessions](#sessions) | the right project, the CLI's own title, resumed where they live, never twice at once | `CLOUDCLI_SESSION_CWD=0`, `CLOUDCLI_TERMINAL_GUARD=0` |
| [Conversations in recency order](#conversations-in-recency-order) | the Conversations tab stays current without a reload | `CLOUDCLI_FRONTEND=0` |
| [The Reviews tab](#the-reviews-tab) | PR review sessions in a sidebar tab of their own, out of Conversations | `CLOUDCLI_FRONTEND=0` |
| [A time on every reply](#a-time-on-every-reply) | a time on every reply, with the date when it is not today's | `CLOUDCLI_FRONTEND=0` |
| [Autonomous sessions](#autonomous-sessions) | a session that keeps working while you are away, and survives a server restart | `CLOUDCLI_AUTONOMY=0` |
| Agent API auto mode | API-key callers can ask for permissionMode "auto" | — |
| Agent API sessions | API-key callers can archive, restore, move and remove a session; PR Reviews puts a merged or closed PR's sessions away | — |
| [The Cost tab](#the-cost-tab) | what the proxy has billed, against the budget cycle | `CLOUDCLI_COST=0`, `--no-cost` |
| [Reporting to Slack](#reporting-to-slack) | a finished run reported to your phone | `--no-slack` |
| [PR Reviews](#pr-reviews) | reviews of other people's PRs, published as comment reviews with the AI text marked | `--no-pr-review` |

## Why a launcher and not a plugin

CloudCLI has a plugin API, and the kit uses it for one thing: the Cost tab, because a tab is what
that API is for. A plugin's module is loaded when its tab is opened and torn down when you leave
it, which is wrong for everything else here:

- **A stylesheet has to apply at first paint, on every page.** As a plugin it would apply only
  while its tab was open.
- **The accent substitution reads the app's CSS bundle off disk.** Recolouring `--primary` alone
  leaves about 106 hardcoded `bg-blue-600` / `text-blue-400` rules behind, so the launcher
  rewrites each into the new hue at equal relative luminance. That keeps the contrast by
  construction, and it is a file edit.
- **The model options live in a server module.** No plugin surface reaches it.
- **Most of the tweaks are inside the app bundle**: React state, menus and rows that are drawn
  and gone before a plugin's module is fetched, and a sidebar footer that is not a tab.

Patching the installed package rather than forking means there is never a merge: upgrading is an
`npm install` and a restart. Upstream ships a release about every four days and does not commit
`dist/`, so a fork would mean a weekly merge plus a full build.

## What this needs

| | |
|---|---|
| **Node.js 20+ and npm** | CloudCLI is an npm package; the launcher installs it if it is missing |
| **A logged-in `claude` CLI** | CloudCLI spawns it per turn (`CLAUDE_CLI_PATH` overrides where). Install it from [claude.com/claude-code](https://claude.com/claude-code) and run `claude` once to log in |
| **bash and python3** | the launcher is bash; its patches are python |
| **curl and jq** | the Cost report and the Slack command; `--no-cost` and `--no-slack` skip them |
| **Linux, or macOS without the units** | everything is POSIX except `systemd/`; on macOS run the launcher directly or wrap it in launchd |

## Deploy

Two guides cover running it on a **remote dev box** and reaching it from a laptop, end to end:

- [**Claude Code Web UI on a Remote Server**](docs/remote-server.md): the security model, what
  CloudCLI can reach on the box, keeping it on loopback, the service.
- [**Remote Dev Server Browser Access over SSH**](docs/browser-over-ssh.md): one SSH SOCKS proxy
  and a small Chrome extension, so the browser reaches every loopback port by the server's own
  hostname. On a Mac, `client/install.sh` installs the extension and a launchd agent that keeps
  the proxy up across sleep and VPN drops.

The short version:

### 1. CloudCLI

```bash
npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli
```

Or skip it: `cloudcli-start` installs the package there on its first run.

**Name the prefix.** The launcher, its patches and the Cost report all address one install,
`$CLOUDCLI_PREFIX` (default `~/.npm-global`). A bare `npm install -g` installs into npm's own
prefix, which `~/.npmrc` may point somewhere else, and then upgrades a copy nothing runs.

### 2. The kit

```bash
git clone https://github.com/liran-funaro/cloudcli-kit.git
cd cloudcli-kit
./install.sh
```

```
~/.config/cloudcli/ide-theme.css       appearance, yours to retune (seeded once)
~/.config/cloudcli/agents/             the agent map's server module and browser script
~/bin/cloudcli-start                   applies everything to the package on every start
~/bin/cloudcli-cost                    writes the LiteLLM spend report the Cost tab shows
~/bin/cloudcli-slack-report            posts a report to a Slack workflow
~/bin/cloudcli-autonomous              arms a session to keep working unattended
~/bin/cloudcli-model-check             says whether the model names still agree
~/.claude/skills/reporting-to-slack/   teaches Claude Code sessions to use the Slack command
~/.claude-code-ui/plugins/cost/        the Cost tab
~/.claude-code-ui/plugins/pr-review/   the PR Reviews tab and its poller
~/.config/cloudcli/pr-review.json      its config (written once, mode 600)
```

Nothing is restarted, so it is safe while a session runs; reload the browser to see the browser
half. `--no-cost`, `--no-slack` and `--no-pr-review` leave those parts out, `--no-apply` installs
the files without patching the package, and `--force` replaces a stylesheet you have edited
(backing it up first). Add `~/bin` to `PATH` if it is not there.

### 3. Run it

```bash
~/bin/cloudcli-start            # HOST=127.0.0.1 PORT=3001 unless you set them
```

It patches, prints what it applied, and starts the server. Open
[http://127.0.0.1:3001](http://127.0.0.1:3001) and create the login CloudCLI asks for. That
account lives in `~/.cloudcli/auth.db`, which is CloudCLI's.

**Keep it on loopback.** CloudCLI runs Claude Code with your credentials and your files. The unit
binds `127.0.0.1` on purpose; reach it from elsewhere through SSH, not a wider `HOST`.

### 4. Under systemd

```bash
cp systemd/cloudcli.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now cloudcli
loginctl enable-linger "$USER"          # keeps it running after you log out
```

The unit is a copy for you to place, not something `install.sh` installs: enabling a service is
a decision. It runs the launcher through a login shell, so whatever your profile exports (gateway
URL, tokens, `PATH`) reaches the server and the CLI it spawns. It sets `Restart=always`,
`CONTEXT_WINDOW`, `CLAUDE_CLI_PATH` and `CLOUDCLI_MODEL_PIN`; nothing reconciles it with the
running unit afterwards.

### 5. The Cost tab, with a LiteLLM proxy

```bash
export LITELLM_BASE_URL=https://your-proxy.example.com   # or ANTHROPIC_BASE_URL
export LITELLM_TOKEN=<your-virtual-key>                  # or ANTHROPIC_AUTH_TOKEN
~/bin/cloudcli-cost                                      # writes the page once
```

Enable **Cost** in Settings → Plugins. To keep the report current:

```bash
cp systemd/cloudcli-cost.service systemd/cloudcli-cost.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now cloudcli-cost.timer
```

No proxy, no token, or a proxy that refuses the endpoints: the page says so and the rest of the
kit is unaffected.

### 6. Slack reporting

```bash
export SLACK_REPORT_URL=https://hooks.slack.com/triggers/...   # a Workflow Builder trigger
cloudcli-slack-report -n -t "hello" -m ":wave: checking"       # prints the payload, sends nothing
cloudcli-slack-report -t "hello" -m ":wave: checking"          # posts
```

The trigger has to declare the variables the command sends; see [Reporting to
Slack](#reporting-to-slack).

### Updating

```bash
npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli   # CloudCLI
CLOUDCLI_PATCH_ONLY=1 cloudcli-start                          # re-apply; read the report
git -C cloudcli-kit pull && cloudcli-kit/install.sh           # the kit
```

An upgrade replaces the files the kit patches, which is why the launcher patches on every start.
Read the report it prints: a `MISSING` or `WARNING` line means an anchor moved (see [How the
patching works](#how-the-patching-works)). Then restart the server; the browser half needs only
a reload.

### Going back to upstream

Every part is reversible without a reinstall:

```bash
CLOUDCLI_FRONTEND=0 ~/bin/cloudcli-start    # upstream's bundle, untouched
CLOUDCLI_STEER=0 ~/bin/cloudcli-start       # no Enter-steers, no resume into a held run
CLOUDCLI_LINKS=0 ~/bin/cloudcli-start       # no clickable paths, no ~ read
rm ~/.config/cloudcli/ide-theme.css         # the stylesheet is un-linked on the next start
```

The rest of the [switches](#switches) work the same way. To remove the kit altogether: delete what
`install.sh` put in `~/bin`, `~/.config/cloudcli`, `~/.claude-code-ui/plugins/cost/` and
`~/.claude-code-ui/plugins/pr-review/` (plus `~/.local/share/cloudcli-pr-review/`), then reinstall
the package (or copy each `<file>.kitorig` in `dist-server/` back over its file) and start
`~/.npm-global/bin/cloudcli` directly.

## How the patching works

**The bundle is never written to.** Each start makes a patched copy beside it, named by its own
md5 (`assets/ide-<md5>.js`), and points `index.html` at it. `/assets/` is served as immutable
and the service worker caches it first, so a patch in place would never reach a browser that has
the file; a new name is a new URL, and `index.html` is not cached, so one reload picks it up. The
copy is `node --check`ed, and on failure `index.html` goes back to upstream's file.

**Server modules are patched from the shipped original.** The first start keeps each file as
`<file>.kitorig`, and every later start re-patches from it, so a change to a patch never stacks
on the old one. A patched file that fails `node --check` is put back.

**Each edit must match its anchor exactly once.** In minified code there is no telling the
intended site from a coincidence. Minified names are never guessed: each comes from a site that
says which is which, a name that appears more than once is accepted only when every occurrence
agrees, and an edit whose names do not resolve is skipped and reported.

**The run says what it did.** On 1.37.14:

```
frontend: 27/28 applied -- sidebar default, model description, ctrl+enter to send, enter steers,
  steer menu keys, cli commands, cost chip, wait rows, worktree badge, autonomy chip, autonomy
  chip, conversations, autonomy menu, stop while held, no background ask, conversations by recency, conversation
  click, session checkout, header sync, reply times, worktree picker, worktree picker refresh,
  clickable paths, token chip dash, bash diffs (upstream draws them), session tab, plugin badge,
  reviews tab
  MISSING: compaction rows (upstream draws compaction now; the kit rows would double it)
agent map: applied
models: dropped fable, best; described 6; aliases run as claude-opus-5-5    (with the unit's pin)
chat: applied stop always stops, stop stops the work, stop ends the process, takeover ends the
  process, waiting ceiling, ...,
  relay state, ..., relay release, token counter guard, ..., waiting route, stop reaches a held
  process, steer reaches a held process, steer takes the send, steer is handed the send, saved mode wins
token usage: applied counter after compaction
file reads: upstream reader, ~ expanded
worktrees: applied / broadcast: applied / sessions feed: applied
session cwd: applied / autonomy: applied / autonomy route: applied
session titles: upstream names a chat after its title now (claudecodeui#2024); the kit stands down
agent api auto: applied
agent api sessions: applied
plugin badge: applied
reviews feed: applied
own CLI stops: applied
fork anywhere: applied
anchors: 7/7 ok
```

A patch that names upstream as its reason for not applying has stood down on purpose; see
[history.md](history.md). A server patch whose anchor fails prints
`WARNING: <file> NOT patched -- an anchor moved` and leaves that file as upstream shipped it, so
the rest still apply and nothing is left half-edited.

**The stylesheet's anchors are checked too.** Its overrides hang off things upstream happens to
use (a Tailwind class, `--primary`, the `blue-` colours the accent rewrites). The launcher checks
each by name (`anchors: 7/7 ok`); a `MISSING` there means a selector in `theme/ide-theme.css`
needs re-pointing. It only reports.

**What lands when.** A browser-side patch is live on the next reload. A server-side one is in
node's memory, so it lands on the next server start, which the launcher never forces.

**The Agent API accepts `auto`.** CloudCLI's `POST /api/agent` refuses `permissionMode: "auto"`;
the PR review plugin runs unattended and needs it, so the launcher adds it to the accepted list.
It lands on the next server restart.

**The Agent API archives, moves and removes sessions.** CloudCLI archives, restores and deletes a
session only through `/api/providers/sessions/:id`, and the folder chip moves one only through
`/api/kit/agents/:id/cwd`, all behind the browser's login, so an Agent API key can do none of it.
Patch 29 adds three routes behind the API key:

- `POST /api/agent/sessions/:sessionId/archive` with `{"archived": true}` or `{"archived": false}`
  archives or restores through the same `sessionsService` calls upstream's own routes use, and
  answers `{sessionId, archived}`, or a 400 for any other body.
- `POST /api/agent/sessions/:sessionId/cwd` with `{"folder": "/abs/path"}` is the folder chip's
  move: the folder's real path, which must be an existing directory, goes through kit-agents.js's
  own `writeSessionCwd` and `sessionMover`. Claude sessions only (a 400 otherwise), and a 501 when
  kit-agents.js isn't installed. It answers `{sessionId, folder}`.
- `DELETE /api/agent/sessions/:sessionId` is the sidebar's Delete: the UI sends `?force=true`, and
  upstream defaults `deletedFromDisk` to `force`, so the session's row goes and so do its
  transcripts on disk. It answers what `deleteOrArchiveSessionById` returns.

Each takes an app or a provider session id, and answers a 404 with `code: "SESSION_NOT_FOUND"` for
an unknown one, which tells it from a route that isn't there. PR Reviews uses them to put a merged
or closed PR's sessions away and, a week later, to remove them. They land on the next server
restart; `node launcher/agent-archive-check.mjs <package dir>` runs the routes out of the installed
file, the move through the installed kit-agents.js, and holds the remove to the served bundle's Delete.

## Appearance

The stylesheet, `~/.config/cloudcli/ide-theme.css`, is linked after the app's own. It ports a
VS Code setup (the Cotion dark palette, a 16px chat font, JetBrains Mono at 14px for code) and
changes no behaviour:

- **Surfaces, accent and text** in the editor's colours, including message text, which Tailwind
  Typography otherwise colours itself.
- **Inline code** as a chip, and paths in backticks with a pointer and an underline on hover.
- **A denser sidebar**, scaled with `zoom` so padding, icons and rows shrink together
  (`--ide-sidebar-zoom`).
- **The whole pane for the chat.** Upstream caps the transcript and composer with `max-w-*`
  classes and `.chat-content-width`; the theme lifts both. A message bubble's own width inside the
  column (85% for yours, 95% for a reply) is the column's layout and stays.
- **The wait lines** in the transcript (`.kit-row-*`), built from the app's variables, so they
  follow light and dark without a copy.

The accent is one variable, `--primary`; the launcher rewrites the app's hardcoded blue utilities
to follow it. **JetBrains Mono** has to be installed on the machine running the browser.

To retune, edit the file and re-apply without restarting anything:

```bash
CLOUDCLI_PATCH_ONLY=1 ~/bin/cloudcli-start
```

Then reload the browser. Copy the result back into `theme/ide-theme.css` to keep the repo the
source of truth. For a page you do not want to reload, paste into the console:

```js
document.head.insertAdjacentHTML('beforeend',
  '<link rel="stylesheet" href="/ide-theme.css?live=' + Date.now() + '">')
```

The stylesheet sits at the dist root rather than in `dist/assets/`, because the service worker
serves `/assets/` from its cache first, and its link carries an md5 query so a change is a new
URL.

## The sidebar and composer

- **Conversations, not Projects, is the sidebar's default tab.** The switch is React state that
  upstream never persists, so it reset to Projects on every load.
- **The model menu shows each model's description.** Every option carries one and the menu
  component renders it when given it; the model menu never passed it.
- **The CLI's own commands are in the command menu**: `/compact`, `/context`, `/usage`,
  `/model`, `/clear` and `/recap`, each answered by the CLI itself. They are inserted into the
  composer rather than executed, and sending the line does the work. `/recap` answers with the
  few lines the CLI shows when you return to a session, as a reply. Claude sessions only.
- **Enter makes a newline, ⌘/Ctrl+Enter sends.** This flips the default of the app's own *Send
  by Ctrl+Enter* setting (Quick Settings → Input Settings). A browser that already stored a
  choice keeps it; the toggle works both ways.
- **Today's spend sits in the sidebar footer**, above Settings: `today $257.68 · cycle 37.5%`,
  with the cap, the reset date and the team's figure in its tooltip. It reads the json beside
  the Cost report, so no key reaches the browser, and refreshes every minute. With no report on
  disk it reads `today —` and says why.
- **A session picked in the sidebar is shown, from any tab.** Upstream leaves the Tasks and
  Browser tabs for the chat when a session is picked, since they show no session, but a
  plugin's tab (Cost, PR Reviews) shows none either and stayed open: the click changed nothing
  on screen until Chat was picked. A plugin tab now gives way to the chat too. The session's
  own views (Shell, Files, Git) stay. Patch 2 (22); `launcher/session-tab-check.mjs` checks it.
- **A plugin's tab shows its count**, as a phone shows unread messages on an app's icon: a red dot
  with a bold white number on the icon's top-right corner, `99+` above 99, nothing at 0. PR
  Reviews counts the open, non-draft PRs that need you (a review waiting to be published, or one the
  agent would approve and you haven't), and marks each of them in its list with a blue dot before
  the title. Upstream's plugin API gives a tab
  no way to say anything until it is opened. Any plugin can opt in with `"badge": "<rpc path>"` in
  its `manifest.json`: the tab bar asks `GET /api/plugins/<name>/rpc/<path>`, the route the
  plugin's own `host.rpc` uses, with the app's login, on load and every minute, and draws the
  `count` of a `{"count": <integer>}` answer. Anything else, or a failed request, draws nothing.
  The tab's accessible name carries the count ("PR Reviews, 3 pending"). The tab bar is the only
  place the app draws a plugin's tab icon (Settings draws the other), and a narrow screen gets the
  same strip. The plugins list drops manifest fields it doesn't know, so patch 30 passes `badge`
  through, as long as it is a plain path. The browser half is live on a reload, and the plugins
  list carries the field from the next server start. `node launcher/plugin-badge-check.mjs
  <package dir>` checks both halves.
- **The view tabs fit.** From 1024px up, upstream shows every tab's label and scrolls the strip
  sideways when they don't fit, so plugin tabs fall off a small screen. Upstream also grows
  the title beside them to a third of the header, and the tabs get only what is left. Here the
  tabs take the width their labels need and the title truncates, down to 12rem. When even that
  is not enough, the tabs show what upstream shows on a narrow screen: the icons, and the
  active tab's label. The labels come back once there is room. This lives in the agent map's browser script, so
  `CLOUDCLI_AGENTS=0` turns it off; `agents/pill-check.mjs` checks it.

## The model menu and the pinned alias

```bash
CLOUDCLI_MODEL_PIN=claude-opus-5-5 cloudcli-start   # what the unit sets
CLOUDCLI_MODEL_PIN=none cloudcli-start              # send the alias through untouched
CLOUDCLI_DROP_MODELS="fable best" cloudcli-start    # the default
```

**The options are rewritten in the server module.** Options a deployment cannot serve are
dropped (`CLOUDCLI_DROP_MODELS`). Each remaining option gets a description, and the ones that
name a fixed model carry its list price per million input/output tokens; a gateway may bill
differently, and the table in the launcher is the place to correct that.

**`default`, `best`, `opus` and `opus[1m]` are pinned** to `CLOUDCLI_MODEL_PIN` where the model
goes to the SDK, resumed sessions included, with `[1m]` kept. The CLI resolves a bare alias to
the newest model in the family and moves it on an update, and a gateway that allow-lists models
per team then refuses the next turn (`403 team not allowed to access model`). The pinned rows'
descriptions are generated from the pin, so the menu cannot claim a different version from the
one that runs:

```
Default (recommended)   Runs as Opus 5.5 (claude-opus-5-5) -- pinned by this deployment, not the CLI default.
Opus (1M context)       Runs as Opus 5.5 (claude-opus-5-5[1m]) -- 1M context pinned.
```

Set `CLAUDE_CLI_PATH` to the installed CLI as well (the unit does). The SDK otherwise runs its
own bundled CLI, which may not know the pinned model and then assumes a 200k window for
auto-compact.

**`cloudcli-model-check` says whether the four places that name a version still agree**: the
pin, the CLI's own `opus` alias, `~/.claude/settings.json` (terminal sessions), and, with
`--gateway`, the newest Opus the gateway serves. It exits 1 when they disagree, or when the
gateway serves something newer than the pin, which is when to move it. `--self-check` tests the
version comparison.

## A Stop that always stops

Stop (the button, or Esc) sends the SDK's `interrupt()`, a control request written to the CLI's
stdin. A CLI that has stopped reading never answers it, and the session then sits on
*processing* until a server restart. The patch gives the request two seconds, then closes the
transport, which needs no answer:

```
[KIT] interrupt() unanswered for <session> (timed out); closing the transport
```

**Stop stops everything.** Stop is how a session going the wrong way is stopped to give it new
directions, so it ends the session's background work as well: every subagent, backgrounded shell
and Monitor is asked to stop, the turn is interrupted, and the CLI process is closed. Upstream
interrupts the turn and lets go of the CLI's stdin, but a CLI with work left goes on running it.
And a turn that already ended with work running could not be stopped at all: upstream answers
`NO_ACTIVE_RUN`, and the page drops it. Neither could a turn the CLI starts on its own, to relay
a background task that finished: the run is over, though the agent works on. The kit's Stop
stops whatever process the session has, and a steer with no running run goes the way a send
does, into that same CLI, which reads it at its next tool call (a steer with attachments is still
refused: sending them starts a new run, which would end the held one).
A new run that takes over the session closes the process it replaces, too. Upstream only
interrupts it and closes its stdin, which a CLI waiting on background work ignores: it lived on
beside the new run, still busy, and the page showed it working where no Stop could reach it.
The page offers it there as well: upstream's *Background work…* tab draws no Stop, and Esc is
unbound, because both wait for a turn. Patch 2 item (33) opens both gates while background work
runs, so the tab's Stop and Esc work as they do during a turn. And when the CLI is busy with no
run -- a Monitor fired, or a task finished, after the turn ended -- upstream takes it for one a
terminal has open, labels it *Running in the Claude CLI* and dims Stop. Patch 32 tells
CloudCLI's own CLI apart by its parent pid, so its Stop stays live; a terminal's CLI keeps the
label and the dimmed button.

Always on.

## Steering

```bash
CLOUDCLI_STEER=0 cloudcli-start     # off; every edit reverts to upstream's
```

Steering is upstream's: a message steered into a running turn is pushed onto the CLI's stdin,
read at the next tool call, and kept in the history. Upstream steers only when **Steer** is
picked from the send menu, and Enter queues. The kit makes **Enter steer**:

- **Queue still queues.** An explicit menu choice is never overridden, and what upstream will not
  steer (a slash command, a provider that cannot) queues as before.
- **Queue keeps a key.** On a Mac, Ctrl+Enter queues beside Cmd+Enter steering, and the send
  menu labels both. Elsewhere Ctrl+Enter is the send key, so Queue stays a menu choice.
- **An escape hatch per tab:** `__cloudcliSteer = false` in the console puts Enter back on
  upstream's queue, with no reload.
- **No dialog during background work.** Upstream asks before a message sent while background work
  runs: "A new message starts a new turn, which stops that work". The CLI never asks. A message
  between turns starts the next turn, and the work keeps running. The kit does the same: text goes
  into the held process (below). A message with files, which only a new run can carry, is queued,
  and its Queued card offers **Send now · stops the background work**, so the choice that stops
  the work comes after you submit and says what it costs. The send menu's Send anyway and Queue
  still do what they say, and so does the Mac's queue key. Resending an edit still asks: the held
  process can't rewind, so the edit would land as a new message. The escape hatch brings the
  dialog back (patch 2 item 34,
  `node launcher/background-send-check.mjs <ide-*.js>`).

**A steer waits for the call the turn is in.** Claude reads a steer at its next tool-call
boundary, so a turn blocked in a long foreground call (a Bash that waits on a job) leaves the
message on its card until the call returns. The card says so, for example "waiting for Bash
to finish · running 5m 40s". A turn that is writing or thinking reads it only at its next
call, or when it ends if it makes none. While the turn runs, the card's **Interrupt and send**
button stops it, as Esc does in the terminal. The CLI kills any call in flight and runs your
message next, in the same process, and background jobs keep running. The server refuses the
interrupt when no turn runs, or the process is only held (a 409).

The better fix is a turn that doesn't block. A line in `~/.claude/CLAUDE.md` asks Claude to run
a job with `run_in_background` and watch it with Monitor, instead of waiting in the foreground.
The turn then ends, the process is held for the job, and a message goes straight in (below).

**A message sent during a hold goes into the held process.** When a turn has ended but its
process is held open for background work, upstream starts a new run for your next message, and
that run's start kills the held one and the work it was waiting for. The kit pushes the message
into the held process's stdin instead. The turn it starts reports to your new run, and the
background work survives:

```
● Continued in the same process · 1 task still running
[KIT] <session> took a message into its held run (8 chars)
```

A resumed turn carries text only (a message with attachments starts a fresh run), and it runs with
the model and effort its process was started with.

That includes work armed by the turn that relays a finished task. A task that completes mid-turn
leaves nothing outstanding when the turn ends, so upstream closes stdin then. But the CLI still
relays that task in a turn of its own, and if that turn starts a new watch, the watch lives in a
process no message can reach: the hold is drawn, and the next message stops the watch. The kit
waits 5 seconds for the relay turn before closing stdin, so the relay turn's own end decides
whether to hold (patch 34). Until then the process counts as held, so a message sent during the
wait or the relay turn goes into it, rather than starting a run that takes it over.

**A queued message can go now, too.** Upstream's Queue sends "when this finishes", and it counts a
turn that ended with background work running as unfinished until that work ends: a message queued
behind a subagent waits for the subagent, however long it runs. While the process is held, the
Queued card has a **Send now** button. It sends the message into the held process the same way,
and background jobs keep running (`POST /api/kit/agents/:id/send-queued`; a 409 when nothing is
held). A message with files can't go into the held process, so its button reads **Send now · stops
the background work**. It posts `?stop=1` and sends the message as a new run, as upstream's Send
anyway does:

```
[KIT] <session> sent its queued message into its held run
[KIT] <session> sent its queued message, which has files, as a new run
```

## Waiting on background work

When a turn ends with a background shell or a Monitor still running, CloudCLI holds the CLI's
stdin open so the work can report back in a follow-up turn. Three things make that hold useful:

- **It lasts as long as the work said it needs.** Upstream's floor is 30 minutes. A turn that
  armed a longer Monitor or background Bash gets a hold of its `timeout_ms` or `timeout` plus two
  minutes (4 hours for a `persistent` Monitor), bounded at 4 hours, and the CLI is given the same
  bound. The timer measures silence, so a Monitor that keeps reporting is never cut off. The
  bound was an hour, and a 2-hour audit outlived it: once the hold ended, the CLI's stdin was
  closed while the audit ran on, so the process could take no message.
- **Its countdown is on the [agent map](#the-agent-map)'s pill**, with what is running.
- **How it ended is a line in the transcript:**

  ```
  ● Background work reported back after 4m 12s
  ● Background work never reported back · waited 42m
  ● Continued in the same process · 1 task still running
  ```

  The server sends these as ordinary assistant rows, so an unpatched bundle shows each as the
  sentence it is. They are live only: a reload shows the transcript's own record (the CLI's task
  notifications) instead.

## The agent map

A pill beside the composer's token count. While anything runs it counts the running agents and
jobs, with a green dot and the time the work has left: `2 agents · 1 job · 24m left`. When idle
it shows how many agents the session had, grey, or red if one failed. Clicking it opens the map:

- **Agents**: a tree of who spawned whom, from the main session down. Each shows its name, model,
  context tokens and runtime, sorted working first, then failed, then finished, newest first.
  Click one for its tool calls and notes in order, then the answer its parent got.
- **Active jobs**: running background shells and Monitors, with a status dot, the description or
  command, the type and the runtime; a Monitor's row says when it expires.
- **Recently finished**: jobs that ended in the last 15 minutes, newest first.

Click a job for its output: the last 64 KB, refreshed while it runs, or the whole file (up to
4 MB) on request. A running job or agent has a ✕ on its row and a Stop button in its view; a stop
goes through the runtime's own `stopClaudeSDKTask`.

**The countdown.** While the process is held for background work (see
[above](#waiting-on-background-work)), the pill counts down to the end of the hold, when the
process is let go and the work with it. Without a hold, it shows the nearest Monitor expiry
(`ends in 12m`). The map's header gives the clock time. The map replaces upstream's strip of
background-task chips at the top of the transcript, which the theme hides.

**Where the data comes from.** The server reads the session's transcript and
`<session>/subagents/agent-<id>.jsonl` with its `.meta.json`, and asks the runtime's task tracker
what is still running:

- Work counts as running only while the tracker holds it, and whatever the tracker holds is
  listed even when no transcript line explains it.
- Everything is built on the server, so a page reload loses nothing.
- Reads are incremental: a poll reads only what was appended (a 260 MB transcript takes about 2 s
  the first time, milliseconds after), and the readers are evicted least recently used first.
- A job's output is read only from the path its own transcript gave, and the panel sets every
  value as text, never markup.

**The pill follows the session on screen.** A switch is noticed when the page re-renders for it,
so the last session's pill goes at once, and an answer that arrives late for it is dropped. A
failed poll keeps the last map; the server logs why, once per change
(`[KIT] agent map <id>: …`). One poll per session is out at a time, every 3 seconds while the tab
is visible.

The kit owns both files, so the minified bundle is not touched for this: `agents/kit-agents.js`
is installed as `dist-server/server/kit-agents.js` and mounted at `/api/kit/agents` behind the
app's own `authenticateToken`, and `agents/ide-agents.js` is served as `/ide-agents.js`. The only
upstream edit is the import and mount in `server/index.js`.

## Clickable paths

```bash
CLOUDCLI_LINKS=0 cloudcli-start     # both halves off
```

A path in a message becomes a link that opens the file in the editor panel, as upstream already
does for a markdown link to a file. One rehype plugin hands upstream's own link handler the shape
it knows: path-looking text becomes a link, and an inline `code` span that is wholly a path is
wrapped in one and still renders as the chip it was. Fenced code blocks are left alone.

- **In prose**, a path is an absolute or `~/` or `./` path, a relative path with an extension, a
  bare filename with a known extension, or anything with a `:line` suffix.
- **In backticks**, any path with a slash, plus those filenames.

So `and/or`, `24/7`, `Math.min`, `2.1.235`, `Node.js` and mime types stay text. A wrong guess
costs a pane saying the file is not there, which is why a path in backticks gets only a pointer
and an underline on hover, not a colour.

**`~/` paths open.** Upstream's reader takes an absolute path under the workspace root, `/tmp`,
the temp directory or `~/.claude/projects`, but `~/notes/review.md` is not absolute to node, so it
came back *File not found*. The patch expands a leading `~` before upstream's own checks. Writes
are untouched, so a file outside the project opens but does not save.

## The token counter

- **Only a complete reading is published.** A mid-turn frame without its cache fields reports
  only the uncached remainder (2 tokens against a warm cache), and a message the CLI writes
  itself carries zeros. The counter takes a frame only when both cache fields are present and the
  prompt is above zero, so the last complete reading stands otherwise. Upstream:
  [claudecodeui#1288](https://github.com/siteboon/claudecodeui/pull/1288).
- **No reading shows a dash**, not `0 tokens`.
- **A compaction moves it at once.** A compaction's boundary carries the new size
  (`compact_metadata.post_tokens`), and both the live stream and the history reader take it, so
  the chip says `18k` right after `724k → 18k`, and a `/compact` turn reads its own result.

The window it measures against is `CONTEXT_WINDOW` (default 160,000); the unit sets 1,000,000.

**Sessions auto-compact near 400K**, as the CLI and VS Code now do on 1M models. The CLI gives
that default only to the entrypoints it knows, and CloudCLI's (`claudecodeui`) is not one of them,
so the kit passes `CLAUDE_CODE_AUTO_COMPACT_WINDOW=400000` to the CLI. Set that variable in the
unit to choose another window (`1000000` restores upstream's behaviour).

## Worktrees

```bash
CLOUDCLI_WORKTREES=0 cloudcli-start     # one project per worktree, as upstream builds it
```

**Every checkout is folded under its repository.** The projects list reads all of a repository's
worktrees as one list of sessions, newest first, with the worktree named on each row:

```
▾ acme-server
    ● fix the flaky test     .wt-1      2m
    ● cache size probe       .storage   1h
    ● tidy the teardown                 3h
```

Discovery is git's (`rev-parse --git-common-dir`, `worktree list --porcelain`), so a tree made
with a plain `git worktree add` is included with no project added for it. The answer is cached for
3 seconds, and the cache is rebuilt whenever a project row appears that it was not built from. A
session in a **worktree that was removed** stays under its repository: a path that no longer
exists is attributed to the longest repository path it extends, with a separator after it
(`acme-common` does not claim `acme-commonwealth`). Live paths, and paths from another machine,
are never reclassified this way.

**A new session picks its checkout.** In the panel a new conversation opens with, under the
model card, a picker lists every checkout still on disk with the branch it has out, and is re-read
each time it opens. The choice sets `cwd` for that first send only; a repository with one checkout
shows no picker.

**Everything follows the fold:**

- The live update for a session names the repository and carries the worktree label, so a new
  worktree session appears in the right place, badged, without a reload.
- The header above the transcript takes the session's title and worktree from those updates too.
- The Conversations tab, the archived list and deep links carry the repository's project id; the
  row still says `repo.wt-1`. A click on a row whose project is not loaded falls back to the
  project whose sessions hold the id.
- The workspace (header, Files, editor, Shell, Source Control) runs in the session's own checkout,
  and the header names it (`repo.wt-1`).

## Sessions

**A session is filed under the directory its transcript belongs to.** Upstream takes the first
`cwd` in the transcript, which for a session resumed from another machine is that machine's path.
Claude names a transcript's directory after its cwd (every character that is not a letter or digit
becomes `-`), so the patch takes the first `cwd` that encodes to that name, and keeps the first one
when none does. A folder chosen from the folder chip (below) outranks all of it.
`CLOUDCLI_SESSION_CWD=0` turns it off. A project row left empty stays until you delete it in the UI.
The kit writes `auth.db` only through the app's own session upsert, when the folder chip moves a
session.

**A resumed session runs where it lives.** The server takes a resumed session's directory from its
own row, not from the browser, and logs a mismatch (`[KIT] <id> runs in <home>, not <sent> as
sent`); the worktree picker's choice reaches only a new session. A session whose directory no longer
exists is refused before anything is spawned:

```
This session's directory no longer exists: ~/workspace/repo.wt-2. Pick another folder from the
folder chip under the prompt, or start a new session in a checkout that still exists.
```

**The folder chip moves a session to another folder.** In the chat header, right of the title, in
place of the checkout's name, it shows where the session's next turn runs: the folder's name and its
branch, struck through when the folder is gone. Click it for the repository's worktrees, or type any other folder (with completion).
It is for a session that should go on in another worktree, one started in the wrong tree, and one
whose folder was removed.

> **Not yet tried in use.** The checks cover the routes, the filing, the resume and the chip, and
> the chip's look has been checked in the browser, but no session has been moved through it in the
> live UI yet.

- **Nothing on disk moves.** The transcript stays where Claude wrote it, as `cd <dir> && claude -r
  <id>` would leave it. The kit keeps the choice in `~/.config/cloudcli/session-cwd.json` (Claude
  session id to folder); the next turn runs there, and the sidebar files the session under it.
- **Another repository moves the row there.** The page reloads with the session under its new
  project. In a terminal, `claude -r` still lists it under the repository it started in.
- **A live process keeps its folder**: a turn already running, or one held open for background work
  (a message, or a steer, goes into it). The chip marks the new folder "after the current process"
  until a process started after the move takes over. Claude sessions only.
- **The choice outranks the row.** The next turn runs in the chosen folder even while a sync racing
  the move still has the row in the old project.
- **A moved session can still be forked.** Upstream's fork hands the SDK the session's folder,
  which the SDK turns into the `~/.claude/projects` directory it looks in, so a moved session's
  transcript was not found there. Patch 33 passes no folder, so the SDK searches every project
  directory for the id; the fork lands beside the transcript it copies.

**A session a terminal has open is not resumed a second time.** The CLI registers each live
process in `~/.claude/sessions/<pid>.json`. Before any turn starts (from the composer, the queue or
the autonomy loop), a live entry for the session that this server did not spawn is a refusal, with
the pid and tmux pane to go to:

```
Not sent: this session is open in a terminal CLI, pid 12345, tmux main:@0.%0. Sending from
here would start a second agent on the same conversation, working the same files. Send it in
that terminal, or exit the CLI there and send it again here.
```

Ancestry tells the server's own runs apart, and the kernel start time guards against a reused pid.
`CLOUDCLI_TERMINAL_GUARD=0` turns it off.

**A run starts in the session's saved permission mode.** When the page opens a session, it restores
the mode it stored locally, then the server's answer once that arrives. A message sent in between
carried the stale mode, and since every send saves its mode, one stale `default` stuck: a session
set to auto asked for every tool until auto was picked again. Every mode switch in the page saves
to the server first, so the saved mode is the latest choice, and a send carrying another one runs
in it instead (patch 35, `node launcher/saved-mode-check.mjs <package dir>`):

```
[KIT] <session> sent default; runs in its saved auto
```

## Conversations in recency order

Upstream fetches the Conversations tab once and folds in only renames, so a conversation that just
got a message stayed where it was. The tab now takes each row's `lastActivity` from the live session
updates the projects list already receives, adds new sessions, and sorts newest first. An old
session the projects list happens to carry is not added, and when nothing moved the list does not
re-render.

## The Reviews tab

The PR Reviews plugin runs one session per PR, and upstream's Conversations tab lists every
session, so about half of it was reviews. A **Reviews** tab now sits right after Conversations,
with the git-compare icon. It lists the review sessions, newest first, with the same rows, click,
rename and archive as Conversations, and Conversations lists everything else. A review session is
one whose folder ends `.pr-review.<N>`, the worktree the plugin makes for each PR. The rule is
`/\.pr-review\.\d+$/`, once in the browser and once in the server. It reads the session's own
folder, so a review session folded under its repository (see [Worktrees](#worktrees)) still counts.

- **Paged and searched on the server.** The feed and the search take `kind=reviews|conversations`.
  The feed pages that set alone, so a page of either tab is full. The search reads only that set,
  for titles and transcripts alike. With no `kind`, both routes return everything, as upstream
  does.
- **Live updates stay in their own tab.** Each feed row carries its session folder. The live
  update ([Conversations in recency order](#conversations-in-recency-order)) derives the folder
  for a session it adds, and each tab drops rows of the other kind. A review never pops into
  Conversations, and a conversation never pops into Reviews.
- **Unchanged.** Projects still lists review sessions under their repository, badged
  `.pr-review.<N>`. Running and Archived are as upstream has them. A merged or closed PR's
  session is archived, so it shows only in Archived. Pinned sessions stay in Conversations'
  pinned section, and a pinned review is also listed in Reviews, which has no pinned section.
- **On a narrow sidebar**, five tabs don't fit. Running and Archived move into the tab strip's own
  "…" menu, and the Conversations label is cut short.

It is patch 2 (31) in the browser and patch 31 in the server (the search service, the sessions
service and the providers routes). The browser half is live on a reload, and the server half on
the next server start. Until then, Conversations still lists the reviews, and Reviews shows only a
review that becomes the newest session after the reload. `node launcher/reviews-tab-check.mjs <package dir>` checks both
halves.

## A time on every reply

Upstream shows a message's time only when it is not grouped with the row before it, so a reply
after a tool call had none. Every reply's footer now shows its time beside the model label, as the
VS Code extension stamps each prompt and response. Tool rows have no footer and stay unstamped. A
time from another day has its date in front (`Nov 23, 3:42:15 PM`), with the year only when it is
another year's, and the user-message and reply times show the full date on hover.

## Autonomous sessions

```bash
cloudcli-autonomous <session-id> --until 'monday 09:00' [--cost 50] [--permission auto]
cloudcli-autonomous --list
cloudcli-autonomous --stop <session-id>
CLOUDCLI_AUTONOMY=0 cloudcli-start          # no loop, no route, no chip
```

A CloudCLI run lives in the server's memory, so a crash, an upgrade or a restart ends the work,
and a session left over a weekend can sit idle from Friday evening. An **armed** session is kept
moving instead: every pass, if it is not running, it gets a turn asking it to continue. A killed
run is recovered the same way, because the transcript is the state.

**Arm it from the session's ⋯ menu.** *Keep working while away…* is an item in each session's
options menu, in both sidebar tabs and the mobile row's sheet (patch 2 (32)); once armed it reads
*Stop working while away*, and the row shows a ⏱ that stops it on a click. Its dialog asks when
you are back, which permission mode the turns run with (`auto` is the
one that suits being away; the others are spelled out, including that an unanswered prompt is
denied after 55 seconds), and shows the exact turn that will be sent, as the server builds it.
From the CLI, `--permission` sets the mode, and without it the turns run as `default`, which asks.

**The turn tells the agent it is unattended**: the user is away until the stated time and will not
answer, decide what you would have asked and say which way you decided, check the disk before
redoing anything that writes, report milestones to Slack (not that you were nudged), and end with
`KIT-DONE` when finished or `KIT-BLOCKED` when you cannot go on. Either sentinel disarms the
session, as does a session that no longer exists, or a turn that ends on *Permission request timed
out*.

**Guards:** at most one nudge a minute per session, and a spend ceiling (`--cost`) on the key's
cycle spend since arming, read from the Cost report's json. The kit posts one Slack heartbeat a
day per session (turns run and spend since arming), and a last report when the session stops.
Each nudge carries the tool allow-list from your preferences, read fresh, because CloudCLI keeps
no server-side copy of it.

The state is `~/.cloudcli/kit-autonomy.json`, read on every pass, so arming takes effect within a
minute with no restart. The loop rides on the scheduled-message dispatcher, and the chip's route
on its router, behind `authenticateToken`. It does not restart the server (`Restart=always` on the
unit does) and does not widen permissions.

## The Cost tab

A LiteLLM proxy bills per token, and CloudCLI does not know it. `cloudcli-cost`
([`cost/litellm-cost.sh`](cost/litellm-cost.sh)) queries the proxy and writes one standalone page,
arranged around the **budget cycle**: where the cycle stands against its cap for your keys and for
the team, the burn rate and where it lands by reset; today, yesterday and the week; a table per key
and per model within the cycle, with token and cache figures; and a month-by-month table for the
trend.

**Two sources, named on the page.** The counters (a key's or team's `spend`) are live and are what
a cap is enforced against. The daily ledger is the only source per day or per member, and runs a
few percent under the counters. Your keys are one table joining both: cap and remaining from the
counter, today and the week from the ledger. A key rotated inside the cycle keeps its ledger figure,
marked `· ledger`. The cycle is `budget_reset_at` minus `budget_duration`, from the team when it
has a budget and from your keys otherwise.

**The team, per member**, over every key billing against it. The ledger names keys by alias, so an
alias is matched to a member only by a narrow, stated rule (the alias up to its first separator
against the email's local part), and only when exactly one member matches; anything else stays its
own row. Another member's cap needs an admin key, so it is not shown.

| | |
|---|---|
| `~/bin/cloudcli-cost` | writes `dist/cost.html` and `dist/cost.json`. Picks its key afresh on every run: the token file (`LITELLM_TOKEN_FILE`), `LITELLM_TOKEN`, the `ANTHROPIC_AUTH_TOKEN` in Claude Code's `settings.json`, then the environment, taking the first the proxy does not refuse. The token goes to curl over stdin, so it never shows in `ps`. `--which-key` names the source it would use; `LITELLM_TEAM_ID` picks the team when the key has several |
| the **Cost** tab | a plugin that frames the page, says how old it is, and reloads it every minute |
| the footer chip | today's figure and the cycle, above Settings (see [Sidebar and composer](#the-sidebar-and-composer)) |
| `cloudcli-cost.timer` | rewrites both files every 5 minutes |

A failed run retries each request once and keeps a report younger than 30 minutes, because the
proxy reports its own upstream trouble as `Authentication Error`. The launcher writes a report at
every start too (`CLOUDCLI_COST=0` skips it, `CLOUDCLI_COST_OUT` moves the page).

The tab is an iframe, because the page brings its own stylesheet, and the theme is passed in its
URL. Every value from the proxy is HTML-escaped as the page is written. The plugin is copied, not
cloned, into `~/.claude-code-ui/plugins/cost/`, so re-running `install.sh` is how a change arrives.
**This part never goes upstream**: CloudCLI has no business knowing a LiteLLM ledger, which is why
the report is a file the app serves rather than a route it implements.

## Reporting to Slack

`cloudcli-slack-report` ([`notify/cloudcli-slack-report`](notify/cloudcli-slack-report)) posts a
headline, a status line and a short detail block to a **Workflow Builder webhook trigger**:

```bash
cloudcli-slack-report -t "Tests failed" -m ":x: 2 of 47 failing" \
  -s "- both failures are in auth/session, not the new code
- token refresh 401s since the clock-skew change"
cloudcli-slack-report -n ...        # print the payload, send nothing
```

`-t` and `-m` are required; `--help` lists the rest. Repo and branch come from the git checkout, so
outside one pass `-C DIR`. Only `-s -` reads stdin. `SLACK_REPORT_URL` holds the trigger URL; with
none set, `-n` still works and a real send exits 3.

**The trigger declares five Text variables**: `title`, `message`, `summary`, `repo`, `branch`.
Every declared variable must arrive non-empty, so the command fills `n/a` or `—` rather than send a
blank. Style the message in the workflow editor: a variable keeps newlines and `:emoji:` but not
`*bold*`.

**The shape is enforced.** `-m` is one line of at most 14 words; `-s` is at most 5 bullets, each
starting `- `, of at most 12 words. Anything else exits 2 and names the line, rather than
truncating. [`notify/test-cloudcli-slack-report`](notify/test-cloudcli-slack-report) covers it.

**`{"ok":true}` means accepted, not delivered.** A workflow step can still fail; its run history in
Slack says why (usually a declared variable that arrived empty).

**The skill**, [`skills/reporting-to-slack/SKILL.md`](skills/reporting-to-slack/SKILL.md), is
installed per user, and its description matches reporting situations only (a finished run, an
unattended job, an explicit ask), not every mention of Slack.

## PR Reviews

A plugin tab that reviews other people's open PRs on the repos you watch, so a pending review is
waiting for you in the morning. It polls GitHub, and for each PR that is new or has changed it
makes a worktree at the PR head, opens a CloudCLI session in it, and has the agent write a draft.
The plugin then puts that draft's comments on GitHub as a **pending** review under your account, and
at the end of the run [publishes it](#publishing) as a comment review, with every AI-written comment
marked as such. A review of a PR by an outside contributor is held until you press **Publish**. Open
the session from the tab to talk to the agent, and edit a held draft in GitHub as you like. Your
edits are kept: the plugin tells yours from the agent's and merges on the next run. The review sessions are listed in the sidebar's [Reviews tab](#the-reviews-tab), not in Conversations.

Every finding is a review comment, so nothing meaningful lives only in a summary: on its line, or,
for a general point, a file-level comment at the top of the most relevant file. A comment on a line
that isn't in the diff becomes a file-level comment on that file, starting `(line N)`. One on a file
outside the PR is refused, and the agent's one retry is told to move it to the most relevant file
in the diff.

The agent writes two summaries. The **brief** is for you alone, and never goes to GitHub: what
the PR does and why, how it is put together and where to start reading, what to look at closely
when you review it yourself, and what it checked against the `development` and `tests` skills, with
the commands it ran and their results, or that the run was read-only. The **PR summary** is for the
author: short, and only what they can act on (what to change, or a decision to make), and only what
is new since the last published review. It is empty when it would change nothing the author does,
which is often. GitHub won't set the body of a pending review that has none, and drops an API-set
body on submit (community discussions #188646, #213043, #213044), so the plugin never writes the
draft's body: the PR summary becomes the review's body when it is published, passed to the submit
itself. Both summaries are kept in the plugin's record (`brief.md` and `summary.md`). The chevron left of a
PR's row opens them, one PR at a time. A pending-review row's detail always says why it is not published:
`held: …`, `publish failed: …`, `not published: press Publish` (something waits in the draft, as
after Apply from session, which never publishes), `a draft of yours is open on GitHub`, or `nothing
published yet: no review of yours on GitHub`. A run that leaves nothing to publish keeps a published
PR published. The panel holds: "Doubts on your comments" when the agent doubts any of yours
(see [Publishing](#publishing)), as `path:line: why`, then "In your pending review" while a draft
waits to be published (each comment's `path:line`, whose it is and its first line), then "For you",
then "For the PR" with a **Copy**
button, or "No PR summary needed: the comments say it all".

The tab is a compact list in GitHub's dark colours, one line per PR: a state icon (open, draft,
merged, closed), the title, its number and author, pills for the priority, `Approved`, the merge
state, the mode, `imported` and the run status. A blue dot before the title marks a PR the tab's
badge counts: open, not a draft, and either at `pending-review` (a held review, a failed publish,
or a draft of yours) or `agent-approved`. That green pill means the agent would approve the PR as
it stands (its block's `agentApproved`, judged on every run; a block that approves while the draft
still holds a Minor, Major or Critical finding, the agent's or yours, or while one already published
is open, on current code, and unanswered by anyone else, is sent back): it never approves on GitHub, and
neither does the plugin, so the PR waits for your own review and approval. It holds for the commit
the agent judged, goes when new commits wait for a run, and clears once you approve that commit. The row's actions (Open session, the log, Apply
from session, Publish, Review now) are in its **⋯** menu on the right, so they take no width; a
click outside it or Esc closes it. The merge state
is GitHub's: `needs rebase` (conflicts with the base), `behind base`, `checks failing` or `blocked`,
and nothing when the PR is clean; GitHub works it out lazily, so a new or just-pushed PR shows its
state from the next poll. A PR is approved when GitHub's
review decision says so, or, on a repo whose rules require no review (where that decision is always
empty), when a reviewer's latest review approves and none asks for changes (one read-only GraphQL
query per repo per poll). The same query tells a reviewed PR's
`pending-review` (a draft of yours with something in it is open, or you never submitted a review)
from `published-review` (no draft is open and you have submitted one); a run that adds comments
opens a draft, so it is pending again until that draft is published. A re-run that changes only the
summaries stays published.
Each repo lists waiting PRs first, then pending-review, published-review, approved, and drafts last.
Approval and publishing only change the display: new commits or discussion still get reviewed.

Inside each of those groups, the most important PR comes first. The agent ranks every PR it
reviews by how important its change is, never by the state of the review: `P0` (critical: it fixes
a security hole, data loss or an outage, unbreaks `main` or a release, or unblocks waiting work),
`P1` (a core feature or fix on the critical path, or a change much else depends on), `P2` (an
ordinary feature, fix or improvement) or `P3` (docs, tests only, tooling, cosmetics, or a refactor
that changes no behaviour), with a one-sentence reason saying what the PR does that makes it that
important. It judges again when the PR's scope changes. A priority given on an older scale is asked
for again by a rank turn (below). The priority
pill comes right after the title (P0 red and P1 orange filled, P2 yellow, P3 muted), and hovering
it shows the reason (it is the pill's accessible label too, as `P1: <reason>`). An open PR not
ranked yet shows a dashed `P?`, whose tooltip says whether the agent ranks it shortly or on its next
review, and goes last in its group. Ties go newest PR first, as GitHub lists them. A merged or
closed PR keeps its last priority, but that section stays ordered by when it ended.

A PR built on another open PR (it carries that PR's commits, because it was branched off it rather
than off its base) is not ready for your review: a grey `depends on #N` pill, linked to that PR,
says so. Such a PR sorts with the drafts, and the badge doesn't count it. The agent still reviews it, but only
its own commits (the plugin gives it `own.patch`, the diff after the last commit it carries), and
the review body says the changes from #N are reviewed there. The poll reads each open PR's commits
(one more field in the query it already makes) and finds the dependency itself, even on a PR of
yours. Of two PRs that share commits, the one that has all of them, or else the older, is the one
depended on. When #N is squash-merged the pill turns to `rebase after #N` until the PR no longer
carries those commits; a rebase, or a merge that puts them on the base, makes it ready.

Next to the priority, an effort pill says how much focus a review of the PR takes, so you can pick
one to fit your energy: `easy` (green: docs, config, a mechanical change, or a small contained fix),
`medium` (ordinary focus: logic across a few files, or one new idea) or `hard` (purple: concurrency,
security, a protocol or storage format, subtle invariants, or a design to judge). The agent judges
it from how hard the change is to understand and verify, not its size alone, and its one-sentence
reason is the tooltip. A review block without it is still valid; the rank turn asks for it, as it
does for a missing priority, so a PR reviewed before the effort existed gets one. It doesn't change
the order. An open PR with no effort yet shows no pill.

A PR reviewed before the priority existed would wait for new commits or discussion to get one, so
the plugin asks for it in a **rank turn**: one short message to the PR's existing session, which
gives the scale from the review prompt and asks for just the `priority` and `priorityWhy` pair,
judged from the review it already did. It costs one short turn per unranked PR, once. A rank turn
goes only to a reviewed PR with a session CloudCLI still has and no review due. It runs in the
PR's own mode, through the same one-at-a-time queue, only when no review is ready to run, and
the per-PR interval doesn't apply to it. The row shows `running` with `ranking` under it. It prepares nothing,
writes nothing to GitHub and skips the skill check: only the priority lands on the PR's entry. A bad
reply is asked once more. A busy session (409) is asked on the next poll, and any other failure
waits an hour (`rankFailedAt`). A fresh answer without a valid
priority, or without a brief, counts as bad output, so the agent is asked once more. A block from
before the priority or the brief existed (a saved answer, or one that **Apply from session** finds)
still applies, and the PR keeps the priority and the brief it had. A session briefed with the older
prompt gets the new one in full on its next run, and is told that a point an earlier run put only
in its summary becomes a comment now.

The tab re-reads the plugin's status every 30 s. **Refresh** polls GitHub now (a poll already in
progress isn't started twice; the button says `polling…`). Each row's **Review now** queues that PR
to run next, past the per-PR interval once, and asks the agent even when nothing changed; it is off
for rows that are running, merged or closed, and the row says `queued` until its run starts. A
skipped row has **Review anyway** instead (below). It
also re-runs a PR held by a partial write. A row with an open draft has **Publish** (below). The
buttons refuse while a `--once` is reviewing.

When you keep talking to the agent in the PR's session and it ends a reply with a new review block,
the row's **Apply from session** writes that block (the newest one in the transcript) to the
pending review and says what it applied, or why not, in the row. It never calls the agent. It goes
through a run's own steps: a fresh read of the PR and the draft, safety rule 2, the same checks
against the draft, the secret scan, a backup and the change log. It writes nothing when the block
is the one last applied, fails a check, or edits or removes a comment that changed since the
agent's last view of the draft (comments carry no edit time, so it compares their text). It is off
while the row is running, queued, merged, closed or skipped.

A PR that leaves the open list is looked up once (read-only) and shows as `merged` or `closed`.
Either way the plugin puts it away, once, in order, through the Agent API routes launcher
[patch 29](#how-the-patching-works) adds:

1. Its sessions, the one it opened and an earlier one it imported (one you started by hand
   included), move to the repo's clone, as the folder chip would move them.
2. Its worktree `<clone>.pr-review.<N>` is removed, with the refs it was checked out from
   (`refs/pr-review/<N>` and `<N>-base`). A worktree with uncommitted work (a change to a tracked
   file, or an untracked file that isn't the plugin's own `.pr-review/` or
   `.claude/settings.local.json`) is kept, and the row says `worktree kept: uncommitted changes`.
   No other worktree is ever touched.
3. The sessions are archived.

Each step is recorded, so one that fails is retried on a later poll from where it stopped. A PR
that reopens gets it all back in reverse: the worktree is recreated, each session moves back to
where it was and is restored, and the PR doesn't run until that is done. `pruneDays` (7) after the
plugin first saw it end, a PR that is still merged or closed is forgotten: its sessions are removed
as the sidebar's Delete removes them (transcripts included), its worktree goes unless it holds
uncommitted work, and its refs, its record in `~/.local/share/cloudcli-pr-review/prs/` and its state
entry are deleted. Seen again after that, it is a new PR. The tab lists merged and closed PRs from
every repo in one section at the bottom, newest end first, each with its repo and when it will be
removed. When a route isn't loaded yet the tab says `patch 29 (archive, move and remove sessions
through the Agent API) is missing`, and each later poll tries again.

The agent is asked only when something changed. Its last valid answer is kept in the PR's record
(`answer.json`) until some of it lands on GitHub. So when a run fails after the agent answered (a
failed write, or a draft you edited during the run), the next run applies that answer without
asking, as long as the PR head and its discussion are as the agent saw them and the answer still
validates against the draft as it is then (none of the comments it edits or removes has changed
since). Otherwise the agent is asked, and told the real reasons. An answer that held a secret is
never applied: the agent is asked again, told which key. When the plugin restarts during a run (it
does when you toggle it in Settings > Plugins), the Agent API run goes on inside CloudCLI. The next
run looks for its answer in the session's transcript (read-only) before asking, and while that
session is still busy its 409 keeps the PR waiting for a later poll.

The agent reviews with the repo's own `pr-review`, `development` and `tests` skills and
`ponytail:ponytail-review`, invoked with the Skill tool before it reads the diff, and writes in the
`pr-review` skill's format: Major 🔴 / Minor 🟡 / Nit 🔵 labels, ✅/⚠️/❌ assessments with **Why:** and
**Recommendation:**, `suggestion` blocks and `<details>`, "we" language. Its findings from all four,
ponytail-review's included, are comments, and a comment from a convention names it. The brief has
`### What it does`, `### How it is built`, `### Look closely at` and `### What I checked` sections.
The skill's local review document goes to the run's context dir as `PR_<N>_REVIEW.md`. After a valid
answer, the plugin reads the session's transcript for the Skill calls since its last compaction (a
skill Claude Code carries over a compaction whole counts too). If one of `requiredSkills` is
missing, it sends one follow-up in the same session asking the agent to invoke it and revise the
block. Still missing after that, the review is written anyway and the row says `skills not used: …`;
with no transcript to read it says `skill check skipped: no transcript`. A repo skill is required
only where the session's folder has it; a plugin skill (`plugin:name`) always is. A saved answer
applied without asking the agent is not checked.

Every review can read the other repos of its PR's org (for Chaguar, all its repos that aren't
archived, a new one included once it exists), at their default branch's tip. They are the plugin's
own shallow copies in `~/.cache/cloudcli-pr-review/repos/<owner>/<repo>`, never your checkouts,
refreshed before every run and put back exactly, so nothing a run changed in one outlives it. The
run's `settings.local.json` opens them as `additionalDirectories` and denies `Edit` and `Write`
there, and `pr.md` lists each with its commit. A copy that can't be refreshed is left out of that
run, which goes on without it, and the run's details say so.

Config is `~/.config/cloudcli/pr-review.json` (mode 600, read again on every poll). `install.sh`
seeds it once and never overwrites it. The tab's **Settings** opens a panel in place of the list
for the settings below that you'd change: where each repo's review skills come from, publishing,
the schedule, the trusted associations, and the ignored authors, skipped labels and required
skills. **Save** checks every value first (one bad value saves nothing and is named in the panel),
writes them into the file, still mode 600, without touching its other keys, and uses them at once.
The API key never reaches the page (the panel says only whether it is set), and the repos and
their clones are shown but changed only in the file. A refresh doesn't redraw over the open panel.


| Key | Default |
|---|---|
| `repos` | `owner/repo` mapped to your clone, for example `"Chaguar/committer": "~/workspace/chaguar-committer"` |
| `apiKey` | `""`: create one in Settings > API & Tokens |
| `cloudcliUrl` | `http://127.0.0.1:3001` |
| `pollMinutes`, `perPrMinMinutes` | `10`, `60`: the poll interval, and the least time between runs of one PR |
| `pruneDays` | `7`: how long a merged or closed PR stays before its sessions, worktree and record are removed |
| `model` | `opus` |
| `trustedAssociations` | `OWNER`, `MEMBER`, `COLLABORATOR` |
| `allowAuthors` | `[]`: authors with no commit in the repo yet whose PRs are reviewed anyway (read-only); **Allow** on a row adds one |
| `ignoreAuthors` | `coveralls` |
| `promptFile` | `null`: a replacement for [`review-prompt.md`](pr-review/plugin/review-prompt.md) |
| `secretFiles` | `~/.config/secrets.sh`: `KEY=VALUE` files whose secret-named values join the secret scan |
| `requiredSkills` | `pr-review`, `development`, `tests`, `ponytail:ponytail-review`: the skills a run checks the agent invoked; `[]` turns the check off |
| `autoPublish` | `true`: publish a review when it ends, a read-only one too; `false` holds every review for **Publish**. A review of your own PR is always held |
| `skipLabels` | `["go"]`: repo labels the agent never picks and the plugin never adds (`go`, Dependabot's "Pull requests that update go code", fits every PR of a Go repo) |
| `skillsFrom` | `{}`: per repo, where the review skills come from: `"base"` (the default, the base branch as it is now) or an open PR's number, such as a PR that updates them (`{"Chaguar/committer": 997}`). Once that PR is no longer open, the base branch is used |

The review skills are every skill in the repo's `.claude/skills` (`pr-review`, `development`,
`tests`, and those they call, such as `doc-audit`), and a run uses the copy you choose, not the PR's. A PR branched before the skills changed would otherwise
be reviewed with its own old copy, even after the update merged. For each run the plugin puts that
copy in place of the PR's in its worktree (`git checkout <ref> -- .claude/skills/<name>`), and
puts the PR's own back when the run ends, so the worktree is clean between runs. `pr.md` tells the
agent that `git status` shows them as changed and that they aren't part of the PR. A skill the
chosen copy lacks stays as the PR has it, and a PR that changes such a skill is still held for
**Review anyway**. Since the PR's copy of the other skills never loads, a PR that changes only
them is not held. When a run's skills differ from those of
the PR's last review, the run's message says so and asks for the whole PR to be reviewed again with
them. **Review now** on a PR re-runs it that way.

The PR is untrusted input, so:

- **No review for an author who isn't a contributor yet**, unless you allow them. A PR whose
  author is `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER` or `NONE` (no commit in the repo) and not in
  `allowAuthors` starts no agent work: no run, no rank turn. Its row says `not a contributor`
  and has **Allow <author>**. After a confirmation, that adds the author to `allowAuthors` in the
  config and queues the PR, and their other PRs are queued too. An allowed author's PRs run
  read-only like any untrusted one, and their reviews publish when they end. A PR reviewed before its author was blocked keeps its review,
  but its new commits start nothing. Your own PRs never wait, and **Settings > Lists** edits the
  allowed authors.
- **Auto mode only for trusted authors.** A PR whose `author_association` is in
  `trustedAssociations` runs in `auto` (it can build and test); any other runs in `default`, where
  only reads and your own allow rules run. The worktree's `.claude/settings.local.json` then also
  denies `Bash`, `WebFetch`, `WebSearch`, `Edit`, `Write` and `NotebookEdit`, so they fail at once
  instead of waiting on an approval nobody gives. If you continue a read-only session yourself,
  `Bash` stays denied in that worktree until you edit its `.claude/settings.local.json`.
- **A PR that touches `.claude` or `.mcp.json` is skipped**, whoever wrote it, because its
  hooks would run in the session. The check reads the commit checked out in the worktree, before
  the plugin writes anything there. The row's **Review anyway** overrules it after a confirmation
  that names the files: the PR is reviewed with its own Claude files, as they are. Later commits
  run without asking while every Claude file the PR touches stays as you allowed it (the plugin
  keeps each file's git object id). A push that edits one of them, or touches a new one, is
  skipped again, naming only those. A worktree held behind by uncommitted changes is always
  skipped.
- **The plugin is the only writer to GitHub, and only to its own pending review and the PR's labels.** The agent produces
  text; it is told never to touch GitHub, and the worktree denies it `gh` (the repos' own
  `pr-review` skills, which the prompt asks it to use, end by posting with `gh`). The plugin
  writes the draft's comments, then submits that review as a `COMMENT`, with the agent's text
  marked (see [Publishing](#publishing)). On a PR's first published review it adds labels: the
  priority one, unless the PR has one, and those the agent picked from the repo's own. It never approves, requests changes or posts anything else.
- **A secret scan before every write.** The API key and the `gh` token must not appear in the
  draft or either summary, nor in the review body and comments a publish posts, nor must the `env` values in `~/.claude/settings.json` and the values in `secretFiles`
  whose key name contains `TOKEN`, `KEY`, `SECRET`, `PASS`, `CRED`, `AUTH`, `URL` or `HOST` (8
  characters or more). A hit fails the run as `secret in review (value of <KEY>)`.
- **The plugin's record of the draft is outside the agent's reach**, in
  `~/.local/share/cloudcli-pr-review/`, and the worktree denies the agent that directory along
  with `~/.ssh`, `~/.config`, `~/.claude`, `~/.claude-code-ui` and `~/.cloudcli`. An imported
  session has no such deny file, so there the scan is the backstop.

To review one PR now, run `node ~/.claude-code-ui/plugins/pr-review/server.mjs --once
<owner/repo>#<n>`. It needs the config, ignores the per-PR interval, still obeys the skip
rule, and publishes as a run does. Only one process reviews at a time: `--once` refuses while the plugin's poller runs (turn
PR Reviews off in Settings > Plugins first), and the poller skips its polls while a `--once` runs.

Checks: `node pr-review/plugin/check.mjs` is offline; `--live` adds read-only calls to GitHub, git
and the session database; `--dom <jsdom dir>` renders the tab. Any working jsdom install will do.

### The fix loop on your own PRs

On your own PR, the row's ⋯ menu has **Assign fixer…**. It lists your sessions, with sessions in the
PR's clone first; pick the one that works on the PR, usually the one that opened it. From then on,
each review of that PR is followed by a request into the fixer's session, sent in `auto` mode and
never waited on. The reviewer and the fixer talk through the plugin, not through your draft: while
a fixer is assigned, the reviewer's comments live in the plugin's `loop-draft.json`, and only its
edits to your own pending comments reach GitHub. Assigning a fixer moves the reviewer's comments
already in your draft into the loop. The request lists the reviewer's comments and your own pending
comments. The fixer:

1. makes the simple fixes, then commits and pushes;
2. hands off with `node ~/.claude-code-ui/plugins/pr-review/handoff.mjs <owner/repo#N> <file>`. The
   file sorts each comment as `fixed`, `disputed` (with the reason) or `waiting` (with the question
   for you);
3. then asks you its questions in plain text and ends its turn.

**External reviewers.** A comment on your PR from anyone else (a review thread, an issue comment or
a review) starts the review at once, past the hourly limit. The reviewer gives its take on each one
that still needs a response: a change is needed, or none is, with its case. The fixer gets the
external reviewer's own words with that take beside them, and decides: it fixes the point or
answers it without a change, writing the reply for the external reviewer in its hand-off, or leaves
it waiting for you. The reviewer then judges the fix and the reply, and may send it back. A pending
reply of your own on an external thread is your answer, and the loop leaves that comment to you.

**When the loop rests** (`fix loop done`, `waiting for you`, paused, or a fixer error), the plugin
writes your draft once, for you to review: the reviewer's comments still standing, with the fixer's
question under each one waiting for you, and the fixer's replies, as pending replies on the
external threads. A reply is marked AI-generated unless the fixer says you gave it the words. An
external comment that waits for you gets no reply. A reply to an issue comment or a review goes in
the summary, for the review body. Nothing reaches an external reviewer until you publish. The row
says how many replies are in your draft, and **Publish replies** in its menu sends them: it takes
the waiting comments out of the draft, submits the draft (your own comments in it go out too), and
writes the waiting comments back. The next loop takes the plugin's comments back out of your
draft; what you edited there stays yours.

The command checks the file at once, adds the commit checked out where it runs, and drops the
hand-off into `~/.local/share/cloudcli-pr-review/inbox/`. The plugin watches that folder. A
hand-off starts the PR's next review at once, past the hourly limit; that review gets
`handoff.md`, removes the comments that are resolved, and leaves the waiting ones. After you answer
the fixer, it hands off again and the loop picks up.

While a request is out, a push or new discussion starts no review of that PR: the hand-off does.
The loop stops when nothing actionable is left: `fix loop done`, or `waiting for you: N comments
need your call`. Waiting for you counts in the badge; a loop that is fixing never does. `fix loop
done` counts only once GitHub says the PR is approved (yours to merge) or while the fixer's replies
sit unsent in your draft: otherwise it waits for the external reviewer, not you. A loop that stopped
starts its round count again when a later review leaves new comments.

While the review runs, a hand-off already in the inbox holds back that review's request: the fixer
has answered, so its hand-off queues the next review, and the request follows that.

- **Pause.** Five rounds without a step from you pause it (`fix loop paused after 5 rounds`), with
  **Continue fix loop** in the menu. A hand-off that resolves a comment that was waiting for you
  starts the count again.
- **Disputes.** A comment disputed twice and kept by the reviewer becomes yours to decide.
- **Push not on GitHub.** A hand-off at a commit GitHub doesn't have yet shows `not pushed: <sha>`
  until the push lands.
- **Faults.** A busy fixer session (409) gets the request again on a later poll, and a gone one
  stops the loop with `fixer session not found`. A fixer turn that ends (or that you stop) with no
  hand-off stops it with `the fixer ended its turn without a hand-off`, so the PR's reviews go on;
  a hand-off the fixer sends later picks the loop up again. A bad hand-off file goes to `inbox/rejected/`
  with its error.
- **What never runs the command.** Review sessions are denied running `handoff.mjs`.

**Unassign fixer** stops the loop, writing what it holds to your draft first.

### Publishing

Your own PRs are reviewed too, as a trusted author's, but their review is only for you: it is
always held (`held: your own PR, press Publish`), so nothing goes out under your name on your own PR
unless you press Publish, and an agent-approved one does not count as needing you.

The review goes out under your account, so everything the agent wrote is marked as AI-written:

- each comment or reply the agent wrote starts with the line `<sub>🤖 AI-generated</sub>`, and one
  of the agent's that you edited with `<sub>🤖 AI-generated, edited by Liran</sub>`, so the author
  sees it before the text. Your own comments get no mark; context the agent adds under one of
  yours goes under its own `<sub>🤖 AI-added context:</sub>` line. The agent never writes the mark:
  the plugin adds it as it writes the draft, so a draft you submit on GitHub yourself is marked too
  (one written before this gets its marks on its next run, or at Publish). Take a mark off in the
  draft and it stays off; keep it on a comment you edit and Publish turns it into the "edited by
  Liran" one. It is never added twice, and a mark at the foot (comments marked before it moved to
  the top) moves up;
- a PR summary goes out as the review body, under the line `🤖 This review was written by an AI
  agent (Claude) and posted automatically from Liran's account. Comments marked 🤖 are
  AI-generated.`, followed by any body you started by hand. With no PR summary there is no body
  (your own, if you started one), so a review that only replies to threads posts no empty comment:
  the marked comments and replies say it all. Should GitHub refuse a comment review without a
  body, it is sent again with that line.

At the end of a run that wrote the draft, the plugin submits it as a `COMMENT` review, never an
approval or a change request. A run whose draft has no comments and no PR summary publishes
nothing. A **read-only** run (an author outside `trustedAssociations`) publishes as a trusted one
does: the author gate decides who is reviewed at all, and a read-only run has no tools to reach a
secret with. With `autoPublish` set to `false`, every review is held
(`held: autoPublish is off, press Publish`). A draft that was open before this change, or that you
started yourself, is published only when its next run writes it, or when you press **Publish**:
loading the plugin publishes nothing. **Publish** (POST `/publish`) asks first, naming the PR ("Publish
this review to GitHub from your account, with the bot marks?"), and goes through the same step as a
run, without the agent. It is off while the row runs or is queued, and refused for a merged, closed
or skipped PR.

Your own draft comments sit in the same pending review, so they would go out with it. So every run
(new commits, new discussion, or **Review now**; your draft never starts one) also audits each of
your pending comments, in the block's `audit`: **agree** (right and worth posting) or **doubt**
(wrong, unclear, unverified or contradicted by the code, with a short `why`). An agree may carry
`context` for the author (evidence, a `file:line`, a failing scenario), which the plugin appends
under your text as `<sub>🤖 AI-added context:</sub>` and the context, leaving your words as you
wrote them. Each run replaces it, an agree without one removes it, it is logged in
`your-comments.log.md` as "AI-added context", and the agent is shown your comments without it.
A run publishes only when every comment of yours in the draft, as it stands at the publish, has an
agree from the latest block; otherwise it is held, on a trusted PR too: `held: the agent doubts N of
your comments`, or `held: N of your comments were not audited` (one you added since, one the agent
edited, or a block from before the audit). A held draft is `pending-review`, so the dot and the
badge count it, and the doubts show in the row's summary and the brief. **Publish** ignores the
audit: you decide. A fresh block needs one verdict for each of your comments it neither edits nor
removes, or the agent is asked again.

The secret scan runs again over the review body and every comment as they stand just before the
publish, since your edits since the run are published too. A failed publish loses nothing: the
draft stays pending as it was, the row says `publish failed: …` with the reason, and **Publish** or
the next run tries again (a mark that landed before the failure is not added again). Once
published, the draft is gone from GitHub, so the plugin drops the PR's `posted.json` (the draft as
it last left it), or the next run would take the agent's published comments for comments you
deleted. It also clears `summary.md`, so a later block without a PR summary can't post it twice,
and records `publishedAt` and the review's id on the PR's entry. The row shows `published-review`
at once, as the next poll does. The next run starts a fresh draft: the prompt tells the agent that
earlier reviews may be published, that their comments are now in the discussion under your account
with the 🤖 mark, not to repeat them, and that the PR summary covers only what is new since the last
published review.

The first published review also labels the PR. Its priority label is `P0` (red), `P1` (orange),
`P2` (yellow) or `P3` (grey), the tab's pill colours, each with the scale's meaning as its
description; the plugin creates a missing one in the repo. The other labels are the agent's pick
from the repo's own (it gets them, with their descriptions, as `labels.md`, without `skipLabels`):
the PR's kind and the components it touches. A name the repo lacks is dropped; the plugin never creates one. A PR that
already has a priority label keeps it, so yours or anyone's choice stands, no label is ever removed,
and the plugin never labels a PR again after that. A failed label leaves the review published (the
detail says `label failed: …`), and every poll tries again, its error in the tab's banner. Each poll
also labels any open PR with a published review, yours or the plugin's, that has none from the
plugin yet. A PR reviewed before labels existed gets them from a rank turn: its session is asked for
its priority and its labels together, from the repo's list.

## Checks

Each check runs against the installed, patched package, so it tests what ships rather than a copy.
After an upgrade, run them all.

| Check | Usage |
|---|---|
| agent map, server | `node agents/agent-map-check.mjs <package dir>` |
| agent pill, browser | `node agents/pill-check.mjs <jsdom package dir>` (any checkout with jsdom) |
| agent map across a reload | `node agents/refresh-check.mjs <package dir>` |
| Agent API sessions (archive, move, remove) | `node launcher/agent-archive-check.mjs <package dir>` |
| autonomy loop | `node launcher/autonomy-check.mjs` |
| autonomy menu | `node launcher/autonomy-menu-check.mjs <ide-*.js>` |
| bash diffs | `node launcher/bash-diff-check.mjs <ide-*.js> <package dir>` (stands down: upstream draws them) |
| counter after compaction | `node launcher/compaction-counter-check.mjs <package dir>` |
| Conversations click | `node launcher/conversation-click-check.mjs <ide-*.js>` |
| session tab | `node launcher/session-tab-check.mjs <ide-*.js>` |
| Conversations recency | `node launcher/conversations-recency-check.mjs <ide-*.js>` |
| plugin tab badge | `node launcher/plugin-badge-check.mjs <package dir>` |
| Reviews tab | `node launcher/reviews-tab-check.mjs <package dir>` |
| `~/` reads | `node launcher/file-read-check.mjs <package dir>` |
| header follows updates | `node launcher/header-sync-check.mjs <package dir>` |
| message into a held run, and into the relay turn's work | `node launcher/held-resume-check.mjs <package dir>` |
| reply times | `node launcher/reply-times-check.mjs <package dir>` |
| wait rows | `node launcher/rows-check.mjs <ide-*.js> <package dir> <transcript.jsonl>` |
| session checkout | `node launcher/session-checkout-check.mjs <ide-*.js>` |
| transcript directory | `node launcher/session-cwd-check.mjs` |
| resumed session's home | `node launcher/session-home-check.mjs <package dir>` |
| session titles | `node launcher/session-title-check.mjs` (stands down on 1.37.14) |
| steer keys | `node launcher/steer-keys-check.mjs <ide-*.js>` |
| terminal guard | `node launcher/terminal-guard-check.mjs <claude-runtime.provider.js>` |
| Stop | `node launcher/stop-check.mjs <package dir>` |
| a send during background work, without the dialog | `node launcher/background-send-check.mjs <ide-*.js>` |
| a run in the saved permission mode | `node launcher/saved-mode-check.mjs <package dir>` |
| fork a moved session | `node launcher/fork-check.mjs <package dir>` |
| full-width chat | `node launcher/theme-width-check.mjs <package dir>` |
| worktrees and the broadcast | `node launcher/worktree-check.mjs <projects-with-sessions-fetch.service.js> <session-upsert-broadcast.service.js>` |
| cost key order | `node cost/key-check.mjs` |
| cost number formats | `bash cost/format-check.sh` |
| Slack command | `notify/test-cloudcli-slack-report` |
| PR reviews | `node pr-review/plugin/check.mjs [--live] [--dom <jsdom dir>]` |
| Mac client | `node client/devproxyd-check.mjs` |
| model names | `cloudcli-model-check --self-check` |

`<package dir>` is `~/.npm-global/lib/node_modules/@cloudcli-ai/cloudcli`, and `<ide-*.js>` is the
patched bundle `index.html` names under its `dist/assets/`.

## Switches

Read on every start; set them in the unit or on the command line.

| Variable | Default | |
|---|---|---|
| `CLOUDCLI_PATCH_ONLY` | `0` | `1` applies everything and exits without starting the server |
| `CLOUDCLI_FRONTEND` | `1` | `0` serves upstream's bundle untouched |
| `CLOUDCLI_STEER` | `1` | `0` drops Enter-steers and the resume into a held run |
| `CLOUDCLI_LINKS` | `1` | `0` drops clickable paths and the `~` read |
| `CLOUDCLI_AGENTS` | `1` | `0` drops the agent map, its route and its script |
| `CLOUDCLI_WORKTREES` | `1` | `0` leaves one project per worktree |
| `CLOUDCLI_SESSION_CWD` | `1` | `0` files a session by its first `cwd`, as upstream does |
| `CLOUDCLI_AUTONOMY` | `1` | `0` drops the autonomy loop, route and chip |
| `CLOUDCLI_TERMINAL_GUARD` | unset (on) | `0` lets the app resume a session a terminal has open |
| `CLOUDCLI_MODEL_PIN` | `claude-opus-5` | the model the aliases run as (the unit sets `claude-opus-5-5`); `none` passes them through |
| `CLOUDCLI_DROP_MODELS` | `fable best` | model options to drop from the menu |
| `CLOUDCLI_COST` | `1` | `0` skips the Cost report at start |
| `CLOUDCLI_COST_OUT` | `$PKG/dist/cost.html` | where the report is written |
| `CLOUDCLI_THEME` | `$CONF/ide-theme.css` | the stylesheet |
| `CLOUDCLI_PREFIX` | `~/.npm-global` | the npm prefix CloudCLI is installed under |
| `CLOUDCLI_CONF` | `~/.config/cloudcli` | where the kit's own files live |
| `CLOUDCLI_AGENTS_DIR` | `$CONF/agents` | the agent map's two files |
| `CLOUDCLI_BIN` | `~/bin` | where `install.sh` puts the commands |

The autonomy loop also reads `CLOUDCLI_AUTONOMY_FILE`, `CLOUDCLI_AUTONOMY_POLL_MS`,
`CLOUDCLI_AUTONOMY_GAP_MS`, `CLOUDCLI_AUTONOMY_FIRST_MS` and `CLOUDCLI_AUTONOMY_REPORT_MS`, which
the checks use to run it fast.

## Notes

- The launcher checks that the server's native modules (`better-sqlite3`, `bcrypt`, `node-pty`)
  load before starting, and prints the `npm rebuild` line if one does not, rather than start a
  server that fails on its first query.
- [`docs/`](docs) holds the two deployment guides; they describe this launcher rather than a copy
  of it.

## Licence

MIT, see [LICENSE](LICENSE), for what this repository contains: the launcher, the stylesheet, the
report script, the plugin, the commands and the docs.

CloudCLI UI itself is AGPL-3.0, and no copy of it is distributed here. Two things are worth stating
plainly, since both are how the kit works: the launcher **quotes short verbatim fragments of
CloudCLI's source** (the anchor each patch matches), and on every start it **edits the installed
package in place** on the machine it runs on. The generated accent rules are derived there too, and
never distributed. If you redistribute the kit, that quoting is the part to take a view on.
