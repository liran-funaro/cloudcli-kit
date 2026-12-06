---
name: committing
description: Use when committing or pushing in the cloudcli-kit repo, writing or fixing one of its commit messages, or when a kit fix should also go upstream to siteboon/claudecodeui as a pull request.
---

# Commits in the kit, and fixes that belong upstream

The kit has no PRs. Commits go straight onto `main` and are pushed to `origin`, a **public**
repo. So the commit message is the only record of a change, and every push publishes it.

## The subject: `<area>: <what is true now>`

- **Area** is the feature, lowercase, as `git log --oneline -30` names it: `agents`, `worktrees`,
  `sessions`, `steer`, `cost`, `chat`, `compact`, `autonomy`, `launcher`, `upgrade`, `docs`, or
  a feature's own name (`folder chip`).
- **The phrase states the behaviour the change leaves behind**, not the act of changing it.
  Write `folder chip: the header is one line from the first paint`, not `fix header jumping`.
  Write `compact: CloudCLI sessions auto-compact near 400K, as the CLI does`, not `add auto-compact patch`.
- No trailing period, roughly 72 characters, and no `(#N)`.

## The body

Plain prose paragraphs, wrapped at 72 columns, with no headers. They say, in order:

1. What upstream does, and why that is wrong here (cite `claudecodeui#NNNN` when there's an issue or PR).
2. What the kit does now, naming the patch number and its switch if it has one.
3. The check that proves it, by name, as the body's last sentence
   (`reply-times-check runs the formatter out of the served bundle.`).

A docs-only or one-line change can be the subject alone.

One feature is one commit: the patch, its check and its README section together.

## Commit and push

```bash
git add <the files, by name>             # never -A: local state and stray edits stay out
git commit -s -F /tmp/commit-msg.txt     # -s adds the DCO line; -F keeps the body as written
git push origin main
```

- **Sign-off only.** Add no `Co-Authored-By: Claude` trailer and no "Generated with Claude
  Code" line. The commit carries just the `Signed-off-by:` that `-s` adds.
- **Push only when the user asked for it** ("commit and push", or a standing instruction). The
  repo is public, so a push can't be taken back quietly. Before pushing, check that the diff
  holds no hostnames, usernames, internal product names or credentials.

## When the right fix is upstream's

The kit carries the patch either way, so the deployment has the fix today. The README section
says what the upstream fix would be and why a patch can't do better. Opening a PR on
`siteboon/claudecodeui` is public and goes out under the user's name, so ask first. Keep one
PR open at a time. When one is approved:

- The title is a conventional commit: `fix(claude): ...`, `feat(chat): ...`, `refactor(...)`.
- Make it a single commit on upstream `main`, signed off, and keep it rebased as `main` moves.
- Once it lands, the kit patch stands down (see the `patching` skill), and history.md records it.
