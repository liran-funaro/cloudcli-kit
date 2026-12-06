---
name: upgrading-cloudcli
description: Use when a new CloudCLI (@cloudcli-ai/cloudcli) release is out or the user asks to upgrade it, or when the launcher's startup report shows a MISSING or WARNING line after an npm install.
---

# Upgrading CloudCLI under the kit

An upgrade replaces every file the kit patches, and the launcher re-patches them. The work is
reading the report, fixing what moved, and writing down what happened. The **patching** skill
holds the anchor rules. Load it before you re-anchor anything.

**Never restart the server yourself.** This session almost certainly runs inside the `cloudcli`
service, and a restart ends every session on the box. Finish the upgrade, then ask the user to
restart.

## Steps

```bash
PKG=~/.npm-global/lib/node_modules/@cloudcli-ai/cloudcli
npm view @cloudcli-ai/cloudcli@X version          # E404: stop and tell the user; never install latest instead
CLOUDCLI_PATCH_ONLY=1 ~/bin/cloudcli-start > /tmp/report-old.txt 2>&1
npm install -g --prefix ~/.npm-global @cloudcli-ai/cloudcli@X   # the service's prefix, named explicitly
CLOUDCLI_PATCH_ONLY=1 ~/bin/cloudcli-start > /tmp/report-new.txt 2>&1
diff /tmp/report-old.txt /tmp/report-new.txt
```

Run the install and the re-patch back to back. Between them, `index.html` serves upstream's
unpatched bundle. Read the release's merged PRs (`gh release view vX -R siteboon/claudecodeui`,
or `gh pr list -R siteboon/claudecodeui --state merged`) for the areas the kit patches.
history.md's upgrade log shows which areas move most.

## Each line the diff shows

| Report says | It is | Do |
|---|---|---|
| `MISSING: <label>` / `WARNING: <file> NOT patched -- an anchor moved` | upstream reshaped the code | find the new shape in the pristine file (`<file>.kitorig` for a server module, `dist/assets/index-*.js` for the bundle), re-anchor, and note in the patch comment which release moved it (`# 1.37.6 (claudecodeui#1600) reads it through a local named message.`) |
| upstream now does what the patch did | the patch is redundant | make it stand down out loud, and add a row to history.md's *What the kit no longer carries* |
| a check fails but the report is clean | the check stubbed a minified name that changed | make the check take the name from the bundle, not a literal |
| `anchors: N ok, M MISSING` | a theme selector lost its hook | re-point the rule in `theme/ide-theme.css`. The user's copy in `~/.config/cloudcli/` is theirs, so they take it with `./install.sh --force` |

Re-run `./install.sh` after each launcher change and repeat until the report matches the old
one, apart from what you meant to change.

## Verify

Run **every** check in the README's Checks table, with the paths it gives (`<package dir>` is
`$PKG`, `<ide-*.js>` is the bundle `dist/index.html` names). Also run `cloudcli-model-check`. A check
that can't run here, such as `pill-check` without a jsdom checkout, is reported as not run, never
as passed.

## Write it down

- **README:** `Written against **CloudCLI X**` near the top, and the startup report block under
  *How the patching works* (`On X:`), updated to what this release printed. Bump the Claude Code
  version only if it changed.
- **history.md:** a `### Upgrading to X` section at the top of *Upgrade log*. Give the report in
  one line, what moved and why with upstream PR links, and which checks changed. If nothing
  moved, write "No anchor moved: every patch applies, with the same report as on <previous>."
- **Commit** with the `committing` skill: `upgrade: CloudCLI X, <what moved | no anchor moved>`.

Then tell the user what the report and the checks said, and that the server half takes effect
on a restart, which is theirs to do.
