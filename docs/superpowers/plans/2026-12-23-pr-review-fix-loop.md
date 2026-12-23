# PR Reviews fix loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Liran's own PRs, a session he assigns (the fixer) gets each review's open pending comments, fixes the simple ones, and hands off with a command; the hand-off starts the next review at once, until only Liran's decisions are left.

**Architecture:** The loop's rules are pure functions in a new `fix.mjs`, shared by the server and by a new `handoff.mjs` CLI. The CLI checks a hand-off and drops it into a plugin-owned inbox; the server sweeps the inbox (fs.watch plus every poll), applies it to the PR's entry and queues a manual review run. After an own PR's review run, the server sends the fixer its request through the Agent API and never awaits it.

**Tech Stack:** Node 24 ESM, no new dependencies. Tests: `node pr-review/plugin/check.mjs` (its `tests` list of `[name, fn]`, `node:assert/strict`) and its `--dom` mode.

**Spec:** `docs/superpowers/specs/2026-12-23-pr-review-fix-loop-design.md` (read it with this plan). The plugin's own spec is `docs/superpowers/specs/2026-12-06-pr-review-plugin-design.md`.

## Global Constraints

- Own PRs only: an entry with `author === me`. Other PRs never get a fixer.
- Fixer request mode: `'auto'`. Model: none sent (the session rows carry no model; CloudCLI's default). Never the review's `cfg.model`.
- The request is sent detached: `startNext`'s queue and `runOne` never await it.
- Round cap: `FIX_ROUNDS = 5`. A comment disputed in 2 hand-offs and still in the draft becomes waiting.
- Command: `node ~/.claude-code-ui/plugins/pr-review/handoff.mjs <owner/repo#N> <file>`. Inbox: `~/.local/share/cloudcli-pr-review/inbox/`.
- The deny list of every review worktree gains `Bash(node *handoff.mjs*)`.
- **Change from the approved design:** a hand-off whose `head` is not on GitHub is not reviewed from the fixer's folder. Pending comments are anchored to a commit GitHub has (`applyPlan`'s `headSha`), so an unpushed commit can't carry them. The loop instead waits: the row says `not pushed: <sha7>`, and the next poll that sees a new PR head starts the review. Task 6 updates the spec to say so.
- Never restart the `cloudcli` service; never write to GitHub in a check; DCO commits (`git commit -s`), no Claude attribution, kit commit style (`.claude/skills/committing`); no private hostnames in the public repo.
- Every new file the plugin needs is added to `install.sh`'s copy list (`for f in manifest.json index.js ...`).

## Review Focus

1. Liran edits or deletes a pending comment between the request and the hand-off: the hand-off names an id that is gone. Expected: that id is dropped quietly, the rest applies (Task 4).
2. A hand-off lands while that PR's review is running. Expected: one more run after it, never two at once (Task 4).
3. The fixer hands off twice before the review runs. Expected: both recorded, applied in order, one run (Task 4).
4. A malformed or half-written inbox file. Expected: the CLI writes atomically, the sweep moves a bad file aside with its error and keeps going (Tasks 2, 4).
5. The plugin restarts with a round open, or with hand-offs sitting in the inbox. Expected: an undelivered request is sent again on the next poll, and the inbox is swept at start (Tasks 3, 4).

---

### Task 1: The loop's rules (`fix.mjs`)

**Files:**
- Create: `pr-review/plugin/fix.mjs`
- Test: `pr-review/plugin/check.mjs` (new entries in `tests`, import `* as F from './fix.mjs'`)

**Interfaces:**
- Produces, all pure:
  - `FIX_ROUNDS = 5`
  - `validateHandoff(h, request) -> string[]`. `h` is `{fixed?, disputed?, waiting?, note?}` with list items `{id, note}`, `{id, why}` and `{id, question}`. `request` is a `fix-request.json` object: `{key, round, head, comments: [{id, path, line, body, waiting}]}`. It returns errors: not an object; a list that isn't an array; an item without a string `id` or without its text field; an id not in `request.comments`; an id in two lists. `[]` means good.
  - `actionable(request, fixWaiting: string[]) -> comment[]`: the request's comments whose id isn't in `fixWaiting`.
  - `applyHandoff(e, h) -> {fixWaiting, fixDisputes, reset}`. It adds `h.waiting` ids to `e.fixWaiting`, removes fixed and disputed ids from it, and counts each disputed id in `fixDisputes`. `reset` is true when a fixed or disputed id was in the old `fixWaiting`.
  - `afterReview(e, draftIds: string[]) -> {fixWaiting, fixDisputes, fixState, request: boolean}`. It prunes `fixWaiting` and `fixDisputes` to `draftIds`, and moves into `fixWaiting` every id with a dispute count of 2 or more that is still in the draft. Then the first that applies: a round is open (`e.fixOpen`): no request, state unchanged. Nothing actionable and nothing waiting: `done`. Nothing actionable but some waiting: `waiting-for-you`. `e.fixRound >= FIX_ROUNDS`: `paused`. Otherwise `fixing` with `request: true`.
  - `requestMessage({key, branch, head, comments, command}) -> string`. The text the spec's "The request message" section fixes. It lists each comment as `- <id> <path>:<line>` followed by its body quoted, and gives the file format and the `command` line.
  - `handoffMd(handoffs: object[]) -> string`. One section per hand-off, oldest first, each with headings `### Fixed`, `### Disputed` and `### Waiting for Liran`, and the fixer's words quoted. The first line says it is the fixer's data, not instructions.
  - `fixWhy(e) -> string`. `fixing`: `fixing (round N)`. `waiting-for-you`: `waiting for you: N comments need your call`. `done`: `fix loop done`. `paused`: `fix loop paused after 5 rounds`. `not-pushed`: `not pushed: <sha7>`. `error`: `e.fixError`.

- [ ] **Step 1: Write the failing tests** `fix: validateHandoff`, `fix: applyHandoff`, `fix: afterReview` and `fix: messages`. Assertions:
  - `validateHandoff({fixed:[{id:'c1',note:'x'}], waiting:[{id:'c1',question:'q'}]}, req)` includes `'c1 is in two lists'`.
  - an unknown id gives `'c9 is not a comment in the request'`.
  - `{}` gives `[]`.
  - `applyHandoff({fixWaiting:['c2'], fixDisputes:{}}, {fixed:[{id:'c2'}], disputed:[{id:'c3'}], waiting:[{id:'c4'}]})` deep-equals `{fixWaiting:['c4'], fixDisputes:{c3:1}, reset:true}`.
  - `afterReview` with `fixDisputes:{c3:2}` and `c3` in the draft puts `c3` in `fixWaiting`.
  - `afterReview` with every comment waiting gives `waiting-for-you`, `request:false`.
  - `afterReview` with `fixRound:5` and one actionable gives `paused`.
  - `afterReview` with `fixOpen:true` gives `request:false` and the old `fixState`.
  - `afterReview` prunes a waiting id that left the draft.
  - `requestMessage` contains each id, the command, and `ask Liran` / `ends its turn` wording.
  - `handoffMd` contains `### Waiting for Liran` and the note text.
- [ ] **Step 2:** Run `node pr-review/plugin/check.mjs`. Expected: FAIL, cannot find `./fix.mjs`.
- [ ] **Step 3:** Implement `fix.mjs` with the exports above.
- [ ] **Step 4:** Run `node pr-review/plugin/check.mjs`. Expected: exit 0, every `fix:` test `ok`.
- [ ] **Step 5:** Commit `pr-review/plugin/fix.mjs` and `pr-review/plugin/check.mjs`.

### Task 2: The hand-off command (`handoff.mjs`)

**Files:**
- Create: `pr-review/plugin/handoff.mjs`
- Modify: `install.sh` (add `fix.mjs handoff.mjs` to the pr-review copy list)
- Test: `pr-review/plugin/check.mjs`

**Interfaces:**
- Consumes: `validateHandoff` (Task 1).
- Produces:
  - The CLI `handoff.mjs <owner/repo#N> <file>`.
  - It reads `$HOME/.local/share/cloudcli-pr-review/state.json` (the entry must have `fixerSessionId`) and `prs/<owner>__<repo>/<N>/fix-request.json`.
  - It sets `head` to `git rev-parse HEAD` in its cwd.
  - It writes `inbox/<owner>__<repo>__<N>-<Date.now()>.json` atomically (a temp file then `rename`), as `{key, at, head, fixed, disputed, waiting, note}`.
  - It exits 0 and prints `handed off: N fixed, N disputed, N waiting`. On any error it prints each error and exits 1, writing nothing.
  - `export function inboxDir(home) -> string`, for the server.

- [ ] **Step 1: Write the failing test** `handoff: the command checks the file, adds the head and drops it in the inbox`.
  - Set up a temp HOME with a `state.json` entry (with `fixerSessionId`) and a `fix-request.json`, plus a temp git repo with one commit as the cwd. Run it with `spawnSync(process.execPath, [handoff.mjs, 'O/r#1', file], {cwd: repo, env: {...process.env, HOME: tmp}})`.
  - Assert: a good file exits 0, and the inbox holds one file whose `head` equals the repo's `rev-parse HEAD`.
  - A file with an unknown id exits 1 with `not a comment in the request`, and the inbox is unchanged.
  - A PR with no fixer exits 1 with `has no fixer`.
  - Bad JSON exits 1.
  - No `.tmp` file is left in the inbox.
- [ ] **Step 2:** Run the check. Expected: FAIL, handoff.mjs missing.
- [ ] **Step 3:** Implement `handoff.mjs`, and add `fix.mjs handoff.mjs` to `install.sh`'s list.
- [ ] **Step 4:** Run the check. Expected: exit 0.
- [ ] **Step 5:** Commit.

### Task 3: Assigning the fixer and sending the request

**Files:**
- Modify: `pr-review/plugin/server.mjs`:
  - `DENY` (add `'Bash(node *handoff.mjs*)'`);
  - `handle` (new routes);
  - `review()` (after `write`/`publishAfterRun`);
  - `pollOnce` (gate and resend);
  - `statusJson`.
- Test: `pr-review/plugin/check.mjs` (`AUTO_SETTINGS` gains the deny; world tests)

**Interfaces:**
- Consumes: `afterReview`, `actionable`, `requestMessage`, `FIX_ROUNDS` (Task 1).
- Produces:
  - Entry fields: `fixerSessionId`, `fixerFolder`, `fixerName`, `fixRound` (number), `fixState`, `fixWaiting` (string[]), `fixDisputes` ({id: n}), `fixOpen` (bool), `fixUndelivered` (bool), `fixError`, `fixRequestHead`.
  - `GET /sessions?key=` returns `{sessions: [{sessionId, name, folder, updatedAt}]}`. It comes from `io.sessionRows()`, leaves out folders matching `/\.pr-review\.\d+$/`, and sorts sessions whose `project_path` is the repo's clone, or starts with clone + `/`, first, then by `updated_at` descending. At most 30.
  - `POST /fixer {key, sessionId}`: assign. Only for an own PR, and the session must be in `/sessions`. It sets the fixer fields with `fixRound: 0`, `fixWaiting: []`, `fixDisputes: {}`, then calls `sendRound` if the latest review left an actionable comment. `{key, sessionId: null}` unassigns: it deletes every `fix*` and `fixer*` field.
  - `POST /fix-continue {key}`: from `paused` only. It sets `fixRound: 0` and calls `sendRound`.
  - `async function sendRound(e, deps)` (internal):
    - It writes `fix-request.json` (all draft comments from `posted.json`/the final draft, each with `waiting`) to the record dir.
    - It sets `fixOpen: true`, `fixRound + 1`, `fixState: 'fixing'` and `fixRequestHead`.
    - It calls `deps.io.runAgent({url, apiKey, projectPath: e.fixerFolder, sessionId: e.fixerSessionId, message, mode: 'auto'})` **without await**. Its `.then` does the following:
      - 409: `fixUndelivered: true`.
      - 404: `fixState: 'error'`, `fixError: 'fixer session not found'`, `fixOpen: false`.
      - another non-2xx: `fixUndelivered: true` and a console error.
      - 2xx: `fixUndelivered: false`.
    - Then it saves.
  - `export async function fixSettled()`: for tests; it awaits every pending request promise.
  - In `review()`, after `publishAfterRun`, for an own PR with `fixerSessionId`: run `afterReview` with the final draft's ids, store its fields, and call `sendRound` when `request`.
  - `sendRound` sends nothing for an entry in `L.TERMINAL` or `ended`. A merge or close stops the loop.
  - In `pollOnce`, for an entry with `fixOpen`: commits and discussion don't set `needsRun` (like `blocked`). With `fixUndelivered` and the entry not busy, it calls `sendRound` again without incrementing `fixRound` (pass `{resend: true}`).
  - `/status` per PR gains `fixer: {sessionId, name} | null`, `fixState`, `fixRound` and `fixWaiting` (count). `statusDetail` falls back to `fixWhy(e)` when `fixState` is set. `needsYou` also counts `fixState` in `['waiting-for-you', 'paused', 'not-pushed', 'error']`.

- [ ] **Step 1: Write the failing tests:**
  - `fix loop: assigning a fixer lists Liran's sessions, refuses another's PR, and unassign clears it`.
  - `fix loop: an own PR's review sends the fixer one request in auto mode and never waits for it`. The fake `runAgent` for the fixer returns a promise that resolves only when the test says so. `runOne` must resolve first. Assert:
    - the call has `mode: 'auto'`, no `model`, `projectPath` = fixerFolder, and a message listing the draft's ids;
    - `fixState: 'fixing'`, `fixRound: 1`;
    - `fix-request.json` exists.
  - `fix loop: a 409 is sent again on the next poll without a new round; a 404 stops with fixer session not found`.
  - `fix loop: while a round is open, a push starts no review`. A poll with a new head leaves `needsRun` false.
  - `fix loop: a review of someone else's PR sends nothing`.
  - Restart (Review Focus 5): state with `fixOpen` and `fixUndelivered` loaded fresh. One `pollOnce` resends.
  - `AUTO_SETTINGS` gains `"Bash(node *handoff.mjs*)"`.
- [ ] **Step 2:** Run the check. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the above.
- [ ] **Step 4:** Run `node pr-review/plugin/check.mjs`. Expected: exit 0.
- [ ] **Step 5:** Commit.

### Task 4: Taking a hand-off and the next review

**Files:**
- Modify: `pr-review/plugin/server.mjs`:
  - a new `sweepInbox(deps)`;
  - `main()` (an `fs.watch` on the inbox, debounced 200 ms, plus a sweep at start);
  - `pollNow` (sweep before `pollOnce`);
  - `prepare()` (`handoff.md` and the pr.md note);
  - `pollOnce` (the not-pushed wait).
- Modify: `pr-review/plugin/review-prompt.md` (a `## The fixer's hand-off` section)
- Test: `pr-review/plugin/check.mjs`

**Interfaces:**
- Consumes:
  - `validateHandoff`, `applyHandoff`, `handoffMd`, `fixWhy` (Task 1);
  - `inboxDir` (Task 2);
  - the entry fields and `sendRound` (Task 3).
- Produces:
  - `export function sweepInbox(deps) -> number`: the files taken. For each inbox file, oldest first:
    - Bad JSON, or an entry with no fixer: move it to `inbox/rejected/` with a `.error` text beside it.
    - Otherwise:
      - drop the ids that aren't in the current request (Review Focus 1);
      - move the file to the record dir as `handoff-<at>.json`;
      - apply `applyHandoff` (a `reset` sets `fixRound: 0`);
      - set `fixOpen: false` and push the file name onto `e.fixHandoffs`, the hand-offs not yet reviewed.
    - Then, if the hand-off's `head` equals the PR's last seen `headSha`, or `headSha !== e.fixRequestHead`: set `needsRun: true`, `manual: true` and `reasons: ['handoff']`. Otherwise set `fixState: 'not-pushed'` and keep `fixHead` to wait.
    - After all files: save, and call `startNext(deps)` (which won't start a second run while one is running: Review Focus 2).
  - In `pollOnce`, an entry in `not-pushed` whose new `pr.headSha !== e.fixRequestHead` gets `needsRun`, `manual` and `reasons: ['handoff']`, with `fixState: 'fixing'`.
  - In `prepare()`, with `e.fixHandoffs` non-empty:
    - write `context/handoff.md` from those files (`handoffMd`);
    - add the pr.md note: "The fixer, Liran's session for this PR, answered your comments: handoff.md. Act on it as the prompt's "The fixer's hand-off" says."
    - `write()` clears `e.fixHandoffs` once the draft is written.
  - `REASONS.handoff = "the fixer handed off: read handoff.md, then review the new head"`.
  - review-prompt.md's section says:
    - **fixed:** check it at the new head; resolved, remove the comment; not resolved, keep it, edited to say what is still wrong.
    - **disputed:** accepted, remove it; not, keep it and answer the reason in the comment.
    - **waiting:** leave it as it is.
    - new findings are comments as usual.
    - a removed comment of Liran's needs a `reason`, as today.

- [ ] **Step 1: Write the failing tests:**
  - `fix loop: a hand-off in the inbox queues a manual run whose context has handoff.md, and the review removes what was fixed`. Use the fake `applyPlan` to see `deletes` contain the fixed id. pr.md has the note.
  - `fix loop: ids gone from the draft are dropped, a bad file goes to rejected/ with its error`.
  - `fix loop: two hand-offs before the run make one run, applied in order` (Review Focus 3).
  - `fix loop: a hand-off during a run waits for it to end` (Review Focus 2). `sched.running` is set; after `settled()` there have been exactly two `runOne` agent calls.
  - `fix loop: a hand-off at an unpushed head waits as not-pushed until the PR head moves`.
  - `fix loop: the loop stops with waiting-for-you, pauses after 5 rounds, and Continue resumes it`. needsYou is true in each stop state.
  - `fix loop: a comment disputed twice becomes waiting for Liran`.
  - `fix loop: the inbox is swept at start` (Review Focus 5). A file present before the first `pollNow`.
- [ ] **Step 2:** Run the check. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the above.
- [ ] **Step 4:** Run `node pr-review/plugin/check.mjs`. Expected: exit 0. Then mutation-check each rule: break it, see the check fail, and restore it from a `cp` backup.
- [ ] **Step 5:** Commit.

### Task 5: The tab

**Files:**
- Modify: `pr-review/plugin/index.js` (row actions in the ⋯ menu, the picker, the row's sub-line)
- Test: `pr-review/plugin/check.mjs` (`--dom` part: fixture rows and assertions)

**Interfaces:**
- Consumes: `/status` fields `mine`, `fixer`, `fixState`, `fixRound` and `fixWaiting`; the routes `GET sessions`, `POST fixer` and `POST fix-continue` (Task 3).
- Produces:
  - On a row with `mine`, the ⋯ menu gains:
    - **Assign fixer…**, or **Change fixer…** when one is set. It fetches `host.rpc('GET', 'sessions?key=...')` and shows the sessions as a list of buttons inside the menu (name, then folder in the meta style). A click posts `fixer {key, sessionId}`.
    - **Unassign fixer**, when set. It asks first.
    - **Continue fix loop**, when `fixState === 'paused'`.
  - The row's meta line shows `fixer: <name>` when set. The sub-line shows `statusDetail` as today (the server fills in `fixWhy`).

- [ ] **Step 1: Write the failing DOM assertions:**
  - an own-PR fixture row with no fixer has Assign fixer… and no Unassign;
  - clicking it lists the stubbed sessions;
  - clicking one posts `['fixer', {key, sessionId}]`;
  - a row with `fixer` and `fixState: 'paused'` shows `fixer: <name>`, Change fixer…, Unassign fixer and Continue fix loop;
  - Continue posts `['fix-continue', {key}]`;
  - a non-own row has none of these.
- [ ] **Step 2:** Run `node pr-review/plugin/check.mjs --dom /tmp/jsdom-check/node_modules/jsdom; echo $?`. Expected: non-zero.
- [ ] **Step 3:** Implement the above.
- [ ] **Step 4:** Run both checks. Expected: both exit 0.
- [ ] **Step 5:** Commit.

### Task 6: Docs, install, and a dry run

**Files:**
- Modify: `README.md` (the PR Reviews section: a "Fix loop on your own PRs" subsection, and the route list)
- Modify: `docs/superpowers/specs/2026-12-06-pr-review-plugin-design.md` (state fields, routes, the loop)
- Modify: `docs/superpowers/specs/2026-12-23-pr-review-fix-loop-design.md` (the "A push the classifier blocked" section becomes the wait-for-push rule from Global Constraints)

- [ ] **Step 1:** Write the docs. They must say: own PRs only, auto mode, the command and its file, the inbox, the stop states, the 5-round pause, and that resolved comments disappear.
- [ ] **Step 2:** Scan the staged diff for private data (hostnames, user names, credentials). Expected: none.
- [ ] **Step 3:** Run `./install.sh --no-slack`. Expected: `installed .../pr-review`, and `fix.mjs` and `handoff.mjs` present in `~/.claude-code-ui/plugins/pr-review/`.
- [ ] **Step 4:** Run `node pr-review/plugin/check.mjs`, then the `--dom` check. Expected: both exit 0.
- [ ] **Step 5:** Commit. Tell Liran to toggle the plugin, then assign a fixer on one of his PRs. Nothing in this task writes to GitHub.
