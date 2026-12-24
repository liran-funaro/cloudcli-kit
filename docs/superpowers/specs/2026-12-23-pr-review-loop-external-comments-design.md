# PR Reviews: the fix loop runs off GitHub, and answers external reviewers

This changes the fix loop of `2026-12-23-pr-review-fix-loop-design.md`. What
that design says still holds unless this one says otherwise: the fixer, the
hand-off command, the inbox, rounds, stopping, the five-round pause.

## Why

Two things, both from Liran.

**External reviewers are left out of the loop.** On his own PRs, other
people comment too. Today such a comment starts a review (`new discussion`),
but the fixer is sent only what is in his pending draft, so it never sees
what the external reviewer asked. He relays it by hand, which is the
pattern the fix loop exists to remove.

**The loop talks through his pending draft.** Each round writes the
reviewer's comments to his GitHub draft, and the fixer is sent that draft.
GitHub allows one pending draft per person per PR and can't post a single
reply while that draft is open, so the draft can't also carry replies to
external reviewers without publishing everything in it. Liran: "No need to
abuse the pending comments mechanism. For an internal loop, the agents can
communicate directly. Pending comments only used when the process ends so I
can review them."

## Goals

- While a fixer is assigned to one of Liran's own PRs, the reviewer and the
  fixer talk through the plugin only. Nothing is written to his GitHub
  draft during the loop.
- A new comment from an external reviewer starts a review at once (past
  the per-PR limit), and the loop runs on it.
- The reviewer judges each external comment that needs a response. It has
  the agency to decide a change isn't needed, and argues its case to the
  fixer.
- The fixer gets the external reviewer's exact words, with the reviewer's
  take beside them, and decides: fix it, answer it without a change, or ask
  Liran. Fixed or answered, it writes the reply to the external reviewer.
- The reviewer checks each fix and may raise more items; the loop goes on
  as today until nothing is left to act on but what waits for Liran.
- When the loop rests, the plugin writes his draft once: the items that
  wait for him, and the fixer's replies, as pending replies on the external
  threads. He reviews and publishes it himself.
- A reply the fixer wrote on its own carries the 🤖 AI-generated mark. A
  reply whose words Liran gave the fixer goes out as his, unmarked.

## Non-goals

- Publishing anything on its own. Nothing reaches an external reviewer
  until Liran publishes his draft (he confirmed this replaces his earlier
  "it can publish the responses").
- Resolving GitHub threads.
- Other people's PRs, and own PRs without a fixer: both work as today.
- Showing the loop's back-and-forth in the tab. The row shows the loop's
  state and counts; the record dir has the rest.

## Anti-goals

- **Nothing meant for the fixer goes on an external reviewer's thread.**
  The loop's items are review comments written for Liran, as today's are, so
  they can sit in his draft at a rest. *(My call, from the builder check: the
  reviewer answers a dispute inside its comment, and that comment is for him
  to read.)*
- **No reply to an external comment that waits for Liran.** An external
  comment with any item waiting for him gets no reply until he has decided.
- **His own comments are never moved or re-created.** Only items the
  plugin wrote are taken out of his draft.

## Constraints (from the code and GitHub)

- One pending review per person per PR. With one open, REST replies fail
  with 422, and a GraphQL reply joins the pending review. A pending review
  can only be submitted whole.
- The plugin never writes a pending review's body (GitHub refuses one on a
  review that has none and drops an API-set body on submit); the summary is
  kept for Liran to paste.
- `discussion.md` already lists issue comments, submitted reviews and
  review threads, each thread with its id, items new since the last review
  marked **new**.
- The reviewer's answer (`validateDesired`) has `comments` (new threads,
  `replyTo` replies, edits), `removed`, `audit`. Marks are added at write
  time by origin (`markAgentText`); `posted.json` records which comments the
  plugin wrote, and a comment marked `liran` there is tagged `liran-added`.
- `needsRun` raises `discussion` for any event after `lastEventAt` that is
  not Liran's, a bot's, or an ignored author's.

## Approaches

1. **A draft the plugin keeps itself (chosen by Liran).** During the loop
   the plugin keeps a local file in the shape of `pending-review.json`, with
   ids it assigns. The reviewer reads it as its draft, and the plugin applies
   the reviewer's answer to it instead of to GitHub. The reviewer's format,
   checks and carry-forward rules, and the fix-loop rules, are all reused.
   Its costs: the reviewer's view joins two sources, and an item's id
   changes when it is written to GitHub.
2. **A separate "for the fixer" list in the reviewer's answer.** Keeps the
   loop's items visibly apart, but teaches the prompt a second format for
   the same findings, with its own carry-forward rules and checks.
3. **Plain text to the fixer.** Dropped: with no ids, nothing could track
   what waits for Liran, what is disputed or resolved, or what to write at
   the end.

For external comments, Liran picked a **separate `external` list in the
reviewer's answer** over turning them into draft items: the fixer sees the
external reviewer's own words, and the reviewer's note never sits on their
thread.

## The design

### Loop mode

A run is in **loop mode** when the PR is Liran's and has a fixer assigned.
Every run in loop mode, the first after a rest included, works as below.
Without a fixer, his own PRs work exactly as today.

### The local draft

`loop-draft.json` in the PR's record dir holds the loop's items: the
reviewer's comments, each with a local id (`L1`, `L2`, … never reused), and
the fields `pending-review.json` gives a comment (`path`, `line`, `side`,
`startLine`, `startSide`, `subjectType`, `body`; `threadId` is null). It
also holds the external list and the fixer's replies (below).

In loop mode, `pending-review.json` is the union of:

- Liran's comments from his GitHub draft, tagged as today (`liran-added`,
  `liran-edited`); and
- the local items, tagged `agent`.

The reviewer's answer is checked against that union as today. Then:

- new threads, and edits and removals of local items, go to
  `loop-draft.json`;
- edits and removals of Liran's comments, and the audit, go to GitHub as
  today, through the existing removal path and comments log;
- a `replyTo` on an external thread is refused in loop mode, pointing to
  `external` (below). A `replyTo` on one of Liran's own threads is a local
  item.

Line numbers in local items are at the head they were written for; GitHub
doesn't carry them across commits. The reviewer keeps them current when it
carries an item forward. *(How the reviewer moves an item's line, by an
edit that may change `line`, or remove and re-add: the builder's call.)*

### External comments

An **external comment** is a review thread, issue comment or submitted
review by someone who is not Liran, not a bot and not an ignored author.

- **The trigger.** In loop mode, a `discussion` change from an external
  comment queues the run as manual (`manual: true`), past the per-PR limit.
  During an open round it waits for the hand-off as today; the hand-off's
  review sees it as new discussion.
- **The reviewer's answer** gains `external`: one entry for each external
  comment that still needs a response, `{ "id": "<thread id, or the
  comment's id for an issue comment or review>", "take": "change" |
  "no-change", "note": "..." }`. `change` says what should change; `no-change`
  argues why not. An external comment the reviewer leaves out needs nothing
  more: one it judged earlier and now leaves out is resolved. Ids must come
  from `discussion.md`, which gains the node id of each issue comment and
  review for this. `external` is required in loop mode (`[]` when none) and
  refused outside it.
- **The fix request** gets a section for external comments: each with its
  id, author, file and line if it has them, the external reviewer's words
  quoted exactly (the thread's comments, or the issue comment), and the
  reviewer's take and note.
- **The hand-off** answers an external id like any other id:
  - `fixed` or `disputed` (answered without a change) needs `reply`: the
    text for the external reviewer. `fromLiran: true` says Liran gave its
    words.
  - `waiting` takes a `question`, and no reply.

  `validateHandoff` refuses a `fixed` or `disputed` external id with no
  `reply`.
- **The reviewer's next run** sees the hand-off in `handoff.md`, replies
  included, and judges again. It may keep an external comment in `external`
  (the fix is incomplete, or the reply misses the point): it goes to the
  fixer again. Left out, it is resolved, and its latest reply stands.
- **Disputes and waiting** follow the existing rules: the reviewer keeping
  `change` against two `disputed` hand-offs makes it wait for Liran.

The fixer's replies live in `loop-draft.json`, by external id, with
`fromLiran`, until the loop rests.

### When the loop rests

The loop **rests** when it stops in `done`, `waiting-for-you`, `paused` or
`error`, and when Liran unassigns the fixer. Not on `not-pushed`, which waits
only for his push. On a rest, the plugin writes his GitHub draft once:

- every local item still in the draft, as a new pending thread (marked
  AI-generated, as the plugin's comments are today). For a waiting item,
  the fixer's question goes under it, marked as the fixer's.
- every resolved external comment's reply, as a pending reply on its
  thread: marked unless `fromLiran`, and recorded in `posted.json` as
  `liran` when it is, so later runs tag it as his. No reply is written for
  an external comment with an item waiting for Liran.
- An external issue comment or review has no thread to reply on. Its reply
  is added to the summary the plugin keeps for him to paste, quoting what it
  answers. *(My call: a pending review can hold only line and file comments,
  and its body can't be set.)*

The plugin keeps a map of local id to GitHub id for what it wrote, so the
loop's state (`fixWaiting`, `fixDisputes`, the latest request) still names
the items, and a fixer that hands off a local id after the rest is
understood.

### When a new loop starts

The first run in loop mode after a rest takes its own items back:

- each comment the plugin wrote at the rest that is still in the draft and
  still `agent` by origin (Liran didn't edit it) is deleted from GitHub and
  goes back into `loop-draft.json` under its local id;
- each reply the plugin wrote, unedited, goes back to the reply store;
- whatever Liran wrote or edited stays in his draft, as his.

Then the run goes on as above. A comment he deleted from the draft is gone
(`liranDeleted`, as today).

The same take-back runs on the **first loop-mode run after a fixer is
assigned**: every comment in his draft tagged `agent` (written by a run
without a fixer) moves into `loop-draft.json`, so nothing in his draft is
written during the loop. Take-back keys off `agent` origin, plus the id map
for the replies. *(My call.)*

### Replies that are Liran's

- A reply the plugin wrote as `fromLiran` is taken back at a new loop like
  the plugin's other replies, by the id map, unless he edited it since.
- A pending reply **Liran wrote himself** on an external thread is his answer
  to it. The reviewer is told so: that comment leaves `external`, and the
  reply is not sent to the fixer as an item to act on. It is audited like
  his other comments. *(My call.)*

### What waits for Liran on an external comment

Only the external id itself waits: the fixer marks it `waiting`, or two
disputes make it so. A point from an external comment goes in `external`,
never as a separate local item, so no link field is needed. "An external
comment with an item waiting for him" means `fixWaiting` holds its id.
*(My call.)*

### Smaller calls

- An external comment on a `paused` loop leaves it paused, and its count
  stands: the pause is Liran's to lift.
- A thread Liran started that an external reviewer replied on counts as
  external.
- After a rest, `handoff.md` is cleared, so the stored replies are shown to
  the reviewer in loop mode (beside `external`).
- An `error` rest comes from the fixer's callback, outside any run: its
  draft write is queued behind the run queue.

### The fixer's request and hand-off

The request lists the actionable local items and Liran's own pending
comments as today, now with the external section. The hand-off command
checks ids against `fix-request.json`, which lists all three kinds.
`handoff.md` shows replies under each fixed or disputed external comment.
The request message tells the fixer:

- to write each reply to the external reviewer as Liran's account would,
  and to set `fromLiran` only when Liran gave the words;
- that nothing is posted until Liran publishes.

### Publishing the replies

At a rest his draft can hold replies and waiting items together, and GitHub
submits a draft only whole. A resting row with replies in the draft gets
**Publish replies** (Liran's pick over keeping waiting items out of GitHub,
or publishing them too). It:

1. takes the plugin's waiting items out of the draft, as a new loop's
   take-back does (only `agent`-origin items the plugin wrote; never his);
2. submits the draft as a `COMMENT` review: the replies, and any comments of
   his own in it, which go out as on any publish;
3. writes the waiting items back as a fresh pending draft, updating the id
   map.

A failure after step 1 leaves the items in `loop-draft.json`, so step 3 is
retried on the next poll and nothing is lost. A waiting item whose line has
left the diff since goes back on its file, starting "(line N)", as the
existing rule for comments off the diff says. Liran can still publish the
whole draft on GitHub himself.

### The row and the badge

As today: the loop's state and counts, and the resting states count in the
badge, except `done`: it counts only when the PR is approved (his to merge)
or the fixer's replies are still in his draft (the external reviewer sees
nothing until he publishes them). At a rest, the row also says how many
replies are in the draft.

### State

On the entry, beside the fix-loop fields: the local-to-GitHub id map, or
kept in `loop-draft.json`. In the record dir: `loop-draft.json`. Unassign
writes the draft out (a rest) before it clears the fix fields.

## Left to the builder

- How the reviewer moves a local item's line.
- The exact request section and `handoff.md` layout for external comments.
- The prompt's wording for `external` and for loop mode, and the prompt
  hash change (sessions are briefed again).
- Where the id map lives (entry or `loop-draft.json`).
- Tests in check.mjs for each rule, with mutation checks, and README and
  plugin-spec updates.
