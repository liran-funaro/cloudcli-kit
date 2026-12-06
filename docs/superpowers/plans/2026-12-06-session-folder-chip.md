# Session Folder Chip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A composer chip shows the folder a session's next turn runs in and changes it. The sidebar files the session under that folder. No transcript moves.

**Architecture:**
- The kit keeps a session id → folder map in a JSON file.
- New routes on the existing `/api/kit/agents` router read and set the folder. Setting it updates the session row's `project_path` through `sessionsDb.createSession` and sends the normal `session_upserted` broadcast.
- The synchronizer patch (patch 17) files a session under its chosen folder, so a sync never undoes a move.
- Patch 22 already runs a resumed session at its row's `project_path`; only its error text changes.
- The chip lives in `agents/ide-agents.js`, beside the agents pill.

**Tech Stack:** Node ESM (express from the package), plain DOM JS in the browser script, Python-in-bash patches in `launcher/cloudcli-start`, `node:assert` checks (jsdom for the browser one).

**Spec:** `docs/superpowers/specs/2026-12-06-session-folder-chip-design.md`

## Global Constraints

- No transcript or session file is moved, copied or written. Only the kit's map file and the CloudCLI `sessions` row change.
- The map file is `~/.config/cloudcli/session-cwd.json`, overridable with `KIT_SESSION_CWD_FILE` (for checks). It is keyed by the Claude session id (`provider_session_id`, the transcript's basename).
- The routes sit behind the existing `authenticateToken` mount. There is no new mount and no new script tag.
- The browser's `cwd` is never trusted for a resumed session (patch 22 stays as it is).
- A held process is never released by a move.
- The kit repo is public, so no private paths or names go in code, comments or tests.
- Commits carry `Signed-off-by: Liran Funaro <liran.funaro@gmail.com>` and no Claude attribution.

## Review Focus

1. **A folder path with a trailing slash, `~`, or `..`.** It should be stored normalized (`path.resolve`) or refused, never filed under a second project for the same folder. Test in Task 1.
2. **An unreadable or corrupt map file.** It should count as "no choice": the session files and runs exactly as today, and nothing throws in the synchronizer. Tests in Tasks 1 and 2.
3. **Moving to a folder with no CloudCLI project yet.** It appears as a project. `createSession` creates the project row; Task 1's route test asserts the call.
4. **A move while a turn runs or a hold is open.** The running turn and the held process keep their folder, and the chip shows the pending one. Tests in Tasks 1 (`held` in the reply) and 4.
5. **The chosen folder is deleted later.** The chip shows it struck through, and the resume error names the chip. Tests in Tasks 3 and 4.

---

### Task 0: Land the pending work first

The steer work and the auto-compact patch are uncommitted, in the same files this plan edits.

- [ ] **Step 1:** With Liran's OK, commit them as two commits:
  - the steer work: `README.md` steer paragraph, `agents/*`, launcher `kitInterruptTurn`;
  - the auto-compact patch: launcher patch 27 and its `README.md` paragraph.

  Then push them.
- [ ] **Step 2:** `git status` shows only this plan and the design doc as new.

### Task 1: The map and the routes

**Files:**
- Modify: `agents/kit-agents.js` (route factory at `createKitAgentsRoutes`, wiring at `kitAgentsRoutes`)
- Test: `agents/agent-map-check.mjs` (route section near line 156)

**Interfaces:**
- Produces:
  - `export const KIT_SESSION_CWD_FILE: string`, which is `process.env.KIT_SESSION_CWD_FILE ?? ~/.config/cloudcli/session-cwd.json`.
  - `export function readSessionCwd(claudeSessionId: string): string | null`. It returns null on a missing or corrupt file or a missing key.
  - `export function writeSessionCwd(claudeSessionId: string, folder: string): void`. It writes atomically (tmp file + rename).
  - `createKitAgentsRoutes({ ..., moveSession, worktreesOf })`, where:
    - `moveSession(row, folder): Promise<void>`;
    - `worktreesOf(folder): Array<{ path, branch, label }>`, with label `'main'` for the first porcelain entry and the basename otherwise.
  - `GET /:sessionId/cwd` replies `{ folder, exists, held, worktrees }`. `folder` is the stored choice, else `row.project_path`; `held` is `Boolean(liveOf(...).hold)`.
  - `PUT /:sessionId/cwd` takes the body `{ folder }` and replies `{ folder, held, sameRepo }`. `sameRepo` is true when the folder is one of the current folder's worktrees.

- [ ] **Step 1: Write the failing tests** in `agent-map-check.mjs`:
  - Set `KIT_SESSION_CWD_FILE` to a temp file before importing.
  - Build the app with `moveSession` recording its calls and `worktreesOf` returning `[{path:'/r', branch:'main', label:'main'}, {path:'/r-wt', branch:'feat', label:'r-wt'}]`.
  - `GET /s1/cwd` → 200 and `folder === row.project_path`.
  - `PUT /s1/cwd {folder: <tmp dir>/}` (trailing slash) → 200. `readSessionCwd(row.provider_session_id) === <tmp dir>` (normalized). `moveSession` was called once with `(row, <tmp dir>)`. `sameRepo === false`.
  - `PUT` with `folder: 'relative'` → 400, with a missing directory → 400, with a file → 400. None of them calls `moveSession`.
  - A corrupt map file (`'{'`) → `readSessionCwd` returns null.
  - With `liveOf` returning a hold → the `PUT` reply has `held: true`.
- [ ] **Step 2:** Run `node agents/agent-map-check.mjs ~/.npm-global/lib/node_modules/@cloudcli-ai/cloudcli`. It fails (no `/cwd` route).
- [ ] **Step 3: Implement.**
  - The routes use `express.json()` on the `PUT` only.
  - Validation: `path.isAbsolute`, then `fs.statSync(...).isDirectory()`; store `path.resolve(folder)`.
  - `kitAgentsRoutes` wires the dependencies:
    - `moveSession = async (row, folder) => { sessionsDb.createSession(row.provider_session_id, row.provider, folder, null, null, null, row.jsonl_path); await broadcastSessionUpserted(row.session_id); }`, with `broadcastSessionUpserted` imported from `./modules/websocket/services/session-upsert-broadcast.service.js`.
    - `worktreesOf` runs `git -C <folder> worktree list --porcelain` through `execFileSync` and returns `[]` on any failure. When the chosen folder is gone, `GET` falls back to the worktrees of `row.project_path`.
- [ ] **Step 4:** Run the check again; all of it passes, the earlier cases included.
- [ ] **Step 5:** Commit `feat(agents): a session's folder, kept by the kit and set through /api/kit/agents/:id/cwd`.

### Task 2: The synchronizer keeps a chosen folder

**Files:**
- Modify: `launcher/cloudcli-start`, the patch 17 Python (`HELPERS` and `NEW` near line 3700)
- Test: `launcher/session-cwd-check.mjs`

**Interfaces:**
- Consumes: Task 1's file format, a flat JSON object `{ "<claude session id>": "/abs/folder" }`, and `KIT_SESSION_CWD_FILE`.
- Produces: the shipped synchronizer sets `parsed.projectPath = kitChosenCwd(filePath) ?? await kitTranscriptCwd(filePath, parsed.projectPath)`.

- [ ] **Step 1: Write the failing test.** In `session-cwd-check.mjs`, write a map file naming the test transcript's id → `/tmp/elsewhere` and set `KIT_SESSION_CWD_FILE` before importing. Then:
  - `processSessionFile` returns `projectPath === '/tmp/elsewhere'`;
  - with the map holding `'{'`, it returns the transcript-folder result as before.
- [ ] **Step 2:** Run `node launcher/session-cwd-check.mjs`. The new case fails.
- [ ] **Step 3: Implement** `kitChosenCwd(filePath)` in `HELPERS`.
  - It is a synchronous read of the map, keyed by `path.basename(filePath, '.jsonl')`, and returns null on any error.
  - It is inlined rather than imported from `kit-agents.js`, so it works with `CLOUDCLI_AGENTS=0`.
  - Add a `ponytail:` comment: the map is read on every processed file; cache it by mtime if syncs get hot.
- [ ] **Step 4:** Run `bash launcher/cloudcli-start` with `CLOUDCLI_PREFIX`/`CLOUDCLI_CONF` on a scratch copy and `CLOUDCLI_PATCH_ONLY=1`, as done for patch 27. Then run the check against that copy (`CLOUDCLI_PKG=<copy>`); it passes, and nothing is reported as not applied.
- [ ] **Step 5:** Commit `fix(sync): a session with a chosen folder is filed under it`.

### Task 3: The resume error points at the chip

**Files:**
- Modify: `launcher/cloudcli-start`, patch 22's thrown message (near line 2630)
- Test: `launcher/session-home-check.mjs`

- [ ] **Step 1: Write the failing test.** A row whose `project_path` is a missing directory makes `mapCliOptionsToSDK` throw a message containing `` `pick another folder from the folder chip under the prompt` ``.
- [ ] **Step 2:** Run `node launcher/session-home-check.mjs <scratch copy>`. It fails.
- [ ] **Step 3:** Change the message to `` This session's directory no longer exists: ${kitCwd}. Pick another folder from the folder chip under the prompt, or start a new session in a checkout that still exists. ``
- [ ] **Step 4:** Re-patch the scratch copy and run the check; it passes.
- [ ] **Step 5:** Commit `fix(home): a missing folder names the chip that fixes it`.

### Task 4: The chip

**Files:**
- Modify: `agents/ide-agents.js` (CSS block, `tick()`, MutationObserver)
- Test: `agents/pill-check.mjs`

**Interfaces:**
- Consumes: Task 1's `GET`/`PUT /api/kit/agents/:id/cwd` replies, and `GET /api/file-tree/browse-filesystem?path=<dir>`, which replies `{ path, suggestions: [{ path, name, type }] }`.
- Produces:
  - a `.kit-cwd` chip in the same row as the agents pill;
  - a `<details>` with a `.kit-cwd-list` of worktrees and an `input.kit-cwd-path` with a `<datalist>` of completions.

- [ ] **Step 1: Write the failing tests** in `pill-check.mjs`, with a stubbed fetch:
  - **Label:** with `{folder:'/r-wt', exists:true, held:false, worktrees:[main /r, r-wt /r-wt branch feat]}`, the chip text is `r-wt · feat` and its `title` is `/r-wt`.
  - **Missing folder:** with `exists:false`, the chip has class `kit-cwd-missing`.
  - **Worktree click:** clicking the `/r` row sends `PUT` with body `{"folder":"/r"}`, and the chip then reads `main`.
  - **Pending:** a `PUT` reply with `held:true` shows `.kit-cwd-pending` with text `after the background work`.
  - **Typed path:** typing `/tmp/x` and pressing Enter sends `PUT` with `{"folder":"/tmp/x"}`. A reply with `sameRepo:false` calls `location.reload` (stubbed on the window).
  - **No session:** on `/` the chip is absent.
- [ ] **Step 2:** Run `node agents/pill-check.mjs /tmp/jsdom-check/node_modules/jsdom`. The new cases fail.
- [ ] **Step 3: Implement.**
  - Use the same session-from-URL and placement as the pill.
  - Reuse the worktree picker's two-column `<details>` look (`kitWtSummary` format: label · branch).
  - Completion lists the typed path's parent through browse-filesystem and filters by prefix, debounced at 200 ms.
  - A failed `PUT` shows its `error` in the chip's title for 5 s.
- [ ] **Step 4:** Run the check again; all cases pass, the earlier ones included.
- [ ] **Step 5:** Commit `feat(agents): the folder chip`.

### Task 5: Docs, install, live check

**Files:**
- Modify: `README.md`. Add a "The session's folder" section beside "Worktrees" (what the chip does, that no file moves, that a hold keeps its folder until it ends, and the map file). Add a check-table note that `session-cwd-check` and `session-home-check` cover it.

- [ ] **Step 1:** Write the README section; run the private-data scan used for earlier pushes.
- [ ] **Step 2:** Run `bash install.sh`; nothing is reported as not applied.
- [ ] **Step 3:** With Liran's OK and no live CloudCLI session, restart: `systemctl --user restart cloudcli`. The journal shows no "NOT applied".
- [ ] **Step 4: Live check in the browser.**
  - Open a test session in a repo with two worktrees and move it to the other one. Its row stays in the list with the new badge, and the next turn's `pwd` prints the new folder.
  - Move it to another repo. The page reloads with the row under that repo.
  - `ls ~/.claude/projects/<old>/` still holds the transcript.
- [ ] **Step 5:** Commit `docs: the session folder chip`, then push.
