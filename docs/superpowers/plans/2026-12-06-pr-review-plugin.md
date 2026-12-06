# PR Review Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A CloudCLI plugin that reviews other people's PRs on watched repos overnight. Each PR gets an auto-mode session in its own worktree, and the result is a pending GitHub review that merges in Liran's own edits.

**Architecture:** There are two parts.
- **Launcher patch 28** lets the Agent API accept `permissionMode:"auto"`.
- **The `pr-review` plugin** (Node, no dependencies) has a backend that polls GitHub with `gh`, keeps a per-PR state file, prepares a worktree and context files, calls `POST /api/agent`, and writes the agent's output to the pending review through GraphQL. Its tab shows the state.

All decisions are pure functions in `logic.mjs`, tested by `check.mjs`. All side effects are in `io.mjs`. `server.mjs` wires them together.

**Tech Stack:** Node 24 (ESM, `node:http`, `node:child_process`, `node:sqlite`), the `gh` CLI, git, bash and python3 (launcher), and vanilla JS (tab).

**Spec:** `docs/superpowers/specs/2026-12-06-pr-review-plugin-design.md`. Read it first; this plan argues from it and does not repeat its reasons.

## Global Constraints

- Config: `~/.config/cloudcli/pr-review.json`, mode 600, re-read on every poll. Defaults:
  - `pollMinutes:10`, `perPrMinMinutes:60`, `model:"opus"`;
  - `trustedAssociations:["OWNER","MEMBER","COLLABORATOR"]`, `ignoreAuthors:["coveralls"]`;
  - `cloudcliUrl:"http://127.0.0.1:3001"`, `promptFile:null`.
- State: `~/.local/share/cloudcli-pr-review/state.json`, written atomically (temp file, then rename).
- Worktrees and refs:
  - The worktree is `<clone>.pr-review.<N>`, a detached HEAD at the PR head.
  - The fetched ref is `refs/pr-review/<N>`, fetched over HTTPS with `-c credential.helper='!gh auth git-credential'`.
- Plugin files per PR: `<worktree>/.pr-review/` (`context/`, `posted.json`, `your-comments.log.md`, `backup/`). Imported sessions use `<folder>/.pr-review.<N>/` instead.
- Excludes: `.pr-review*/` and `.claude/settings.local.json` are added once to `<clone>/.git/info/exclude`.
- Worktree `.claude/settings.local.json`:
  - `permissions.deny`: `Read(~/.ssh/**)`, `Read(~/.config/**)`, `Read(~/.claude/**)`, `Read(~/.claude-code-ui/**)`, `Read(~/.cloudcli/**)`, `AskUserQuestion`, `ExitPlanMode`.
  - Nothing else in the file.
- Mode: `auto` if `author_association` ∈ `trustedAssociations`, else `default`. Every call sends `unattended:true` and `stream:false`.
- A run is shown as `slow` after 60 minutes. There is no timeout on the HTTP call.
- GitHub writes go only to the pending review, through GraphQL. Never use the REST replies endpoint, and never send an `event`.
- Commits: `git commit -s`. No Co-Authored-By or Claude attribution lines.
  - Another session works in this repo, `launcher/cloudcli-start` included. Pull or rebase onto the latest `main` before each task, `git add` only this task's files, and use `git add -p` for shared files.
- **Never restart the `cloudcli` service and never write to GitHub during verification without Liran's explicit OK.** Restarting kills live sessions, and GitHub writes are under his name. Steps that need either say so and stop for the OK.

## Review Focus

1. **A pending comment on an outdated line** (GitHub returns `line:null` with `originalLine` set) must stay keepable by `id`. Only *new* threads are re-anchored. Owned by Task 3, `outdated comment kept by id`.
2. **An agent reply with several fenced blocks**, or prose after the block, must use the last ```` ```json ```` fence and ignore the others. Owned by Task 3, `last json fence wins`.
3. **The plugin restarting mid-run** must not leave a PR stuck in `running` forever: on start, `running`/`slow` become `waiting`. Owned by Task 2, `recover running on start`.
4. **A GitHub or network failure during a poll** must leave state untouched and the next poll must proceed. Owned by Task 5, `poll survives gh failure`.
5. **Diffs with renames, deletions, binary files and `\ No newline at end of file`** must parse into anchors without throwing. Owned by Task 3, `diff anchors on odd diffs`.

---

### Task 1: Launcher patch 28 — `auto` in the Agent API

**Files:**
- Modify: `launcher/cloudcli-start`. Add a new block after patch 19's block (the end of the patches, before the final launch section), following the `AUT`/`ROUTES` idiom: `.kitorig` restore, `.prepatch` copy, python heredoc, `node --check`, revert on failure.
- Modify: `README.md` (one row in the features table and a short paragraph near the other server patches).

**Interfaces:**
- Produces: the installed `dist-server/server/modules/agent/agent.routes.js` has
  `claude: ['bypassPermissions', 'default', 'acceptEdits', 'plan', 'auto'],` and a `// KIT: auto for the Agent API (patch 28)` marker. Later tasks rely on `permissionMode:"auto"` returning anything but 400 once CloudCLI restarts.

- [ ] **Step 1: Write the block.** Variable `AGR="$PKG/dist-server/server/modules/agent/agent.routes.js"`.
  - Anchor: `    claude: ['bypassPermissions', 'default', 'acceptEdits', 'plan'],`, exactly 1 occurrence.
  - Replacement: the same line with `, 'auto'` before `]`, then the KIT marker comment on the next line.
  - If the anchor is missing, print `WARNING: agent.routes.js NOT patched -- an anchor moved; the PR review plugin cannot start auto-mode runs` to stderr.
  - There's no off switch: it only widens what an API-key caller may ask for.

- [ ] **Step 2: Apply without starting anything.**
  Run: `CLOUDCLI_PATCH_ONLY=1 launcher/cloudcli-start 2>&1 | grep -iE "agent|auto|WARN"`, then `grep -n "'plan', 'auto'" ~/.npm-global/lib/node_modules/@cloudcli-ai/cloudcli/dist-server/server/modules/agent/agent.routes.js && node --check` on that file.
  Expected: one matching line, a clean `node --check`, and no WARNING.

- [ ] **Step 3: Re-run for idempotence.** Run the same command again.
  Expected: the file still has exactly one `'auto'` in the claude list (`grep -c "'plan', 'auto'"` → 1).

- [ ] **Step 4: README.** Add a row to the features table: `| Agent API auto mode | API-key callers can ask for permissionMode "auto" | — |`. Add two sentences in the server-patches area saying why (the PR review plugin) and that the patch lands on restart.

- [ ] **Step 5: Commit.**
```bash
git add -p launcher/cloudcli-start README.md
git commit -s -m "launcher: the Agent API accepts auto mode (patch 28)"
```

- [ ] **Step 6: Live check (needs Liran's OK to restart).** Ask Liran to restart `cloudcli`, or to OK a restart. Then run:
  `curl -s -o /dev/null -w '%{http_code}\n' -X POST 127.0.0.1:3001/api/agent -H "x-api-key: $KEY" -H 'content-type: application/json' -d '{"projectPath":"/nonexistent","message":"x","permissionMode":"auto"}'`
  Expected: not `400` with a permissionMode error. A project-path error is fine. If there is no API key yet, note the check as pending for Task 7.

---

### Task 2: `logic.mjs` — what to watch, when, and how

**Files:**
- Create: `pr-review/plugin/logic.mjs`
- Create: `pr-review/plugin/check.mjs`. Assert-based, run as `node pr-review/plugin/check.mjs`, printing `ok` per test name, in the style of `agents/pill-check.mjs`.

**Interfaces:**
- Shapes (JSDoc in `logic.mjs`):
  - `PR = {repo, number, nodeId, title, author, authorType, association, draft, headSha, baseRef, baseSha}`
  - `Event = {kind:'issue_comment'|'review'|'review_comment', author, at}`, where `at` is ms epoch
  - `Entry` = the spec's state entry, plus `changedAt` (ms of the oldest unreviewed change)
  - `State = {repos:{[repo]:{importedAt}}, prs:{[key]:Entry}}`
- Produces:
  - `prKey(repo:string, number:number) -> string`: returns `"Chaguar/committer#933"`.
  - `shouldWatch(pr:PR, {me, ignoreAuthors}) -> boolean`: false if the author is `me`, has `authorType==='Bot'`, or is in `ignoreAuthors`.
  - `needsRun(entry:Entry|undefined, pr:PR, events:Event[], {me, ignoreAuthors}) -> {needed:boolean, reasons:string[]}`. The reasons are `'new'`, `'commits'` and `'discussion'`. Discussion counts events with `at > entry.lastEventAt` by authors other than `me` and the ignored ones.
  - `isEligible(entry, now:number, perPrMinMinutes:number) -> boolean`: `entry.needsRun && status ∉ {running,slow}`, and `!lastRunAt || now - lastRunAt >= perPrMinMinutes*60000`. A skipped PR records its head as `lastReviewedSha`, so only a new commit or new discussion makes it eligible again.
  - `nextEligibleAt(entry, perPrMinMinutes) -> number|null`
  - `pickNext(entries:Entry[], now, perPrMinMinutes) -> string|null`: the key of the eligible entry with the smallest `changedAt`.
  - `chooseMode(association:string, trusted:string[]) -> 'auto'|'default'`
  - `touchesClaudeConfig(paths:string[]) -> string[]`: the paths matching `^(.*/)?\.claude/`, `^(.*/)?\.mcp\.json$`.
  - `folderSettingsProblems({settings:object|null, settingsLocal:object|null, hasMcpJson:boolean}) -> string[]`: reports `hooks`, any `permissions.allow` entry not in `Read`/`Grep`/`Glob` (bare or with a pattern), `enableAllProjectMcpServers`, and `.mcp.json`.
  - `matchSession(rows:{session_id,custom_name,project_path,updated_at}[], {number, clonePath}) -> row|null`. It matches `custom_name` with `new RegExp('\\bPR\\s*#?' + number + '\\b','i')` and requires `project_path === clonePath` or a `project_path` that starts with `clonePath + '.'`. It returns the max `updated_at`.
  - `recoverOnStart(state:State) -> State`: `running`/`slow` → `waiting`, with `statusDetail:'interrupted by restart'`.
  - `statusFor(entry, now) -> string`: shows `slow (1h20m)` when running for 60 min or more, else the stored status.

- [ ] **Step 1: Write the failing tests in `check.mjs`:**
  - `watch skips me, bots, ignored`: `liran-funaro`, `dependabot[bot]` with `authorType 'Bot'`, and `coveralls` → false; `arner` → true.
  - `needs run: new / commits / discussion`:
    - no entry → `['new']`;
    - a different `headSha` → includes `'commits'`;
    - an event by `arner` after `lastEventAt` → includes `'discussion'`;
    - the same event by `liran-funaro` or `coveralls` → not needed.
  - `hourly limit`:
    - `lastRunAt = now - 59min` → not eligible;
    - `now - 60min` → eligible;
    - `nextEligibleAt` = `lastRunAt + 3600000`.
  - `one at a time, oldest change first`: two eligible entries → the smaller `changedAt` wins; any entry with `status 'running'` → `pickNext` returns null.
  - `mode by association`: `MEMBER` → `'auto'`; `FIRST_TIME_CONTRIBUTOR` → `'default'`.
  - `claude config in diff`: `['a/.claude/settings.json','.mcp.json','src/x.go','docs/CLAUDE.md']` → the first two only.
  - `folder settings problems`:
    - `{allow:['Read','Bash(go test:*)']}` → reports the Bash rule;
    - `{hooks:{}}` → reports hooks;
    - `{allow:['Grep(src/**)']}` → `[]`.
  - `session match`: picks the newest matching row. `PR 933 audit` in `~/workspace/chaguar-committer.sdlr` matches clone `~/workspace/chaguar-committer`. `PR 9331` doesn't match PR 933, and a row under `~/workspace/chaguar-common` doesn't match the committer clone.
  - `recover running on start`: `running` → `waiting` with `statusDetail 'interrupted by restart'`.
  - `slow after an hour`: `runStartedAt = now - 80min` → `'slow (1h20m)'`.

- [ ] **Step 2: Run** `node pr-review/plugin/check.mjs`. Expected: it fails on the missing exports.

- [ ] **Step 3: Implement the listed exports in `logic.mjs`.** Pure functions, with no imports.

- [ ] **Step 4: Run** `node pr-review/plugin/check.mjs`. Expected: every test prints `ok`, and the exit code is 0.

- [ ] **Step 5: Commit.**
```bash
git add pr-review/plugin/logic.mjs pr-review/plugin/check.mjs
git commit -s -m "pr-review: what to watch, when, and in which mode"
```

---

### Task 3: `logic.mjs` — the draft: origins, the agent's block, mutations, the log

**Files:**
- Modify: `pr-review/plugin/logic.mjs`, `pr-review/plugin/check.mjs`

**Interfaces:**
- Shapes:
  - `Comment = {id, threadId, path, line:number|null, side, startLine:number|null, startSide, originalLine:number|null, body}`
  - `Draft = {id, body, comments:Comment[]}`. A missing draft is `null`.
  - `Tagged = {body, bodyOrigin:'agent'|'liran', comments:(Comment & {origin:'agent'|'liran-edited'|'liran-added'})[], deleted:Comment[]}`
- Produces:
  - `tagOrigins(live:Draft|null, posted:Draft|null) -> Tagged`. Comments are matched by `id`: in `posted` with the same body → `agent`; a different body → `liran-edited`; not in `posted` → `liran-added`. `deleted` = in `posted`, not in `live`. `bodyOrigin` is `'liran'` if `!posted` or `live.body !== posted.body`. With `live` null, there are no comments, and `deleted` lists every comment in `posted`.
  - `extractReviewBlock(text:string) -> object|null`: the JSON of the **last** ```` ```json ```` fence, or null.
  - `diffAnchors(patch:string) -> Map<string, {RIGHT:Set<number>, LEFT:Set<number>}>`: the lines a review comment may anchor on (added or context lines on the right, removed or context lines on the left), keyed by the new path (the old path for deletions).
  - `validateDesired(desired, tagged:Tagged, threadIds:Set<string>, anchors) -> {ok:true, plan:Plan, moved:object[]} | {ok:false, errors:string[]}`. The rules are the spec's step 3:
    - an unknown `id` → error;
    - an unknown `replyTo` → error;
    - an edited `liran-*` comment with no `reason` → error;
    - a `removed` entry naming a non-`liran-*` id, or missing its `reason` → error;
    - a changed body with `bodyOrigin==='liran'` and no `bodyReason` → error;
    - a new thread whose `line`/`startLine` is not in `anchors` → it moves into the body under `\n\n### Comments on lines no longer in the diff\n` as `- \`path:line\`: body`, and is listed in `moved`.
  - `Plan = {body:string, deletes:string[], edits:{id,body}[], threads:{path,line,side,startLine,startSide,body}[], replies:{threadId,body}[], liranChanges:{id,path,line,action:'edited'|'removed',reason,before,after}[], bodyChange:{reason,before,after}|null}`
    - Deletes = `agent` comments missing from `desired.comments`, plus `removed` ids.
    - A `liran-*` comment missing and not in `removed` is kept (not deleted, not edited).
  - `changeLogSection(plan:Plan, at:Date, runLabel:string) -> string`: `''` when there are no `liranChanges` and no `bodyChange`. Otherwise a `## <ISO date> — <runLabel>` section, with per change `### path:line — edited|removed`, `Reason: …`, and `Before:`/`After:` as quoted blocks.
  - `findSecrets(text:string, secrets:string[]) -> boolean`: ignores entries shorter than 8 chars.

- [ ] **Step 1: Write the failing tests:**
  - `origins`: posted `{c1:'a', c2:'b'}`, live `{c1:'a', c2:'B', c3:'new'}` → `c1` agent, `c2` liran-edited, `c3` liran-added. Posted `c4` missing from live → in `deleted`. With `posted` null, every comment is liran-added and `bodyOrigin` is `'liran'`.
  - `last json fence wins`: a text with a ```` ```go ```` fence, then ```` ```json {"body":"old"} ````, then ```` ```json {"body":"new"} ````, then trailing prose → `{body:'new'}`. Text with no fence → null.
  - `diff anchors on odd diffs`: a fixture patch with a rename (`rename from`/`rename to` and one hunk), a deleted file, `Binary files … differ`, and `\ No newline at end of file`. It must not throw. The renamed file's added line is in `RIGHT` under the new path, and the deleted file's lines are in `LEFT`.
  - `omitted agent comment is deleted; omitted liran comment is kept`.
  - `liran edit needs a reason`: an edit of a `liran-edited` comment without `reason` → `ok:false`. With a reason → `plan.liranChanges[0].action === 'edited'`, with before and after set.
  - `removed needs a reason and a liran id`: `removed:[{id:'c1'}]` where `c1` is `agent` → error; `removed:[{id:'c3', reason:'addressed in abc123'}]` → `c3` in `deletes` and in `liranChanges` as `removed`.
  - `outdated comment kept by id`: a live comment with `line:null, originalLine:12`, listed by `id` with an unchanged body → valid and untouched (not moved, not deleted).
  - `unanchored new thread moves to body`: a new thread on a line not in the anchors → `ok:true`, the body contains `Comments on lines no longer in the diff` and `` `x.go:99` ``, and `moved.length === 1`.
  - `review body edit by liran needs bodyReason`.
  - `change log`: a plan with one edit and one removal → the section contains both headings, both reasons and `Before:`. An empty plan → `''`.
  - `secret scan`: finds a 40-char token inside the text; ignores `'abc'`.

- [ ] **Step 2: Run** `node pr-review/plugin/check.mjs`. Expected: the new tests fail.

- [ ] **Step 3: Implement the exports.** For `diffAnchors`, walk the `@@ -a,b +c,d @@` hunks, tracking the old and new line counters. Keep the path from `+++ b/<path>`, falling back to `--- a/<path>` when the new side is `/dev/null`. Skip `Binary files` lines and `\` lines.

- [ ] **Step 4: Run** `node pr-review/plugin/check.mjs`. Expected: everything prints `ok`.

- [ ] **Step 5: Commit.**
```bash
git add pr-review/plugin/logic.mjs pr-review/plugin/check.mjs
git commit -s -m "pr-review: merging the draft, with Liran's comments and a log of every change to them"
```

---

### Task 4: `io.mjs` — GitHub, git, the Agent API, the session database

**Files:**
- Create: `pr-review/plugin/io.mjs`
- Modify: `pr-review/plugin/check.mjs`. Add a `--live` mode that runs **read-only** calls against the real repos.

**Interfaces:**
- Consumes: the shapes from Tasks 2–3.
- Produces (all async, throwing `Error` with the command's stderr on failure):
  - `run(cmd:string, args:string[], {cwd?, input?}) -> string`: `execFile`, with maxBuffer 64 MB.
  - GitHub:
    - `ghJson(args:string[]) -> any`
    - `me() -> string`
    - `ghToken() -> string`
    - `listOpenPRs(repo) -> PR[]`: REST `repos/R/pulls?state=open&per_page=100 --paginate`. `authorType` = `user.type`, `association` = `author_association`.
    - `listEvents(repo, number) -> Event[]`: issue comments, reviews (state ≠ PENDING) and review comments, all paginated.
    - `discussion(repo, number) -> string`: the markdown for `discussion.md`. It covers issue comments, submitted reviews, and review threads with their GraphQL `id` (from `pullRequest.reviewThreads`). Items are marked `**new**` after a given `sinceMs` (second param).
    - `threadIds(repo, number) -> Set<string>`
    - `prFiles(repo, number) -> string[]`
    - `pendingReview(repo, number, me) -> Draft|null`: GraphQL `pullRequest(number){ reviews(states:PENDING, first:1, author:me){ nodes{ id body comments(first:100){ nodes{ id body path line originalLine startLine diffSide startDiffSide pullRequestReviewThread? } } } } }`. Use `reviewThreads` to map comment → thread id if the comment node lacks it. Check the field names against GitHub's GraphQL schema with `gh api graphql` introspection while building, and record what was used in a comment.
    - `latestSubmittedReviewSha(repo, number, me) -> string|null`
    - `applyPlan({repo, number, prNodeId, reviewId:string|null, headSha, plan:Plan}) -> string`: returns the review id, and throws a `PartialWriteError` (exported class, with `.done:string[]`) on the first failed mutation. Mutations:
      - `addPullRequestReview(input:{pullRequestId, commitOID})`, only when there is no `reviewId`;
      - `updatePullRequestReview(input:{pullRequestReviewId, body})`;
      - `deletePullRequestReviewComment(input:{id})`;
      - `updatePullRequestReviewComment(input:{pullRequestReviewCommentId, body})`;
      - `addPullRequestReviewThread(input:{pullRequestReviewId, path, line, side, startLine?, startSide?, body})`;
      - `addPullRequestReviewThreadReply(input:{pullRequestReviewId, pullRequestReviewThreadId, body})`.
  - git:
    - `fetchHead(clone, repo, number) -> sha`
    - `ensureWorktree(clone, number, sha) -> {path, moved:boolean, dirty:boolean}`. Dirty = `git status --porcelain --untracked-files=no` is non-empty, in which case it doesn't move. Otherwise it runs `git -C wt checkout --detach sha`, and `git worktree add --detach` when the worktree is missing.
    - `ensureExclude(clone, lines:string[])`: resolves `git rev-parse --git-common-dir` and appends any missing lines to `info/exclude`.
    - `mergeBase(clone, a, b) -> sha`
    - `diff(clone, from, to) -> string`
    - `reachable(clone, sha) -> boolean`
  - Agent: `runAgent({url, apiKey, projectPath, sessionId, message, mode, model}) -> {status:number, sessionId?:string, text?:string, error?:string}`. It uses `http.request` with no timeout, and `text` is the concatenated `messages[].content`/`text` of the response. Check the field name on a real response in Task 7 and adjust.
  - Sessions: `sessionRows(dbPath = ~/.cloudcli/auth.db) -> rows`: `node:sqlite` `DatabaseSync(path, {readOnly:true})`, `SELECT session_id, custom_name, project_path, updated_at FROM sessions WHERE isArchived = 0 OR isArchived IS NULL`. Suppress the ExperimentalWarning.
  - Files: `readJson(path, fallback)`, `writeJsonAtomic(path, obj)`, `readText(path, fallback)`.

- [ ] **Step 1: Write the `--live` checks (read-only):**
  - `me()` → `'liran-funaro'`.
  - `listOpenPRs('Chaguar/committer')` → a non-empty array, where every item has a `headSha` of 40 hex chars and an `association` string.
  - `pendingReview` on the first PR → `null` or a `Draft` (shape assert).
  - `diffAnchors(await diff(...))` on that PR, run against a temporary bare clone in `os.tmpdir()`, not Liran's clone: it must not throw.
  - `sessionRows()` → contains a row whose `custom_name` matches `/PR/`.
  - `threadIds` → a `Set`.
- [ ] **Step 2: Run** `node pr-review/plugin/check.mjs --live`. Expected: it fails on the missing exports.
- [ ] **Step 3: Implement `io.mjs`.**
- [ ] **Step 4: Run** `node pr-review/plugin/check.mjs && node pr-review/plugin/check.mjs --live`. Expected: everything `ok`, with no write calls (grep the module: the only `graphql` mutation strings are in `applyPlan`, which `--live` never calls).
- [ ] **Step 5: Commit.**
```bash
git add pr-review/plugin/io.mjs pr-review/plugin/check.mjs
git commit -s -m "pr-review: GitHub, git, Agent API and session-database access"
```

---

### Task 5: `server.mjs` — the poll loop, a run, the RPC

**Files:**
- Create: `pr-review/plugin/server.mjs`, `pr-review/plugin/review-prompt.md`, `pr-review/plugin/manifest.json`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:
  - The manifest: `{"name":"pr-review","displayName":"PR Reviews","version":"1.0.0","description":"Overnight reviews of other people's PRs, left as pending GitHub reviews","author":"Liran Funaro","icon":"icon.svg","type":"module","slot":"tab","entry":"index.js","server":"server.mjs","permissions":[]}`
  - The HTTP server on `127.0.0.1:0`. It prints `{"ready":true,"port":N}` once listening. Routes:
    - `GET /status` → `{config:{ok, problems:string[], repos}, lastPollAt, nextPollAt, running:key|null, prs:[{key, repo, number, title, author, draft, mode, status: statusFor(...), statusDetail, nextRunAt, lastRunAt, liranChanges, sessionId, earlierSessionId, imported, prUrl}]}`.
    - `GET /log?key=<prKey>` → `{text}` JSON (the host's `rpc` parses JSON), holding the PR's `your-comments.log.md`, or `''`.
    - `/status` also carries `autoPatchMissing:boolean`. It is set when `/api/agent` answers 400 with a `permissionMode` error. The PR stays `waiting`, and the tab shows a banner naming launcher patch 28.
  - CLI: `node server.mjs --once Chaguar/common#278`. It runs that one PR now, ignoring the hourly limit but not safety rule 2, prints the outcome and exits. Task 7 uses it.
  - Exported for the check: `pollOnce(deps)` and `runOne(key, deps)`, where `deps` = `{io, now, config}`, so `check.mjs` can drive them with a fake io.

- [ ] **Step 1: Write the failing tests in `check.mjs`, using a fake `io`:**
  - `poll survives gh failure`: `listOpenPRs` throws for one repo → the other repo's PRs are still recorded, and the state file is written once with no entries lost.
  - `poll queues new PRs on first watch and records importedAt`.
  - `run: 409 keeps the PR waiting and doesn't count a run`: `lastRunAt` unchanged, status `waiting`.
  - `run: claude-config PR is skipped`: `prFiles` includes `.claude/settings.json` → status `skipped`, and `runAgent` is never called.
  - `run: bad output writes nothing`: the agent's text has no fence and the retry has none either → `applyPlan` is never called, and the status is `failed` with detail `bad output`.
  - `run: secret blocks the write`: the block body contains the configured `apiKey` → no `applyPlan`, and `failed: secret in review`.
  - `run: draft changed during run → one retry, then fail`.
  - `run: partial write keeps the backup path in the detail`.
  - `poll marks closed PRs`: an entry whose PR is no longer in the open list → status `closed`, entry kept.
  - `run: 404 starts a new session`: the stored `sessionId` → 404 → a second `runAgent` with no `sessionId` and the first-run prompt; the new id is stored, and the detail says the old session was gone.
  - `run: 400 on auto sets autoPatchMissing` and leaves the PR `waiting`.
  - `run: baseline`: with no `lastReviewedSha` and `latestSubmittedReviewSha` returning `s1`, `since-last.patch` is written from `s1`. When `reachable(s1)` is false, there's no patch, and `pr.md` says the history was rewritten.
  - `run: dirty worktree is left alone`: `ensureWorktree` returns `dirty:true` → `pr.md` says the checkout is behind the PR head and why.
  - `run: import continues the matched session in its folder`: the first run on an imported PR with a matching session row → `runAgent` is called with that `sessionId` and with `projectPath` = the row's `project_path`. When that folder has a problem (`folderSettingsProblems` non-empty), it's a new session in the worktree instead, with `earlierSessionId` set.
- [ ] **Step 2: Run** `node pr-review/plugin/check.mjs`. Expected: the new tests fail.
- [ ] **Step 3: Implement `server.mjs`.** A run follows the spec's "A run" steps 1–5 in order, using the Global Constraints values. Specifics:
  - Write `.claude/settings.local.json` in the worktree (only when it's absent or differs).
  - The secrets for `findSecrets` are the config's `apiKey`, `io.ghToken()`, and every string value of `env` in `~/.claude/settings.json`. Read them once per run.
  - `pr.md` states the run's mode in one line: `This run may build and run tests: yes|no`.
  - The first message is the prompt file with `{{PR}}`, `{{REPO}}`, `{{CONTEXT}}` (the context dir) and `{{WORKTREE}}` filled in.
  - The update message is:
    `PR {{REPO}}#{{PR}} changed: {{REASONS}}. Context refreshed in {{CONTEXT}}. Review what changed since your last review, merge with pending-review.json under the same rules, and end with the review block.`
  - The import message is `The PR review plugin now maintains your pending draft for this PR. ` followed by the first message.
  - The retry message, sent at most once per run, is:
    `Your reply had no valid review block (errors: {{ERRORS}}). Reply with only the block.`
  - Polling: `setTimeout` chaining with `pollMinutes`, re-reading the config each time. After each poll, if nothing is running, start `pickNext`; when a run finishes, check again immediately.
  - `recoverOnStart` runs at boot.
- [ ] **Step 4: Write `review-prompt.md`.** It must cover every bullet of the spec's "The review prompt" section, and specify the output block exactly as in the spec's step 3. It names the context files and their meaning, including the origin tags and `liran-deleted`.
- [ ] **Step 5: Run** `node pr-review/plugin/check.mjs`. Expected: everything `ok`. Then run `node pr-review/plugin/server.mjs` with no config. Expected: it prints the ready line, `curl` of `/status` shows `config.ok:false` with a "config file missing" problem, and nothing is polled.
- [ ] **Step 6: Commit.**
```bash
git add pr-review/plugin/server.mjs pr-review/plugin/review-prompt.md pr-review/plugin/manifest.json pr-review/plugin/check.mjs
git commit -s -m "pr-review: the poll loop, a review run, and the status RPC"
```

---

### Task 6: The tab — `index.js` and `icon.svg`

**Files:**
- Create: `pr-review/plugin/index.js`, `pr-review/plugin/icon.svg`
- Modify: `pr-review/plugin/check.mjs`. Add a jsdom render test, run only when a jsdom dir is passed, the same way `agents/pill-check.mjs` does.

**Interfaces:**
- Consumes: the `GET /status` and `GET /log` shapes from Task 5, through `host.rpc('GET', 'status')` and `host.rpc('GET', 'log?key=…')`.
- Produces: `export async function mount(container, host)` and `export function unmount(container)`, in a shadow root styled with the app's CSS variables like `cost/plugin/index.js`.

- [ ] **Step 1: Write the failing render test.** Mount with a stubbed `host.rpc` returning two PRs, one `waiting` with `nextRunAt` and one `failed` with detail `partial write — backup at /x`, plus `config.ok:false` and `autoPatchMissing:true`. Assert:
  - the problem banner text, and the patch 28 banner;
  - one table per repo;
  - each row has a link to `https://github.com/<repo>/pull/<n>`;
  - an `Open session` link to `/session/<sessionId>`;
  - `next run after HH:MM`;
  - the failed detail;
  - `2 of your comments changed` for `liranChanges:2`;
  - a `read-only` marker for `mode:'default'`.
- [ ] **Step 2: Run** `node pr-review/plugin/check.mjs --dom <jsdom dir>`. Expected: it fails.
- [ ] **Step 3: Implement the tab.** It refreshes every 30 s while mounted (cleared in `unmount`). "N of your comments changed" opens the log text in a `<pre>` panel under the row. Times use the local timezone. The icon is a simple 24×24 stroke SVG with `currentColor`.
- [ ] **Step 4: Run** the same command. Expected: `ok`.
- [ ] **Step 5: Commit.**
```bash
git add pr-review/plugin/index.js pr-review/plugin/icon.svg pr-review/plugin/check.mjs
git commit -s -m "pr-review: the PR Reviews tab"
```

---

### Task 7: Install, docs, and the first real run

**Files:**
- Modify: `install.sh`. Add a `--no-pr-review` flag and a block after the cost tab's.
  - Copy `manifest.json index.js server.mjs logic.mjs io.mjs review-prompt.md icon.svg` into `$PLUGINS/pr-review/`.
  - When `~/.config/cloudcli/pr-review.json` is absent, write it (umask 077) with the Global Constraints defaults, the two repos mapped to `~/workspace/chaguar-committer` and `~/workspace/chaguar-common` (expanded), and `"apiKey": ""`.
  - Print `create an API key in Settings > API & Tokens and put it in ~/.config/cloudcli/pr-review.json, then enable PR Reviews in Settings > Plugins`.
- Modify: `README.md` (a feature row and a section on what it does, the config, the safety rules in brief, the `--once` command, and the check commands), and `history.md` (an entry in the kit's style).

- [ ] **Step 1: Write the install block and run** `./install.sh`. Expected: the files are in `~/.claude-code-ui/plugins/pr-review/`, the config exists with mode `600` (`stat -c %a`), and re-running leaves the existing config untouched.
- [ ] **Step 2: README and history.** Add both entries.
- [ ] **Step 3: Commit.**
```bash
git add -p install.sh README.md history.md
git commit -s -m "pr-review: installed by install.sh, documented"
```
- [ ] **Step 4: First real run (needs Liran's OK).** Stop and ask Liran to:
  - create the API key and put it in the config;
  - restart CloudCLI if Task 1 Step 6 is still pending;
  - pick one PR for the first run.

  Then run `node ~/.claude-code-ui/plugins/pr-review/server.mjs --once <repo>#<n>` in the background and watch it with Monitor; it may run for a long time. Verify:
  - the worktree `<clone>.pr-review.<n>` exists at the PR head, and `.pr-review/` doesn't appear in `git -C <worktree> status`;
  - the session opens at `/session/<id>`, in auto mode (or read-only for an outside author);
  - a pending review appears on the PR for Liran only (`pendingReview` returns it), and nothing was submitted;
  - `posted.json` matches the live draft.

  Fix the field-name assumptions flagged in Task 4 (comment-to-thread mapping, the `messages` text field) if the real response differs, and re-run `check.mjs`.
- [ ] **Step 5: The merge path (needs Liran's OK).** Liran edits one of the agent's comments in GitHub and adds one of his own. Run `--once` again on the same PR. Verify:
  - his added comment is still there;
  - the log records any change to his comments, with a reason;
  - `your-comments.log.md` is readable from the tab.
- [ ] **Step 6: Enable.** Liran enables the plugin in Settings > Plugins. Confirm `/status` through `/api/plugins/pr-review/rpc/status` shows both repos with the open PRs by others queued (14 at planning time).
- [ ] **Step 7: Commit any fixes from Steps 4–5.**
```bash
git add pr-review/plugin/
git commit -s -m "pr-review: fixes from the first real run"
```
