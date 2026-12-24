# PR Reviews as a standalone plugin: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the PR Reviews plugin into its own public repo, free of any person's or project's name, configured entirely from its tab, ready for agents, and installed by the kit as a git clone.

**Architecture:** A fresh repo at `~/workspace/cloudcli-pr-review` gets the plugin's files copied from `cloudcli-kit/pr-review/plugin/` as they stand at Task 1. Tasks 2 to 8 make the plugin general there, each one a commit with its checks in `check.mjs`. Task 9 publishes the repo. Task 10 switches the kit to clone it, and removes the kit's copy and docs.

**Tech Stack:** Node ESM with no dependencies, CloudCLI's plugin host (tab in `index.js`, server in `server.mjs`), `gh` and `git` CLIs, bash for the kit's installer, jsdom 26.1.0 (outside the repo) for the tab check.

**Spec:** `docs/superpowers/specs/2026-12-24-pr-review-standalone-design.md` (in the kit; it moves to the new repo's `docs/specs/` in Task 8).

## Global Constraints

- Repo `liran-funaro/cloudcli-pr-review`, public, MIT. Local path `~/workspace/cloudcli-pr-review`.
- Runtime files at the repo root. The manifest `name` stays `pr-review`.
- Nothing in code, prompts, posted text, fixtures or docs names a person or project, except `manifest.json`'s `author`, `LICENSE`, and the kit URLs.
- Privacy: no hostname, user name other than the `liran-funaro` GitHub owner, email, secret or internal name in any commit. Scan before every push.
- Commits: subject `<area>: <what is true now>`, prose body ending with the check's name, `git commit -s -F <file>`, no AI attribution, files added by name, never `git add -A`.
- Never print or send the API key, never write to GitHub from a check, never run the server, `--once` or the Agent API against the real state in `~/.local/share/cloudcli-pr-review`, and never restart CloudCLI.
- `~/.config/cloudcli/pr-review.json` stays mode 600, is never printed, and leaves no copy in `/tmp`.
- The `.pr-review.<N>` folder suffix is unchanged (the kit's patch 31 relies on it).
- Liran's reviews with his migrated config (Task 8) must match today's: the same skills, context repos, marks, name in posted text and badge rule.
- Each task's check: `node check.mjs` exits 0, and `node check.mjs --dom /tmp/jsdom-check/node_modules/jsdom` exits 0 for any task that touches `index.js`.

## Review Focus

- **A config written by the old kit** (top-level `requiredSkills`, no `skills`, `context` or `name`) must load with the same skills and no context, and the tab must show it, not the setup view. Tested in Tasks 3, 4 and 6.
- **State on disk written before the rename** (posted.json `liran`, loop.json `fromLiran`, an entry's `lastRunLiranChanges`, an inbox hand-off with `fromLiran`) must read as the new names. Tested in Task 2.
- **The API key must never be in any GET answer** (`/status`, `/settings`, `/setup`), including right after a setup or settings save. Tested in Tasks 5 and 6.
- **Marks:** one posted as "edited by Liran" and one posted under a name later changed must both be recognised and replaced, and a comment of the user's own that only quotes "AI-generated" must not be. Tested in Task 2.
- **A frozen PR** must not run, count, be pruned or lose a hand-off: the inbox file stays where it is. Tested in Task 7.

---

### Task 1: The new repo, with the files as they are

**Files:**
- Create: `~/workspace/cloudcli-pr-review/` with `manifest.json index.js server.mjs logic.mjs io.mjs fix.mjs handoff.mjs loop.mjs review-prompt.md icon.svg check.mjs` copied from `cloudcli-kit/pr-review/plugin/`
- Create: `LICENSE` (the kit's MIT text, the same copyright line), `.gitignore` (`node_modules/`, `.superpowers/`)
- Create: `README.md` (one paragraph for now: what it is, "docs to follow")

**Interfaces:**
- Produces: a git repo on branch `main`, no remote yet, whose `node check.mjs` passes as the kit's does.

- [ ] **Step 1:** `git init -b main ~/workspace/cloudcli-pr-review` and copy the files listed above.
- [ ] **Step 2: Run the checks from the new place**

Run: `cd ~/workspace/cloudcli-pr-review && node check.mjs > /tmp/prr-check.log 2>&1; echo $?; grep -c '^ok' /tmp/prr-check.log`
Expected: `0`, then `219`. Then `node check.mjs --dom /tmp/jsdom-check/node_modules/jsdom` exits 0. If any test reads a kit path, fix the test to use paths relative to `check.mjs`, as a ruling.

- [ ] **Step 3:** Run the privacy scan: `grep -rnE "<the machine's hostnames and user names>|@[a-z0-9.-]+\.(com|net|org|io)|ghp_|github_pat_|xox[bp]-|sk-ant|hooks\.slack\.com|/home/" .` Expected: no hits (the "Liran" names are handled in Task 2).
- [ ] **Step 4: Commit** `plugin: the PR Reviews plugin, as the kit had it`, adding each file by name.

### Task 2: No names

**Files:**
- Modify: `manifest.json` (description), `logic.mjs:207-253` (marks, disclosure, origins), `server.mjs` (prompts, notes, field names, `stateOf`, posted.json reads), `fix.mjs` (request text, `fromUser`), `loop.mjs` (`fromUser`), `io.mjs:283` (fallback body), `index.js` (`userChanges`, comments), `review-prompt.md` (`{{NAME}}`, origins), `check.mjs` (neutral fixtures)
- Create: `compat.mjs`, the one place that reads old field names

**Interfaces:**
- Produces, in `logic.mjs`:
  - `disclosure(name: string) -> string`: "🤖 This review was written by an AI agent (Claude) and posted automatically from ${name}'s account. Comments marked 🤖 are AI-generated."
  - `withMark(body, origin, name)`: `user-edited` gives `<sub>🤖 AI-generated, edited by ${name}</sub>`; `agent` as today.
  - `reviewBody(summary, his, name)`.
  - The mark pattern: `<sub>🤖 AI-generated(?:, edited by [^<\n]{1,100})?<\/sub>`.
- Produces, origins: `user-edited`, `user-added`, `user-deleted`; pending-review.json key `userDeleted`; hand-off key `fromUser`; posted.json comment key `user`; loop.json reply and written key `fromUser`; entry `lastRunUserChanges`; row `userChanges`.
- Produces, in `compat.mjs`:
  - `upgradePosted(p) -> p`: `liran` becomes `user`;
  - `upgradeLoop(l) -> l`: `fromLiran` becomes `fromUser` in `replies` and `written`;
  - `upgradeEntry(e) -> e`: `lastRunLiranChanges` becomes `lastRunUserChanges`;
  - `upgradeHandoff(h) -> h`: `fromLiran` becomes `fromUser` on each item.

  Each keeps the new key when both are present, and drops the old one.
- Produces, in `io.mjs`: `profileName() -> Promise<string>` (`gh api user --jq .name`, trimmed); `publishReview({ reviewId, marks, body, fallbackBody })`.
- Produces, config: `name` (string; default `''`, which means "use the profile name, else the login", resolved once per poll into `deps.name`).
- Produces, prompts: the `{{NAME}}` placeholder, filled with `deps.name` wherever `fillIn` runs, and in `F.requestMessage(..., { name })`.

- [ ] **Step 1: Write the failing tests** in `check.mjs`:
  - `names: a mark posted as "edited by Liran" is recognised and replaced by the current name`: `L.withMark('<sub>🤖 AI-generated, edited by Liran</sub>\n\nfix it', 'user-edited', 'Dana')` equals `'<sub>🤖 AI-generated, edited by Dana</sub>\n\nfix it'`.
  - `names: the user's own text quoting the mark is left as written`: `L.ownText('see "AI-generated" above')` is unchanged, and `L.withMark(that, 'user-added', 'Dana')` is unchanged.
  - `names: the disclosure names the configured user`: `L.reviewBody('sum', '', 'Dana')` starts with `L.disclosure('Dana')`.
  - `compat: old field names read as the new ones`: each of the four `upgrade*` functions on an old-shaped object gives the new key, with the same value.
  - `compat: a record written before the rename runs`: a world whose posted.json has `liran: true` on c1, whose loop.json has a reply with `fromLiran: true`, and whose entry has `lastRunLiranChanges: 2` runs one review. Then the agent sees c1 as `user-added`, `/status` gives `userChanges: 2`, and the rest writes the reply unmarked.
  - `names: no prompt or posted text says Liran`: for a world whose config has `name: 'Dana'`, every `runAgent` message, every `publishReview` body and fallback, and every file under the record's `context/` contains no `/Liran/`, and the first message contains `Dana`.
- [ ] **Step 2:** Run `node check.mjs`. Expected: FAIL on the first new test (`withMark` keeps "Liran").
- [ ] **Step 3:** Implement the interfaces above.
  - Rename every identifier in the "becomes" list.
  - Make the read points go through `compat.mjs`: every `readJson(... 'posted.json' ...)`, `readLoop`, `stateOf` (each entry), and `sweepInbox` (each hand-off, before `validateHandoff`).
  - Replace "Liran" in prompts and notes with `{{NAME}}` or "the user", and in comments and the tab with "the user" or "you".
  - Rename the fixtures in `check.mjs` to a neutral login and repos: `me`, `Acme/app`, `Acme/lib`.
  - Set `manifest.json`'s `description` to "Reviews GitHub PRs with a Claude agent, left as pending reviews for you to publish".
- [ ] **Step 4:** Run `node check.mjs` and the DOM check. Expected: both exit 0, and `grep -n -i liran *.mjs *.js *.md` shows only `compat.mjs`'s old keys and the new tests' inputs.
- [ ] **Step 5: Commit** `names: the plugin speaks of its user, and reads its old records`.

### Task 3: Skills per repo

**Files:**
- Modify: `server.mjs` (`DEFAULTS`, `normalizeConfig`, `missingSkills`, the absent-skills note at about line 578, the first prompt's fill), `review-prompt.md:36-70`, `check.mjs`

**Interfaces:**
- Consumes: `{{NAME}}` and `fillIn` from Task 2.
- Produces:
  - config `skills: { default: string[], [repo]: string[] }`;
  - `skillsFor(cfg, repo) -> string[]`: `cfg.skills[repo] ?? cfg.skills.default`;
  - `normalizeConfig`: when `skills` is absent and `requiredSkills` is present, `skills = { default: requiredSkills }`; `DEFAULTS.skills = { default: [] }`;
  - the prompt placeholder `{{SKILLS}}`, filled by `skillsSection(list: string[]) -> string`.
- Produces, the known roles in `server.mjs`: `SKILL_ROLES = { 'pr-review': <today's pr-review line>, development: <today's line>, tests: <today's line>, 'ponytail:ponytail-review': <today's line> }`. The generic line is "invoke it and apply what it says to this PR". With an empty list, the section says to review on general judgment, and the plugin checks no skill calls.

- [ ] **Step 1: Write the failing tests:**
  - `skills: a repo's own list goes in the prompt, with known roles`: `skills: { default: [], 'Acme/app': ['pr-review', 'house-style'] }` gives a first message that names `pr-review` with its role line, and `house-style` with the generic line. It has no `development` and no `tests`.
  - `skills: none means general judgment and no skill check`: with `skills: { default: [] }`, the message says to review on general judgment and names no skill, and the run ends without asking for skills.
  - `skills: an old requiredSkills config keeps its skills`: `requiredSkills: ['tests']` with no `skills` reads as `skillsFor(...) == ['tests']`.
- [ ] **Step 2:** Run `node check.mjs`. Expected: FAIL on the first new test.
- [ ] **Step 3:** Implement.
  - `review-prompt.md`: the "Skills to use" list becomes `{{SKILLS}}`. The format section states the comment format as the plugin's own ("The comments follow this format:"), keeping every rule it has. "What I checked" says "against the review skills, if any".
  - `missingSkills` and the absent note use `skillsFor(cfg, e.repo)`.
- [ ] **Step 4:** Run `node check.mjs`. Expected: exit 0.
- [ ] **Step 5: Commit** `review: the prompt names each repo's own skills, or none`.

### Task 4: Context repos per repo

**Files:**
- Modify: `server.mjs:554-588,655-673` (`relatedRepos` becomes `contextRepos`, and its pr.md note), `io.mjs:327` (drop `orgRepos`, add `defaultBranch`), `check.mjs:2905-2915` (the related-repos test)

**Interfaces:**
- Produces:
  - config `context: { [repo]: string[] }` with entries `owner/repo` or `owner/repo@branch`; `DEFAULTS.context = {}`;
  - `parseContextEntry(s) -> { repo, branch: string|null } | null` in `logic.mjs`, `null` when not `^[\w.-]+/[\w.-]+(@[\w./-]+)?$`;
  - `contextRepos(e, deps, run) -> Promise<{repo, branch, dir, sha}[]>`;
  - `io.defaultBranch(repo) -> Promise<string>` (`gh api repos/<repo> --jq .default_branch`).
- The pr.md note's first line becomes "Context repos for this review, each at its branch's tip, refreshed for this run:". The rest of the note is today's.

- [ ] **Step 1: Write the failing tests:**
  - `context: only the listed repos are opened, at their branch`: `context: { 'Acme/app': ['Acme/lib', 'Other/docs@v2'] }` gives `refCopy` calls `[[refs('Acme/lib'), 'Acme/lib', 'main'], [refs('Other/docs'), 'Other/docs', 'v2']]`. The fake `defaultBranch` gives `main`. `settings.local.json`'s `additionalDirectories` holds both dirs.
  - `context: no entry opens nothing`: with `context: {}`, there are no `refCopy` calls, no `additionalDirectories`, and no context note in pr.md.
  - `context: a copy that fails is left out and noted`: with `Acme/gone` throwing, the run's details say `Acme/gone is not open to this run`, and the review still runs.
  - `context: parseContextEntry`: `'a/b'` gives `{repo:'a/b', branch:null}`, `'a/b@x/y'` gives the branch `x/y`, and `'a'`, `'a/b/c'` and `'a/b@'` give `null`.
- [ ] **Step 2:** Run `node check.mjs`. Expected: FAIL (the org's repos are still listed).
- [ ] **Step 3:** Implement. Replace the related-repos test with these, and delete `orgRepos` and its fake.
- [ ] **Step 4:** Run `node check.mjs`. Expected: exit 0.
- [ ] **Step 5: Commit** `context: each repo opens the repos its config lists`.

### Task 5: Neutral defaults, and Settings for the whole config

**Files:**
- Modify: `server.mjs` (`DEFAULTS`, `SETTINGS`, `settingsJson`, `saveSettings`), `io.mjs` (`remoteRepo`), `index.js:520-600` (the settings panel), `check.mjs` (the settings tests and the DOM panel test at about line 1395)

**Interfaces:**
- Consumes: `name` (Task 2), `skills` (Task 3), `context` and `parseContextEntry` (Task 4).
- Produces:
  - `DEFAULTS` with `ignoreAuthors: [], secretFiles: [], skipLabels: [], skills: { default: [] }, context: {}, name: ''`;
  - `SETTINGS` gains these validators:
    - `name`: a string of up to 100 characters with no `<` and no newline;
    - `cloudcliUrl`: an `http(s)://` URL;
    - `model`: a non-empty name;
    - `pruneDays`: an integer of 1 or more;
    - `secretFiles`: names;
    - `skills`: each key `default` or a configured repo, each value names;
    - `context`: each key a configured repo, each entry parses and is not the key;
    - `repos`: Task 7 adds its rules; here, each key `owner/repo` and each value an existing folder whose `io.remoteRepo(dir)` equals the key;
    - `apiKey`: a string. An empty string means "keep the stored key", and is not written.
  - `settingsJson(deps) -> { file, apiKeySet, repos, settings, patches }`. It never has `apiKey`. `patches` is filled in by Task 6.
  - `io.remoteRepo(dir) -> Promise<string|null>`: `owner/repo` parsed from `git -C dir remote get-url origin` (https or ssh form, `.git` stripped), or `null`.
- The panel gains these fields: name, CloudCLI address, API key (a password input, empty, with "set" or "not set" beside it), model, prune days, secret files, the repos (one row each, plus "Add repo"), and, per repo, its skills and its context repos.

- [ ] **Step 1: Write the failing tests:**
  - `settings: the key is write-only`: POST `/settings` with `apiKey: 'k-new'` stores it. Neither the answer nor a later GET has a key whose value is `'k-new'` (check `JSON.stringify(answer)` with `.includes('k-new')`). POST with `apiKey: ''` keeps `'k-new'` in the file.
  - `settings: a checkout must be a clone of its repo`: `repos: { 'Acme/app': dir }`, where the fake `remoteRepo` gives `Acme/other`, is refused with `repos: Acme/app: <dir> is a clone of Acme/other`, and nothing is written.
  - `settings: context and skills keys must be configured repos`: `context: { 'X/y': ['a/b'] }` is refused, and `context: { 'Acme/app': ['Acme/app'] }` is refused as naming itself.
  - `settings: an old kit config keeps its values`: a file with `ignoreAuthors: ['coveralls']`, `skipLabels: ['go']` and `secretFiles: ['~/s.sh']` reads back with those, not the neutral defaults.
  - The DOM test: the panel shows the name, address, model and prune-days values from `settingsData`. The key field is empty and says `set`. Saving posts `repos`, `skills`, `context`, `name`, `cloudcliUrl`, `model`, `pruneDays` and `secretFiles` as typed, and no `apiKey` when the field was left empty.
- [ ] **Step 2:** Run `node check.mjs`. Expected: FAIL on the first new test.
- [ ] **Step 3:** Implement. The panel's "In the config file" set goes away. Its layout follows the existing `set` and `field` helpers.
- [ ] **Step 4:** Run `node check.mjs` and the DOM check. Expected: both exit 0.
- [ ] **Step 5: Commit** `settings: the tab edits the whole config, the key write-only`.

### Task 6: Setup from the tab, and the patch list

**Files:**
- Modify: `server.mjs` (routes `GET /setup` and `POST /setup`, `/badge` records that it was asked, `loadConfig`'s comment), `index.js` (the setup view), `check.mjs`

**Interfaces:**
- Consumes: the `SETTINGS` validators and `io.remoteRepo` (Task 5), `io.me` and `io.profileName` (Task 2).
- Produces:
  - `GET /setup -> { configured: boolean, login: string|null, loginError: string|null, profileName: string, cloudcliUrl: 'http://127.0.0.1:3001', patches }`. `login` is null with `loginError` set when `gh` fails.
  - `POST /setup { cloudcliUrl, apiKey, name, repos } -> { ok: true } | { error }`.
    - It runs the same validators, and refuses with `the config file already exists: <file>` when the file exists.
    - It refuses an empty `apiKey` and an empty `repos`.
    - It writes `{ cloudcliUrl, apiKey, name, repos }` with `writeJsonAtomic(file, …, 0o600)`, sets `deps.config`, and clears `sched.problems`.
  - `patches: [{ id: 28|29|30|31, what: string, state: 'present'|'missing'|'unknown'|'info' }]`:
    - 28 from `state.autoPatchMissing`, 29 from `state.sessionPatchMissing` (undefined means `unknown`);
    - 30 is `present` once `/badge` has been asked (`state.badgeAskedAt`);
    - 31 is `info`.

    Each `what` is the spec's one-line description. `settingsJson` carries the same `patches`.
  - `/status` gains `configMissing: true` when the file is absent. The tab then shows the setup view in place of the list.

- [ ] **Step 1: Write the failing tests:**
  - `setup: a first save writes the config, mode 600`: with no file, POST `/setup` with a valid body gives `{ok:true}`. The file's mode is `0o600`, it holds the four keys, and `/status` no longer says `configMissing`.
  - `setup: an existing config is never overwritten`: with a file present, POST `/setup` is refused, and the file is byte-for-byte unchanged.
  - `setup: GET never carries the key`: after the save, `JSON.stringify(GET /setup)` and `JSON.stringify(GET /settings)` do not include the key's value.
  - `setup: patches start unknown and learn from use`: a fresh state gives states `['unknown','unknown','unknown','info']`. After a GET `/badge` and a run in auto mode, 28 and 30 are `present`.
  - The DOM test: with `/status` answering `configMissing: true`, the tab shows `form.setup` with the login, the address pre-filled, an empty key field, one repo row and the four patches. Submitting posts `setup` with what was typed. On `{ok:true}`, the list is shown.
- [ ] **Step 2:** Run `node check.mjs`. Expected: FAIL (no `/setup` route).
- [ ] **Step 3:** Implement. The tab's patch notes (`autoPatchMissing`, `sessionPatchMissing`) link to `https://github.com/liran-funaro/cloudcli-kit#how-the-patching-works` in place of "run the kit's install.sh".
- [ ] **Step 4:** Run `node check.mjs` and the DOM check. Expected: both exit 0.
- [ ] **Step 5: Commit** `setup: a new user configures the plugin from the tab`.

### Task 7: A removed repo freezes its PRs

**Files:**
- Modify: `server.mjs` (`startNext:995`, `syncEnded` prune loop `:301`, `sweepInbox:1274`, `restsDue`, `statusJson`, `SETTINGS.repos`), `index.js` (the "Not watched" section), `check.mjs`

**Interfaces:**
- Consumes: `SETTINGS.repos` (Task 5).
- Produces:
  - `frozen(e, cfg) -> boolean`: `!(e.repo in cfg.repos)`;
  - the row field `frozen`, and `needsYou` false when it is set;
  - in `SETTINGS.repos`, changing an existing repo's folder is refused when that repo has an entry with a `worktree`: `repos: Acme/app: its checkout cannot change while it has worktrees: <paths>`.

- [ ] **Step 1: Write the failing tests:**
  - `freeze: a removed repo's PR does not run or count`: after removing `Acme/app` through POST `/settings`, a PR of it with `needsRun` is not picked, `/badge` does not count it, and its row has `frozen: true` and `needsYou: false`.
  - `freeze: a hand-off for a frozen PR waits in the inbox`: a valid hand-off file for it stays in the inbox after `sweepInbox`, not in `rejected/`. Once the repo is back, the next sweep takes it.
  - `freeze: an ended PR of a removed repo is not pruned`: an entry `merged` with `endedAt` older than `pruneDays` keeps its entry and its sessions (no `removeSession` calls).
  - `freeze: a checkout with worktrees cannot move`: POST `/settings` changing `Acme/app`'s folder while an entry has `worktree` is refused, naming the worktree.
  - The DOM test: a row with `frozen: true` sits in a "Not watched" section, and has no blue dot.
- [ ] **Step 2:** Run `node check.mjs`. Expected: FAIL on the first new test.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `node check.mjs` and the DOM check. Expected: both exit 0.
- [ ] **Step 5: Commit** `repos: a removed repo's PRs wait, untouched, until it is back`.

### Task 8: Agent ready, the docs, and Liran's config

**Files:**
- Create:
  - `AGENTS.md`;
  - `CLAUDE.md` (the one line `@AGENTS.md`);
  - `.claude/skills/committing/SKILL.md`;
  - `.claude/skills/checking/SKILL.md`;
  - `docs/specs/` (the kit's four `*pr-review*` specs);
  - `docs/plans/` (the kit's four `*pr-review*` plans, this one included).
- Modify: `README.md`, built from the kit README's "PR Reviews" section (kit `README.md:902-1318`), reworded for any user. Its setup part is the tab's setup view. Its checks part comes from the kit's checks-table row.
- Modify, outside the repo: `~/.config/cloudcli/pr-review.json` (Liran's config).

**Interfaces:**
- Consumes: everything above. The skills' content is fixed by the spec's "Agent ready" section.
- `AGENTS.md` stays under 150 lines, and covers the spec's list: file map, state paths, how it runs, the safety rules, how a change is loaded, the patches, and pointers.

- [ ] **Step 1:** Write the docs and skills.

  Run: `grep -rn -i "liran\|chaguar" --include=*.md . | grep -v "^./docs/"`
  Expected: only `liran-funaro` in URLs. The specs and plans in `docs/` are history and keep their names.
- [ ] **Step 2:** Migrate Liran's config with a node one-off that never prints values. It runs `cp -p` to `~/.config/cloudcli/pr-review.json.bak` (mode 600), then sets:
  - `name: 'Liran'`;
  - `skills: { default: <his requiredSkills> }`;
  - `context`: for each watched repo, every non-archived repo of its org but itself, read with `gh api orgs/<org>/repos` (read-only), as today's rule gives;
  - `ignoreAuthors`, `skipLabels` and `secretFiles` set explicitly to his current effective values.

  It deletes `requiredSkills` and writes atomically with mode 600.

  Run: `stat -c %a ~/.config/cloudcli/pr-review.json && node -e '<print only the key names and the skills/context values>'`
  Expected: `600`, and the keys `name`, `skills` and `context` present.
- [ ] **Step 3:** Run `node check.mjs` and the DOM check. Expected: both exit 0.
- [ ] **Step 4: Commit** `docs: README, AGENTS.md and the repo's skills`, with every new file added by name.

### Task 9: Publish the repo

- [ ] **Step 1:** Run the privacy scan over the whole history: `git log -p | grep -nE "<the Task 1 pattern>"`. Expected: no hits.
- [ ] **Step 2:** Ask Liran before creating and pushing, naming both: `gh repo create liran-funaro/cloudcli-pr-review --public --source . --push`.
- [ ] **Step 3:** Run `gh api repos/liran-funaro/cloudcli-pr-review --jq '.visibility + " " + .default_branch'`. Expected: `public main`.

### Task 10: The kit installs the plugin from its repo

**Files:**
- Modify: `cloudcli-kit/install.sh:154-196`, `cloudcli-kit/README.md` (the "PR Reviews" section shrinks to what the plugin is, its repo, and the patches it uses; the checks-table row points to the repo)
- Create: `cloudcli-kit/launcher/pr-review-install-check.sh`
- Delete: `cloudcli-kit/pr-review/`, and the kit's four `*pr-review*` specs and four plans in `docs/superpowers/`

**Interfaces:**
- Produces:
  - `install.sh` reads `PR_REVIEW_URL` (default `https://github.com/liran-funaro/cloudcli-pr-review`) and installs into `$PLUGINS/cloudcli-pr-review`:
    - **No folder:** `git clone --depth 1`.
    - **A clone of that URL with a clean tree:** `git pull --ff-only`.
    - **Local changes, or another remote:** left alone, with `  left <dir> alone: <reason>`.
  - After a successful clone or pull, `$PLUGINS/pr-review` is removed when it is not a git checkout. When it is one, it is left, with a line saying so.
  - The config-seeding block is deleted. `--no-pr-review` still skips it all.

- [ ] **Step 1: Write the failing check** `launcher/pr-review-install-check.sh`. It makes a temp HOME and a local bare repo holding a `manifest.json` named `pr-review`. It runs `HOME=$tmp CLOUDCLI_CONF=$tmp/conf CLOUDCLI_BIN=$tmp/bin CLAUDE_SKILLS=$tmp/skills PR_REVIEW_URL=file://$bare ./install.sh --no-cost --no-slack --no-apply` three times and asserts:
  - **First run, with an old copy at `$tmp/.claude-code-ui/plugins/pr-review/`:** the clone exists, the old copy is gone, and no `pr-review.json` was written.
  - **Second run, after a new commit in the bare repo:** the clone has the new commit.
  - **Third run, with a local edit in the clone:** the clone is unchanged, and the output says `left`.
- [ ] **Step 2:** Run `bash launcher/pr-review-install-check.sh`. Expected: FAIL (the installer still copies the files).
- [ ] **Step 3:** Implement the `install.sh` change, then delete `pr-review/` and the docs with `git rm -r`, by path.
- [ ] **Step 4:** Run `bash launcher/pr-review-install-check.sh`. Expected: `ok` on all three runs. Then run the kit's own installer for real, `./install.sh --no-slack`, and check that `~/.claude-code-ui/plugins/cloudcli-pr-review/.git` exists and that `~/.claude-code-ui/plugins/pr-review` is gone.
- [ ] **Step 5: Commit** in the kit: `pr-review: the kit installs the plugin from its own repo`. Tell Liran to toggle PR Reviews in Settings > Plugins.
