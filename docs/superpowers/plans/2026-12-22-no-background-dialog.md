# Sending During Background Work Without the Dialog: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The send key never asks before sending during background work. Text goes into the held process, a message with files is queued, and the Queued card offers the send that stops the work.

**Architecture:** A patch 2 bundle item (34) replaces the dialog's `await` in the composer's send handler with a choice made without asking. The kit's Queued-card button (`agents/ide-agents.js`) and its route (`agents/kit-agents.js`) learn an explicit `stop` for a message with files.

**Tech Stack:** Python regex edits in `launcher/cloudcli-start` (patch 2), plain JS in `agents/`, node checks (`node:assert/strict`, jsdom for pill-check).

**Spec:** `docs/superpowers/specs/2026-12-22-no-background-dialog-design.md`

## Global Constraints

- Anchors match exactly once. Minified names are captured with `[\w$]+`, never typed.
- Gated like item (5): only when `steer` (CLOUDCLI_STEER=1), and at runtime on `window.__cloudcliSteer!==!1`.
- The served bundle is `dist/assets/ide-*.js`, named by `dist/index.html`.
- The kit is a public repo: no hostnames, user names or secrets in code or docs.
- Commit with `git commit -s -F`, staging files by name, with no Claude attribution. Push only when asked.
- Never restart the server. Applying is `./install.sh`. The server half lands on the user's restart.

## Review Focus

- A message with files while held must never be sent without the explicit card click (the anti-goal).
- An explicit menu choice (Queue, Side question, Send anyway) still wins over the automatic one.
- `__cloudcliSteer = false` brings the dialog back without a reload.
- A queued message re-sent by the queue itself (`Me` set) with files stays queued rather than looping.
- A card with no "files attached" line keeps today's "Send now" and posts no `stop`.

---

### Task 1: The send handler stops asking (patch 2 item 34)

**Files:**
- Modify: `launcher/cloudcli-start` (patch 2, after item (33))
- Create: `launcher/background-send-check.mjs`

**Interfaces:**
- Produces: in the served bundle, `<choice>=<opts>?.presetBackgroundChoice??(window.__cloudcliSteer!==!1?(/*_kitNoBgAsk*/<uploaded>.length||<files>.length?"queue":"sendAnyway"):await <ask>(<work>))`

- [ ] **Step 1: Write the check.** `launcher/background-send-check.mjs <ide-*.js>` lifts the statement with
  `/([\w$]+)=([\w$]+)\?\.presetBackgroundChoice\?\?\(window\.__cloudcliSteer!==!1\?\(\/\*_kitNoBgAsk\*\/([\w$]+)\.length\|\|([\w$]+)\.length\?"queue":"sendAnyway"\):await ([\w$]+)\(([\w$]+)\)\)/`.
  It wraps the statement in an `async` `new Function` taking those names plus `window`, and asserts:
  - with no files, it resolves to `"sendAnyway"` and the ask stub is never called ("text goes in without asking");
  - with one file in either list, it resolves to `"queue"` and there is still no ask ("files queue, never stop the work silently");
  - with `presetBackgroundChoice: "queue"` and no files, it resolves to `"queue"` ("an explicit menu choice wins");
  - with `window.__cloudcliSteer=false`, it awaits the ask stub and returns its answer ("the escape hatch brings the dialog back").
  The last line is `console.log('background send: all checks passed')`.
- [ ] **Step 2: Run it.** `node launcher/background-send-check.mjs $PKG/dist/assets/<ide>.js`
  Expected: FAIL, because the statement is not found yet.
- [ ] **Step 3: Write item (34)** under `if steer:`. ASK = `(([\w$]+)=([\w$]+)\?\.presetBackgroundChoice\?\?)await ([\w$]+)\(([\w$]+)\);`. UP = `let ([\w$]+)=[\w$]+;if\(\1\.length===0&&([\w$]+)\.length>0\)try\{\1=await`. Both must match once. Take the uploaded and file names from UP, and replace the `await` with the expression above. Also replace `description:"Send now; this stops the background work"` (must match once) with `description:"Send now; files attached stop the background work"`. The report label is `no background ask`. A miss goes to `missing` with its counts.
- [ ] **Step 4: Apply and re-run.** Run `./install.sh`. The report lists `no background ask`, with no new MISSING. Then run the check again.
  Expected: `background send: all checks passed`. A second `./install.sh` leaves the report unchanged.

### Task 2: The Queued card offers the stopping send for a message with files

**Files:**
- Modify: `agents/kit-agents.js` (route `/:sessionId/send-queued`, `sendQueued`)
- Modify: `agents/ide-agents.js` (`decorateQueue`, `sendQueued`)
- Test: `agents/agent-map-check.mjs`, `agents/pill-check.mjs`

**Interfaces:**
- Produces: `POST /api/kit/agents/:id/send-queued?stop=1`, and the route calls `sendQueued(sessionId, where, { stop: true })`.

- [ ] **Step 1: Extend the checks.**
  - agent-map-check: the `sendQueued` stub records its third argument. `qPost('/s1/send-queued?stop=1')` gives 202, and the stub saw `{ stop: true }` ("the card's stopping send reaches the sender"). A plain post sees `{ stop: false }`.
  - pill-check: a queued card with `<p>2 files attached</p>`, while held, gets a button reading `Send now · stops the background work`, whose title matches `/stops/i`. A click posts `/api/kit/agents/s2/send-queued?stop=1`. The existing card without files still posts with no query.
- [ ] **Step 2: Run them.** `node agents/agent-map-check.mjs $PKG` and `node agents/pill-check.mjs <ide-*.js>`, as the README's Checks table gives them.
  Expected: both FAIL on the new asserts.
- [ ] **Step 3: Implement.**
  - The route passes `{ stop: req.query.stop === '1' }`.
  - `sendQueued`'s 409 for attachments applies only when `!stop`. With `stop`, it sends through the same `runDetachedChatTurn`, which starts a fresh run, as upstream's Send anyway does.
  - Its log line says `sent its queued message, which has files, as a new run` in that case.
  - In `decorateQueue`, a card whose column has a `p` matching `/^\d+ files? attached$/` is labelled and titled as above. Its click calls `sendQueued(true)`, which posts `/send-queued?stop=1`.
- [ ] **Step 4: Re-run both checks after `./install.sh`.**
  Expected: `agent map: all checks passed` and the pill-check pass line.

### Task 3: Docs and commit

**Files:** `README.md`, `launcher/cloudcli-start` header comment if it lists items, and the spec and plan.

- [ ] **Step 1: Update the README.**
  - The Steering section gets a paragraph: no dialog while steering is on; text goes in, and files queue with the card's stopping send; the escape hatch brings the dialog back.
  - The "A queued message can go now" paragraph covers `stop`.
  - The report block's frontend line and count gain `no background ask`.
  - The Checks table gets a row for `background-send-check`.
- [ ] **Step 2: Run every check that reads the bundle or the agents files.** These are background-send, pill, agent-map and stop.
  Expected: each prints its pass line.
- [ ] **Step 3: Commit everything in one commit** (the kit's rule: one feature, one commit). The subject is
  `steer: a message during background work goes without asking, as in the CLI`.
