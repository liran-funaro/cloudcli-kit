---
name: patching
description: Use when adding, changing or removing anything the kit applies to the installed CloudCLI package — a patch in launcher/cloudcli-start, a kit-owned file under agents/, the theme, or the check that proves one — and before calling such a change done.
---

# Patching CloudCLI from the kit

The kit never forks CloudCLI. `launcher/cloudcli-start` re-applies every patch to the installed
package on each start, so a patch is an anchor in upstream's code plus what replaces it. Read
the README's [How the patching works](../../../README.md#how-the-patching-works) once. This skill
covers the conventions it doesn't spell out, and the one mistake that ends sessions.

## Never restart the server to try a change

**This session almost certainly runs inside the `cloudcli` service.** `systemctl --user restart
cloudcli`, or `cloudcli-start` without `CLOUDCLI_PATCH_ONLY=1`, ends every CloudCLI session on
the box, yours included, mid-turn. Apply and verify without one:

```bash
./install.sh                    # copies the launcher and agents/, then runs CLOUDCLI_PATCH_ONLY=1
```

The stylesheet is seeded once and then belongs to the user, so a theme change reaches the live copy
only with `./install.sh --force` (it backs theirs up). Ask before you run that.

- **Browser half** (bundle, theme, `agents/ide-agents.js`): live on the next browser reload.
- **Server half** (`dist-server/` modules, `agents/kit-agents.js`): node already has the old code
  in memory, so it lands on the next server start. Say so, and leave the restart to the user.

## Where a change goes

| What it changes | Where | Marker that makes a re-run idempotent |
|---|---|---|
| Browser behaviour | an item `(N)` in patch 2, applied to a content-addressed copy of the bundle | a `_kitXxx` identifier or a `/*_kitXxx*/` comment in the inserted code |
| A server module | its own `# --- patch N: <what it does> ---` block: a list of `(label, old, new, count)` applied with `group()` (all or none) or `edit()` | a `// KIT: <why> (patch N).` line in the inserted text |
| Appearance | `theme/ide-theme.css`; if it hangs off a new upstream class or variable, add a `check` line to the anchor self-check | — |
| A feature bigger than a few edits | a kit-owned file in `agents/` that `install.sh` copies, with the upstream edit reduced to its mount (patch 26 is the model) | — |
| A tab | the plugin API (`cost/plugin/`) — the only thing that API is right for | — |

**Number:** take the next free one: `grep -nE '^# --- patch [0-9]+|^# \([0-9]+\)' launcher/cloudcli-start`.
The same number goes in the `KIT:` comment, the README section and the commit.

## Anchors

- **Exactly one match, or the patch is skipped and reported.** In minified code a second match is
  a coincidence you cannot tell from the intended site.
- **Never guess a minified name.** Capture it with `(\w+)` from a site that says which is which,
  and backreference it (`\2`). Names can contain `$`: use `[\w$]+` there.
- **Report every miss with a reason** the user can act on: `missing.append('reply times (footer: 0)')`
  for the bundle, or `group()`'s warning for a server file (`'  X NOT applied -- anchors moved; <what the user loses>'`).
- **Upstream landed it:** detect upstream's own marker and stand down out loud
  (`missing.append('compaction rows (upstream draws compaction now; ...)')`), then move the piece
  into history.md's *What the kit no longer carries* table, with the release and PR.
- **A switch** (`CLOUDCLI_X=0`) only for behaviour someone may want off. It must take the edit back
  out (`unedit()`), and it goes in the launcher's header comment and the README's Switches table.

The comment above a patch says what upstream does, why that is wrong here, and the upstream
issue or PR (`claudecodeui#NNNN`). A deliberate shortcut gets a `ponytail:` line naming its
ceiling and when to drop the patch.

## Every non-trivial patch has a check

`launcher/<name>-check.mjs` (`agents/` for agent-map code). It runs against the **installed,
patched package**, so it tests what ships. Copy the shape of `launcher/header-sync-check.mjs`:

- First line `// Checks patch N: <the behaviour, in a sentence>.`, then the usage line, then what it runs.
- `node:assert/strict`. Find the served bundle through `dist/index.html` (or the server file under
  `dist-server/`), **lift the patched statement out with a regex and run it** (`new Function`),
  stubbing its inputs. Do not re-type the patch into the check. A transcription passes while
  the shipped code is broken.
- Each assert message states the behaviour (`'an empty summary never blanks a title'`).
- The last line is `console.log('<name>: all checks passed')`.
- Add a row to the README's Checks table.

A patch that only sets a value (patch 27's one env default) needs no check.

## Before it's done

1. `./install.sh`, then read the report: your label is under *applied*, and there's no new
   `MISSING` or `WARNING`. Run it again, and the label must read as already in place.
2. Run your check, and every check that reads the same file, each with the arguments its row in
   the README's Checks table gives (most need `<package dir>` or the served `<ide-*.js>`).
3. Update the docs the change makes false:

| Changed | Update |
|---|---|
| New or changed behaviour | its README section, under the heading it belongs to (a counter change goes under *The token counter*, not wherever there's room); a new feature also gets a row in *What it adds* |
| A new installed file | the install layout block in README *Deploy → 2. The kit*, and `install.sh`'s header comment |
| A new report label | the startup report block in README *How the patching works* |
| A switch | README *Switches*, and the launcher header |
| Removed or replaced | history.md's table. history.md holds what's gone and the upgrade log, nothing else |
| Unit, env, ports | `systemd/`, `docs/remote-server.md`, `docs/browser-over-ssh.md` |

README prose says what the user gets, why upstream doesn't give it, the patch number, and the
check's command, in the present tense.

4. Load the `committing` skill before you commit. It decides the message and whether to push.
   The patch, its check and its README section go in one commit.
