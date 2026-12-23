# The fix loop off GitHub, with external comments: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While a fixer is assigned to Liran's own PR, the reviewer and fixer talk through a local draft the plugin keeps, external reviewers' comments join the loop, and his GitHub draft is written only when the loop rests.

**Architecture:** A new pure module `loop.mjs` holds the local draft's rules (view, split, rest, take-back). `logic.mjs` validates the new `external` field, `fix.mjs` carries external comments through request and hand-off, and `server.mjs` switches its run, round, sweep and rest paths on loop mode. A `Publish replies` route and button send the replies without the waiting items.

**Tech Stack:** Node.js ESM, no dependencies; GitHub GraphQL/REST via `gh`; the CloudCLI plugin tab (`index.js`); tests in `check.mjs` (plain `assert`, fake `io`), the tab checked with jsdom.

**Spec:** `docs/superpowers/specs/2026-12-23-pr-review-loop-external-comments-design.md`, which changes `docs/superpowers/specs/2026-12-23-pr-review-fix-loop-design.md`.

## Global Constraints

- Loop mode: `e.author === me && e.fixerSessionId`. Without a fixer, own PRs and other PRs behave exactly as today; every existing check keeps passing.
- During the loop, nothing is written to Liran's GitHub draft except edits/removals/audit of **his** comments (as today).
- Local ids are `L1`, `L2`, … and never reused (`loop.next` only grows).
- Marks: the plugin's text gets `withMark(body, 'agent')`; a `fromLiran` reply gets no mark and is recorded `liran: true` in `posted.json`.
- No reply is written for an external id in `fixWaiting`.
- Rest states: `done`, `waiting-for-you`, `paused`, `error`, and unassign. Never `not-pushed`.
- Secrets: every text written to GitHub at a rest or a Publish replies goes through `L.findSecrets` first, as runs and publishes do.
- Checks: `node pr-review/plugin/check.mjs` exits 0 (a 13 is a hang); `node pr-review/plugin/check.mjs --dom /tmp/jsdom-check/node_modules/jsdom` exits 0.
- Commits: kit style (`<area>: <what is true now>`, prose body, last sentence names the check), `git commit -s -F <file>`, no Claude attribution, files added by name.
- Never run the plugin server, `--once` or the Agent API, and never restart `cloudcli`; install with `./install.sh --no-slack` at the end only.
- The kit is public: no hostnames, user names or secrets in code, tests or docs.

## Review Focus

1. **A rest outside a run after the head moved** (fixer error, unassign): line items go on their file as `(line N) …`, so GitHub rejects nothing. — test in Task 5.
2. **Liran edits a plugin-written item between a rest and the next loop**: it stays in his draft as his, and is not deleted. — test in Task 4.
3. **A reply or question carrying a secret**: the rest refuses to write it and the row says so. — test in Task 5.
4. **Liran publishes the whole draft himself** (GitHub, or the existing Publish): the next loop doesn't write the published replies again. — test in Task 4.
5. **Publish replies fails after the take-back**: the waiting items are written back on the next poll. — test in Task 6.

---

### Task 1: `loop.mjs`, the local draft's rules

**Files:**
- Create: `pr-review/plugin/loop.mjs`
- Modify: `install.sh` (copy list gains `loop.mjs`)
- Test: `pr-review/plugin/check.mjs` (unit tests, prefix `loop:`)

**Interfaces:**
- Produces, all pure:
  - `emptyLoop(): Loop` → `{ active: false, head: null, next: 1, comments: [], external: [], replies: {}, written: {} }`.
    - `comments[]`: `{ id: 'L<n>', path, line, side, startLine, startSide, subjectType: 'LINE'|'FILE', body, replyTo?: <threadId> }`.
    - `external[]`: `{ id, take: 'change'|'no-change', note }`.
    - `replies`: `{ [externalId]: { body, fromLiran: boolean, kind: 'thread'|'issue'|'review', author, quote } }`.
    - `written`: `{ [key]: { githubId, kind: 'comment'|'reply', body, fromLiran?: boolean } }`, where `key` is a local id or an external id.
  - `loopComments(loop): Comment[]` → each local item in `pending-review.json` shape: `{ id, threadId: c.replyTo ?? null, path, line, side, startLine, startSide, originalLine: c.line, subjectType, body, origin: 'agent', marked: true }`.
  - `splitPlan(loop, plan): { loop, github }`. `plan` is `validateDesired`'s plan, whose threads, replies, edits and deletes may name local ids. `github` is `{ threads: [], replies: [], edits, deletes }` with only GitHub ids. New threads and replies become local items. Edits of local ids change `body`, plus `line`/`side`/`startLine`/`startSide` when the edit carries them. Deletes of local ids drop the items. `plan.external`, when present, replaces `loop.external`.
  - `restPlan(loop, { fixWaiting, questions, moved }): { threads, replies, summary }`.
    - `questions` is `{ [id]: question }`.
    - `threads` and `replies` are `applyPlan` entries, each carrying `key`.
    - A local item becomes a thread, or a reply when it has `replyTo`; the body is `withMark(body, 'agent')`. A waiting item gets `\n\n**The fixer asks:** <question>` appended.
    - `moved: true` puts a line item on its file as `(line N) <body>`.
    - A reply of an external `kind: 'thread'` id that is neither waiting nor in `loop.external` becomes a reply on that thread. The body is marked, unless `fromLiran`.
    - Issue and review replies go to `summary: string[]`, each `> @<author>: <quote>` then the reply.
  - `afterRest(loop, created: { [key]: githubId }, plan): Loop` → moves written items into `written` (with the body as written), and empties `comments`. Moves written thread replies out of `replies`, and keeps issue/review replies. Sets `active: false`.
  - `takeBack(loop, tagged): { loop, deletes: string[] }`. `tagged` is `tagOrigins`' output.
    - Every `agent`-origin comment comes back: under its `written` key when it has one, else under a new local id. A comment the plugin wrote at a rest that has no `written` key yet takes a new id too.
    - A `written` reply whose body is unchanged comes back to `replies`. `fromLiran` ones are compared by body, since they are tagged `liran-added`.
    - A `written` key whose `githubId` is not in the draft is dropped: Liran deleted it or published it.
    - Sets `active: true`.

- [ ] **Step 1: Write the failing tests** in `check.mjs`'s unit section:
  - `loop: splitPlan keeps new findings local and sends only his edits to GitHub`. The plan has `threads: [{path:'a.go', line:3, side:'RIGHT', body:'x'}]`, `edits: [{id:'L1', body:'y'}, {id:'c9', body:'his'}]`, `deletes: ['L2']`, and `external: [{id:'PRRT_e', take:'change', note:'n'}]`, against a loop holding L1 and L2 with `next: 3`. Assert:
    - the local ids are `['L1','L3']`, L1's body is `'y'`, and `next` is 4;
    - `github.edits` equals `[{id:'c9', body:'his'}]`, and `github.threads` and `github.deletes` are empty;
    - `loop.external` is the plan's.
  - `loop: an edit with a line moves a local item`. The edit is `{id:'L1', body:'z', line: 9}`, and L1's line is 9.
  - `loop: restPlan writes waiting items with the question, replies only when resolved and not waiting`. The loop has items L1 (waiting) and L2, and replies for `PRRT_a` (resolved), `PRRT_b` (in `fixWaiting`), `PRRT_c` (still in `external`) and `IC_d` (kind `issue`). Assert:
    - the thread keys are `['L1','L2']`, and L1's body ends with `**The fixer asks:** why?`;
    - the reply keys are `['PRRT_a']`, and its body starts with the AI-generated mark;
    - `summary` has one entry containing `> @ext: ` and IC_d's reply.
  - `loop: a fromLiran reply goes out unmarked`. `restPlan` gives `PRRT_a` with `fromLiran: true` an unmarked body.
  - `loop: moved puts line items on their file`. With `moved: true`, the thread is `{path:'a.go', subjectType:'FILE', body: '(line 3) x'}` (marked).
  - `loop: takeBack restores the plugin's items, leaves Liran's, and drops what he deleted`. `written` maps L1→`g1` (comment), L2→`g2` (comment) and `PRRT_a`→`g3` (reply, fromLiran, body `'thanks'`). The tagged draft has `g1` agent, `g3` liran-added with body `'thanks'`, `g4` agent (written without a fixer), and `g5` liran-added (his own); `g2` is gone. Assert:
    - `deletes` sorts to `['g1','g3','g4']`;
    - the local ids are `['L1','L5']` given `next: 5`;
    - `replies.PRRT_a.body` is `'thanks'`;
    - `written` is `{}` and `active` is true.
  - `loop: takeBack keeps a fromLiran reply Liran edited`. `g3`'s body is `'thanks!'`: it is not in `deletes`, and `replies.PRRT_a` is absent.
- [ ] **Step 2: Run** `node pr-review/plugin/check.mjs`. Expected: fails, because `loop.mjs` doesn't exist.
- [ ] **Step 3: Implement `loop.mjs`** with the signatures above. It imports `withMark` from `logic.mjs`, and every function returns new objects without mutating its input.
- [ ] **Step 4: Run** `node pr-review/plugin/check.mjs`. Expected: exit 0.
- [ ] **Step 5: Commit** `loop.mjs`, `check.mjs` and `install.sh`. Subject: `pr-review: the fix loop's local draft, as pure functions`.

### Task 2: External comments, read and judged

**Files:**
- Modify: `pr-review/plugin/io.mjs` (`discussion`, new `externalComments`)
- Modify: `pr-review/plugin/logic.mjs` (`validateDesired`, `shapeErrors`)
- Test: `pr-review/plugin/check.mjs`

**Interfaces:**
- Produces:
  - `L.externalOf({ issueComments, reviews, threads }, { me, ignoreAuthors }): External[]` (pure). Each entry is `{ id, kind: 'thread'|'issue'|'review', author, path?, line?, quote, at }`.
    - A thread qualifies when any of its comments' authors isn't `me`, a bot or an ignored author. Its `id` is the thread id, `author` is the first such author, `quote` is the thread's comments as `**<login>**: <body>` lines, and `at` is the newest comment's time.
    - Issue comments and submitted reviews with a body use `node_id` as `id`.
  - `io.externalComments(repo, number, opts): Promise<External[]>` fetches the same three sources as `discussion` and returns `L.externalOf(...)`.
  - `io.discussion` adds `(id <node_id>)` to each issue comment's and review's heading.
  - `validateDesired(..., { ..., loop: { externalIds: Set<string>, externalThreads: Set<string> } | null })`:
    - With `loop` set, `desired.external` is required: an array of `{id, take, note}`, each id in `externalIds` and listed once, `take` one of `change`/`no-change`, and `note` non-empty.
    - A `replyTo` in `externalThreads` is refused with: `` replyTo <id> is an external reviewer's thread: in loop mode, put your take in "external" ``.
    - Without `loop`, a present `external` is refused with: `` "external" is only for loop mode ``.
    - `plan.external` carries the entries.
  - `validateDesired` accepts `line`, `side`, `start_line` and `start_side` on an `{id}` entry whose comment is local (its id starts with `L`), checked like a new thread's anchor. They land in `plan.edits` as `{id, body, line, side, startLine, startSide}`. On a GitHub comment they are refused: `` comment <id>: only the loop's own comments can move lines ``.

- [ ] **Step 1: Write the failing tests:**
  - `externalOf: others' threads, issue comments and reviews; never Liran's, bots' or ignored`. Fixtures: a thread by `ext`, a thread only by `me`, a thread `me` started where `ext` replied, an issue comment by `dependabot[bot]`, an issue comment by `ext`, and a COMMENTED review by `ext` with an empty body. Assert:
    - the ids equal `['t-ext', 't-mixed', 'IC_1']`;
    - `t-mixed`'s author is `ext`, and its quote holds both comments.
  - `validateDesired: loop mode needs "external", with known ids and a take`. Cases and expected errors:
    - missing → an error matching `/"external"/`;
    - an unknown id → `/not an external comment/`;
    - `take: 'maybe'` → `/take/`;
    - a valid `[{id:'t-ext', take:'no-change', note:'already handled'}]` → ok, with `plan.external` equal to it.
  - `validateDesired: a reply on an external thread is refused in loop mode`. A `replyTo: 't-ext'` gives `/external reviewer's thread/`.
  - `validateDesired: "external" outside loop mode is refused`.
  - `validateDesired: a local comment's line may move; a GitHub comment's may not`.
- [ ] **Step 2: Run** `node pr-review/plugin/check.mjs`. Expected: these fail.
- [ ] **Step 3: Implement** the functions, with the exact error texts above.
- [ ] **Step 4: Run** the check. Expected: exit 0.
- [ ] **Step 5: Commit.** Subject: `pr-review: the reviewer judges external comments in loop mode`.

### Task 3: The fixer gets external comments and replies to them

**Files:**
- Modify: `pr-review/plugin/fix.mjs`, `pr-review/plugin/handoff.mjs` (no change in logic beyond the shared validation)
- Test: `pr-review/plugin/check.mjs` (`fix:` unit tests, `handoff:` CLI test)

**Interfaces:**
- Consumes: `External` (Task 2), `loop.external` entries (Task 1).
- Produces:
  - Request shape: `{ key, round, head, comments: [...], external: [{ id, kind, author, path, line, quote, take, note, waiting }] }`.
  - `validateHandoff(h, request)` knows ids from both lists.
    - A `fixed` or `disputed` external id needs a string `reply`, else: `` <id> is an external comment: give its "reply" ``.
    - `fromLiran`, when present, must be boolean.
    - A `reply` on a non-external id is refused: `` <id> is not an external comment: "reply" is only for those ``.
  - `requestMessage({ key, branch, head, comments, external, command })` adds an `External reviewers' comments` section when `external` is non-empty. Each entry shows its id, author, and `path:line` when it has one, then the exact quote as a blockquote, then `The reviewer's take: <change|no change needed> — <note>`. The instructions say:
    - each external comment you fix or answer without a change needs `reply`, the text for its reviewer, written as Liran's account would;
    - set `fromLiran: true` only when Liran gave you its words;
    - nothing is posted until Liran publishes.
  - `handoffMd` prints `  Reply: <reply>` (with ` (Liran's words)` when `fromLiran`) under each fixed or disputed item that has a reply.
  - `afterReview(e, ids)` is unchanged in signature: the caller passes local ids, Liran's comment ids and the external ids still in `loop.external`.

- [ ] **Step 1: Write the failing tests:**
  - `fix: an external id fixed or disputed needs a reply`. A request with `external: [{id:'PRRT_e'}]`, and `{fixed:[{id:'PRRT_e'}]}`, gives errors matching `/give its "reply"/`.
  - `fix: a reply on a review comment is refused`. `{fixed:[{id:'L1', reply:'x'}]}` gives `/only for those/`.
  - `fix: fromLiran must be boolean`.
  - `fix: the request quotes the external reviewer exactly, with the reviewer's take`. `requestMessage` contains `> please rename` and `The reviewer's take: no change needed — already handled`.
  - `fix: handoffMd shows the reply`.
  - `handoff:` CLI: an external fixed id without a reply exits 1 and writes nothing to the inbox.
- [ ] **Step 2: Run** the check. Expected: these fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the check. Expected: exit 0.
- [ ] **Step 5: Commit.** Subject: `pr-review: the fixer answers external comments with a reply`.

### Task 4: Loop-mode runs, rounds and hand-offs

**Files:**
- Modify: `pr-review/plugin/server.mjs` (`pollOnce`, `prepare`, `check`, `write`, `review`, `nextRound`, `sweepInbox`, `assignFixer`)
- Modify: `pr-review/plugin/review-prompt.md` (a `## Loop mode` section, and `external` in the block format)
- Test: `pr-review/plugin/check.mjs` (the fix-loop IIFE: `mkFix` gains `w.external` (an `External[]` that `io.externalComments` returns) and `w.loop()`, which reads `loop-draft.json`)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `loop-draft.json` in the record dir, read with `emptyLoop()` as its fallback.
  - `prepare` in loop mode:
    - When `!loop.active`, it runs `takeBack` and deletes its `deletes` from GitHub through `applyPlan` (deletes only), re-reads the draft, then saves the loop.
    - `pending-review.json` holds his comments plus `loopComments(loop)`. Liran's pending replies on external threads are left out of `externalIds` (they are his answer) and out of the fixer's `comments`.
    - It writes `context/loop.md`: the current `loop.external` and the stored replies, each with its id.
    - pr.md gains the loop-mode note: the reviewer is in loop mode, its comments go to the fixer and not to GitHub, `external` is required, and see `loop.md`.
    - It returns `c.loop` and `c.external`.
  - `check(...)` passes `loop: { externalIds, externalThreads }` in loop mode.
  - `write` in loop mode: it runs `splitPlan`, writes only `github` through `applyPlan`, saves the loop with `head: c.head`, and keeps `posted.json` and the log as today for his comments.
  - `nextRound` in loop mode takes its ids from the loop, his comments and `loop.external`, not from `io.pendingReview`. Its request carries `external`, built from `c.external` and `loop.external`, and passes `waiting` from `fixWaiting`.
  - `sweepInbox` stores each `reply` of a fixed or disputed external id in `loop.replies` (with its `kind`, `author` and `quote` from the request).
  - `pollOnce`: in loop mode, a `discussion` reason when an external comment is newer than `lastEventAt` makes the run `manual: true`. It still waits while `fixOpen`, as today.

- [ ] **Step 1: Write the failing tests** in the fix-loop IIFE:
  - `loop mode: a review's findings stay off GitHub and go to the fixer`. The reviewer's reply adds a thread on `a.go:3`. Assert:
    - `applyPlan` was called with no threads;
    - `w.loop().comments` has `L1`;
    - the fixer's request lists `L1` with the thread's body.
  - `loop mode: assigning a fixer moves the agent's draft comments into the loop`. The draft holds `c1`, recorded in `posted.json` as the agent's (`liran: false`). After assign and runOne:
    - one `applyPlan` deletes `['c1']`;
    - the loop has an item with c1's body.
  - `loop mode: an external comment starts a manual run and reaches the fixer verbatim`. `w.external` is `[{id:'PRRT_e', kind:'thread', author:'ext', path:'a.go', line:5, quote:'**ext**: please rename', at: T}]`, the events hold an `ext` review comment after `lastEventAt`, and the reviewer answers `external: [{id:'PRRT_e', take:'change', note:'rename it'}]`. Assert:
    - after `pollOnce`, the entry has `manual: true`;
    - after the run, the request's `external[0]` quote is `**ext**: please rename` and its take is `change`.
  - `loop mode: the fixer's reply is stored, not posted`. A hand-off `{fixed:[{id:'PRRT_e', note:'renamed', reply:'Renamed, thanks'}]}`, swept, gives `w.loop().replies.PRRT_e.body === 'Renamed, thanks'`, and no `applyPlan` carries a reply.
  - `loop mode: Liran's own pending reply on an external thread is his answer`. The draft holds his comment whose `threadId` is `PRRT_e`. Assert:
    - `pending-review.json` has it;
    - the reviewer's `external` naming `PRRT_e` is refused (an unknown id);
    - the request's `comments` leave it out.
  - `loop mode: an external comment on a paused loop leaves it paused`: entry `fixState: 'paused', fixRound: 5`; after the external comment's run, `fixState` is still `paused`, `fixRound` 5, and no fixer request is sent.
  - (Review Focus 2) `loop mode: an item Liran edited at a rest stays his`. The draft holds `g1`, written by the plugin for L1 (in `written`) and edited by him: tagged `liran-edited`. After the next loop-mode run's take-back, `g1` is not deleted and the loop has no L1.
  - (Review Focus 4) `loop mode: replies he already published are not written again`. `written` has `PRRT_a`→`g3`, and the draft no longer holds `g3`. After take-back, `replies.PRRT_a` and `written.PRRT_a` are both absent.
- [ ] **Step 2: Run** the check. Expected: these fail; the earlier fix-loop tests still pass.
- [ ] **Step 3: Implement** the server changes and the prompt section.
  - The prompt says:
    - in loop mode your comments go to the fixer, not to GitHub;
    - `external` has one entry for each external comment that still needs a response (`[]` when none), and one you leave out is resolved;
    - argue `no-change` when you judge no change is needed;
    - never `replyTo` an external thread;
    - a local comment (`L…`) may move with `line` on its entry;
    - read `loop.md` and `handoff.md`.
  - The prompt hash changes, so sessions are briefed again.
  - Update existing fix-loop tests only where loop mode changes what they assert (their draft comment `c1` now moves into the loop). Ledger each such change as a Ruling.
- [ ] **Step 4: Run** both checks. Expected: exit 0.
- [ ] **Step 5: Commit.** Subject: `pr-review: the fix loop runs off GitHub, external comments included`.

### Task 5: The rest writes the draft

**Files:**
- Modify: `pr-review/plugin/server.mjs` (new `restLoop(e, deps, { c })`; callers in `nextRound`, the fixer callback, `assignFixer` unassign, `startNext`'s finally, `pollOnce`)
- Modify: `pr-review/plugin/io.mjs` (`applyPlan` records ids)
- Test: `pr-review/plugin/check.mjs`

**Interfaces:**
- Consumes: `restPlan`, `afterRest` (Task 1).
- Produces:
  - `io.applyPlan` asks each `addPullRequestReviewThread` for `thread{comments(first:1){nodes{id}}}` and each `addPullRequestReviewThreadReply` for `comment{id}`. It sets `createdId` on the plan entry it wrote. Existing callers are unaffected.
  - `restLoop(e, deps, { c })`:
    - It builds `restPlan(loop, { fixWaiting: e.fixWaiting, questions, moved })`. `questions` comes from the latest hand-offs' `waiting`. `moved` is `head !== loop.head`, where `head` is `c?.head`, or else the PR's head from `io.prHead`.
    - It scans every body with `L.findSecrets`, and on a hit writes nothing and sets `fixState: 'error'`, `fixError: 'secret in the loop's draft (value of <name>)'`.
    - Otherwise it writes the plan through `applyPlan` and appends `summary` to `summary.md`.
    - It updates `posted.json` from a re-read: new comments are the agent's, and the `fromLiran` replies are `liran: true`.
    - It saves `afterRest(loop, created)` and clears `e.fixRestDue`.
  - Callers:
    - `nextRound`, when `afterReview` gives a rest state, calls `restLoop` in the run (`c` passed).
    - The fixer callback (error) and unassign set `e.fixRestDue = true`. `startNext`'s finally and the end of `pollOnce` call `restLoop` for each `fixRestDue` entry that isn't running.
    - Unassign clears the fix fields only after its rest is written.
  - The row's `statusDetail` at a rest gains `; N replies in your draft` when N > 0.

- [ ] **Step 1: Write the failing tests:**
  - `rest: done writes the loop's items and resolved replies to the draft once`. The loop has L1 kept (not waiting) and a reply for `PRRT_e` (resolved). The reviewer's answer leaves nothing actionable, so the state is `waiting-for-you` or `done`. Assert:
    - one `applyPlan` has a thread with L1's body, marked, and a reply on `PRRT_e`, marked;
    - `w.loop().written` has `L1` and `PRRT_e`, and `active` is false;
    - `posted.json` marks both `liran: false`.
  - `rest: a waiting external comment gets no reply`.
  - `rest: a fromLiran reply is written unmarked and recorded as his`.
  - `rest: an issue comment's reply goes to the summary`.
  - (Review Focus 1) `rest: a fixer error after the head moved writes line items on their file`. The loop's head is `h1` and `prHead` gives `h2`. After the callback's error and a poll, the thread is `subjectType: 'FILE'` with a body starting `(line 3)`.
  - (Review Focus 3) `rest: a secret in a reply writes nothing`. The reply holds a configured secret's value, so `applyPlan` has no reply and the `fixError` names the secret.
  - `rest: unassign writes the draft before it clears the loop`.
  - `rest: not-pushed writes nothing`.
- [ ] **Step 2: Run** the check. Expected: these fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both checks. Expected: exit 0.
- [ ] **Step 5: Commit.** Subject: `pr-review: a resting fix loop writes Liran's draft once`.

### Task 6: Publish replies, the tab, and the docs

**Files:**
- Modify: `pr-review/plugin/server.mjs` (`POST /publish-replies` in the takeLock list, `publishReplies(deps, key)`, and `/status` carrying `fixReplies`); `publish()` drops issue and review replies from the loop once the summary has gone out.
- Modify: `pr-review/plugin/index.js` (a `Publish replies` button on a resting own-PR row with `fixReplies > 0`)
- Modify: `README.md`, `docs/superpowers/specs/2026-12-23-pr-review-fix-loop-design.md` (a pointer to the new design at its top), and the plugin spec's state fields and routes.
- Test: `pr-review/plugin/check.mjs` (server and DOM)

**Interfaces:**
- Consumes: `takeBack`, `restPlan`, `afterRest`, `restLoop`, `toPublish`, `publish`.
- Produces:
  - `publishReplies(deps, key)` uses the same guards as `publishNow`. It:
    1. runs `takeBack` on the plugin's waiting items only (`written` entries of kind `comment`) and deletes them, saving the loop at once;
    2. runs `toPublish` and `publish`, then drops the published replies from `written` and the issue/review ones from `replies`;
    3. runs `restLoop`. On a failure after step 1, it sets `e.fixRestDue = true` and returns the error.
  - `/status`'s row carries `fixReplies`: the number of `written` replies plus the summary replies.
  - The tab shows `Publish replies (N)` with aria-label `Publish replies to external reviewers`, which POSTs `{key}` to `/publish-replies`.

- [ ] **Step 1: Write the failing tests:**
  - `publish replies: the waiting items step aside, the replies go out, the items come back`. The draft holds `g1` (written for L1, waiting), `g3` (written reply) and `g5` (his own). Assert, in order:
    - the delete `applyPlan` has `['g1']`;
    - `publishReview` is called;
    - a thread write carries L1's body.
    - Afterwards, `written.L1.githubId` is the new id and `written.PRRT_e` is gone.
  - (Review Focus 5) `publish replies: a failed write-back is retried on the next poll`. The third `applyPlan` throws. Assert:
    - the route returns an error and `fixRestDue` is true;
    - after `pollOnce`, the thread is written and `fixRestDue` is cleared.
  - DOM: fixture row `#53`, an own PR resting with `fixReplies: 2`, shows a button whose aria-label is `Publish replies to external reviewers`; #50–#52 show none.
- [ ] **Step 2: Run** both checks. Expected: these fail.
- [ ] **Step 3: Implement**, and update the README section "The fix loop on your own PRs":
  - loop mode keeps the draft off GitHub;
  - external comments join the loop;
  - what a rest writes;
  - Publish replies.
- [ ] **Step 4: Run** both checks. Expected: exit 0. Then run `./install.sh --no-slack`. Expected: `installed …/plugins/pr-review`.
- [ ] **Step 5: Commit.** Subject: `pr-review: Publish replies sends the fixer's answers without the waiting items`.
