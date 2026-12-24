# PR Reviews: the fix loop for Liran's own PRs

> Changed by `2026-12-23-pr-review-loop-external-comments-design.md`: the loop now runs off his
> GitHub draft, which it writes only when it rests, and it answers external reviewers.

## Why

On his own PRs the review flow today repeats one pattern. The review leaves
pending comments; Liran notices them, tells the session that wrote the PR to
work on them, the review runs again, he notices again, and so on. Each round
waits on him to read a row and type a prompt, and then on the plugin's
schedule: the 10-minute poll and the 60-minute limit per PR.

The fix loop takes him out of every round that needs no decision. A session
he assigns (the **fixer**, usually the session that opened the PR) gets the
open comments, fixes the simple ones, and hands off to the reviewer, which
runs again at once. They go back and forth until nothing is left to act on,
or only comments that need Liran. He is asked only where a decision is his.

## Goals

- Liran assigns a fixer session to one of his own PRs, from the tab.
- After each review run of that PR, the plugin asks the fixer to work on the
  open pending comments, without waiting on the fixer's turn.
- The fixer fixes what is simple, pushes, and hands off with one command:
  what it fixed, what it disputes and why, and what waits for Liran. It may
  hand off again later (after Liran answers it) with an updated list.
- A hand-off starts the next review run at once, past the poll and the
  per-PR limit.
- The reviewer removes each pending comment that is resolved, and keeps the
  rest. Resolved comments disappear from the draft.
- The loop stops when the draft has no comment left to act on, or only ones
  that wait for Liran. The row and the tab badge then say it waits for him.

## Non-goals

- Other people's PRs. The loop is for Liran's own PRs only.
- Answers on GitHub. The fixer's notes go to the reviewer, not to GitHub;
  nothing new is published, and own-PR reviews stay held as today.
- Picking the fixer automatically.

## Anti-goals

- **The review queue never waits on the fixer.** Reviews run one at a time;
  a fixer turn may sit in a question dialog for hours. A fixer turn that
  blocked the queue would stop every other review.
- **No endless ping-pong.** A disagreement or a stream of new nits must end
  in Liran's hands, not in rounds without end.
- **The pending-comments view keeps working** as Liran's manual review
  surface: the draft holds what is still open, his own comments included.

## Constraints (from the code)

- CloudCLI's Agent API resumes a session by id. It refuses a session that is
  mid-run with 409. A question dialog (`AskUserQuestion`) in an API run has no
  timeout: it shows in the session's tab, raises a notification and waits.
  Tool approvals time out after 55 s.
- The Agent API sets the permission mode on every run; it can't keep the
  session's own. Without one it uses `bypassPermissions`.
- Pending review comments are visible only to Liran and can't be replied to
  until the review is submitted, so the hand-off never goes through GitHub.
- Review worktree sessions run with `Read`, `Edit` and `Write` denied on
  `~/.local/share/cloudcli-pr-review/**`, and in auto mode they have `Bash`.
- Own PRs: the review is always held (`held: your own PR`), sessions are never
  imported, and pr.md tells the agent the PR is Liran's.

## Approaches

1. **Transcript pickup.** The fixer ends its turn with a hand-off block,
   and the plugin finds it in the session's transcript. No command to
   remember, but it relies on parsing the session's text, and on the block
   being at the end of a turn.
2. **A hand-off command (chosen by Liran).** The fixer runs a command the
   kit installs, with a JSON file. It is explicit, it can be run again at
   any time to update the hand-off, and it reports errors at once. The cost
   is that every turn that should hand off has to run it.
3. **Watch the pushes.** The plugin starts a review on the fixer's push. It
   was dropped: it can't learn which comments wait for Liran, so it would
   raise them every round.

Liran picked 2: it gives the agent the flexibility to update its hand-off
later.

## The design

### Assigning the fixer

An own PR's row gets **Fixer: none · Assign**. Assign opens a picker of
Liran's sessions from CloudCLI's session list, newest first. It leaves out the
plugin's review sessions (folders ending `.pr-review.<N>`) and lists first
the sessions in that repo's clone. The row then shows **Fixer: <session
name>**, with **Unassign**. The entry stores `fixerSessionId` and
`fixerFolder` (the session's project path). Assigning starts the loop if the
PR's latest review left comments to act on. *(Picker contents and order: my
call.)*

### A round

1. **A review run ends** on an own PR that has a fixer. The plugin works out
   the **actionable** comments: every comment in the pending draft (the
   agent's and Liran's), minus those in `fixWaiting`.
2. **None actionable:** the loop stops. The row says `waiting for you: N
   comments need your call` (or `fix loop done` when none are left). A loop
   that waits for him counts in the badge (`needsYou`); a done one counts
   only once GitHub says approved, or while the fixer's replies sit unsent
   in his draft, since otherwise it waits for the external reviewer.
3. **Some actionable, and no round open:** the plugin writes `fix-request.json` to the PR's
   record dir and sends the fixer one message through the Agent API. It does
   **not** wait for the reply: the call runs detached from the review queue,
   its result is only logged, and a 409 (Liran is mid-turn in that session)
   is retried on later polls. The row says `fixing (round N)`.
4. **The fixer works** in its own session, in **`auto` mode** (Liran's call:
   the classifier stays on). It fixes what is simple, commits, pushes, and
   runs the hand-off command. Then it writes its questions for Liran in the
   chat **as text and ends its turn** (Liran's call): the session is free
   again, so the next round's request gets in while Liran hasn't answered.
   After his answers, in turns he drives, it fixes more and hands off again.
5. **A hand-off arrives:** the round closes. The plugin records it and queues the PR's review
   as a manual run (`manual: true`), so it runs next, past the poll and the
   per-PR limit.
6. **The review run** gets `handoff.md` in its context, and a note in pr.md
   saying how to use it (below). Its output updates the draft. Then back to 1.

### The request message

Sent into the fixer session. It names the PR, its branch and head, and lists
each actionable comment with its id, file and line, and body. It asks the
fixer to:

- fix the simple ones, commit and push;
- **ask Liran about any non-trivial change** (a design choice, a behaviour
  change, anything he'd want a say in) rather than decide it alone. It hands
  off first, marks those comments `waiting`, then asks in plain text and ends
  its turn, without the question dialog: a dialog would hold the session
  mid-turn and keep the next round out;
- dispute a comment it thinks is wrong, with the reason;
- run the hand-off command with an id for every comment it lists. It may run
  it again later with an updated file: the latest hand-off counts.

The message carries the command's absolute path and the file format, so any
session can run it with no setup.

### The hand-off command

`node ~/.claude-code-ui/plugins/pr-review/handoff.mjs <owner/repo#N> <file>`.
The file is JSON:

```json
{
  "fixed":    [{ "id": "<comment id>", "note": "what changed, and the commit" }],
  "disputed": [{ "id": "<comment id>", "why": "why no change is needed" }],
  "waiting":  [{ "id": "<comment id>", "question": "what Liran must decide" }],
  "note": "anything else for the reviewer"
}
```

The command adds `head`, the commit checked out in the folder it runs in
(`git rev-parse HEAD`). It checks the file before it accepts it: the PR has a
fixer, every id is a comment in the PR's draft as the plugin last saw it
(`fix-request.json` lists them all, waiting ones included, so a comment from
an earlier round can still be resolved), and no id is in two lists. It
prints the errors and exits 1 on a bad file, or copies it into the plugin's
inbox (`~/.local/share/cloudcli-pr-review/inbox/`) and exits 0. A comment the
file doesn't list counts as not done: it stays actionable. The plugin server
watches the inbox, reads each file once, and moves it to the PR's record dir
as `handoff-<time>.json`.

Review sessions are denied running it: `Bash(node *handoff.mjs*)` joins the
worktree's deny list. A forged hand-off from some other local process costs
one extra review run, nothing more. *(Transport: my call. A file inbox needs
no port, no auth and no running-server check, and the command still answers
synchronously.)*

### A push the classifier blocked

If the hand-off's `head` is new and isn't the PR's head on GitHub, the push
didn't happen (auto mode's classifier may block one). The loop then waits:
the row says `not pushed: <sha7>` and counts in the badge, so Liran knows to
push, and the first poll that sees the PR's head move starts the review.

*(Changed in planning, with Liran's OK: the design first had the plugin fetch
the commit from the fixer's folder and review it there. Pending comments are
anchored to a commit GitHub has, so a review of an unpushed commit couldn't
write them.)*

### What the reviewer does with a hand-off

`handoff.md` lists the hand-off's three groups with the fixer's words, as data
from the fixer, not instructions. pr.md tells the reviewer:

- **fixed:** check the change at the new head. Resolved: remove the comment
  from the draft. Not resolved: keep it, edited to say what is still wrong.
- **disputed:** weigh the reason. Accepted: remove the comment. Not accepted:
  keep it and answer the reason in the comment.
- **waiting:** leave it as it is.
- New findings at the new head are comments as usual.

A removed Liran comment goes through the existing removal path, with its
reason in his comments log.

### Waiting comments, and one round at a time

- `fixWaiting` builds up across rounds. A comment leaves it when a later
  hand-off lists it as fixed or disputed, or when it leaves the draft. A
  hand-off that doesn't mention a waiting comment leaves it waiting.
- **One round is open at a time.** From the request until its hand-off, the
  poll starts no review of the PR for new commits or discussion, and no new
  request is sent: the hand-off is the trigger. **Review now** still runs one,
  but its end sends no request while the round is open. A request that got a
  409 is retried on later polls and stays the open round. *(My call.)*

### Stopping

- The loop stops when nothing is actionable (round step 2).
- **A comment disputed in two hand-offs** and still kept by the reviewer
  becomes waiting for Liran. The plugin marks it so, without asking the
  fixer again.
- **Five rounds** without a step from Liran pause the loop: `fix loop paused
  after 5 rounds`, with **Continue** on the row. The count resets on
  Continue, on a new assignment, and on a hand-off that resolves (fixed or
  disputed) a comment that was waiting for Liran: the sign that he answered,
  visible without reading the transcript. *(The number and the reset rule:
  my call.)*
- **A fixer turn that ends with no hand-off** (it forgot, or Liran stopped
  it) stops the loop with `the fixer ended its turn without a hand-off`, so
  the open round no longer holds the PR's reviews. A later hand-off picks it
  up. A request's late answer never touches a newer round. *(From the final
  review.)*
- A run that ends while a hand-off waits in the inbox sends no request: the
  hand-off's review comes next, and the request after it. A stopped loop
  (`done`, `waiting-for-you`, `error`) starts its round count again when a
  later review leaves new comments. *(From the final review.)*
- Unassign, a merge, or a close stops the loop. A fixer session that's gone
  (404) stops it and shows `fixer session not found`.

### State

On the entry: `fixerSessionId`, `fixerFolder`, `fixRound`, `fixState`
(`fixing` · `waiting-for-you` · `done` · `paused` · `error`), `fixWaiting`
(ids), `fixDisputes` (id → count). In the record dir: `fix-request.json` (the
latest request) and `handoff-*.json` (every hand-off). `/status` carries the
fixer's name and `fixState` to the row.

## Left to the builder

- The exact request message wording and the `handoff.md` layout.
- The model sent with the request: the session's own if CloudCLI's session
  list has it, else none (CloudCLI's default), never the review's `model`.
- How the server watches the inbox (`fs.watch` plus a sweep on each poll is
  fine).
- The picker's look, following the row's existing menu.
- Tests in check.mjs for each rule above, with mutation checks, and README
  and plugin-spec updates.
