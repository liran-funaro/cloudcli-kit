# The session's folder, shown and changeable from the composer

## Why

A session sometimes has to keep going somewhere other than where it started:

- the work moved to another worktree of the repository (the main case);
- the session was started in the wrong tree;
- its folder was deleted or moved, and today it cannot resume at all.

Kiro crew has a chip under the prompt that shows the working directory and changes it. This adds the same chip to CloudCLI.

## What the CLI does, and why nothing moves on disk

The CLI files a session under the folder it started in (`~/.claude/projects/<encoded cwd>/`). That folder only decides which repository's `claude -r` list shows the session, and the list spans all of that repository's worktrees. `claude -r <id>` finds the file wherever it sits, appends to it, and runs in the shell's current directory (checked against 2.1.337).

So changing where a session runs never needs a file to move. The kit changes only the directory CloudCLI runs the session in and the project the sidebar files it under. The transcript stays where it is.

CloudCLI's sidebar groups sessions by the `project_path` in its own `sessions` table, not by where the transcript sits. So updating that column moves the row to the new folder's project, and the worktree badge follows. The synchronizer rewrites the column from the transcript on every sync (patch 17), which would undo the move, so it has to respect the choice.

## Goals

- A chip in the composer bar, beside attach and tokens, shows the folder the session's next turn runs in.
  - The label is the worktree name and branch when the folder is one of the repository's worktrees, and the folder name otherwise.
  - The full path is in the tooltip.
- Clicking the chip opens:
  - a list of the repository's worktrees (the same data and two-column look as the new-session worktree picker);
  - a path field, for any other folder, with completion from the existing `/api/browse-filesystem`.
- A folder that no longer exists shows struck through in the warning colour. Patch 22's "This session's directory no longer exists" error tells you to pick another folder from that chip.
- The choice is kept on the server. A reload, a server restart and the autonomy loop all run the session there.
- The sidebar follows the folder.
  - A move to another worktree keeps the row in the repository's list and updates its worktree badge.
  - A move to another repository moves the row to that repository's project, and the open session follows it there.

## Non-goals

- Moving or copying transcripts.
- Replacing the new-session worktree picker. A session that does not exist yet keeps using that picker.

## Approaches considered

1. **Move the session's files on every change.** It kept the sidebar, the transcript's location and the run directory in agreement, but it moves Claude's files for something the CLI does without moving them. Dropped.
2. **Move the files only when the repository changes.** This was the first choice. It was dropped once the CLI turned out never to need a move.
3. **Keep the chosen folder on the server and run each turn there (chosen).** No files move, and it does what `cd <dir> && claude -r <id>` does.

## Design

- **Store:** the kit keeps a JSON map, `~/.config/cloudcli/session-cwd.json`, of session id to folder. Missing or unreadable means no choice, and the session runs at its recorded home as today.
- **Server:**
  - `GET /api/kit/session-cwd/:sessionId` returns the folder the next turn runs in, whether it exists, and the repository's worktrees.
  - `PUT /api/kit/session-cwd/:sessionId` sets the folder. It refuses a path that is not absolute or is not an existing directory. It then:
    - writes the map;
    - sets the session row's `project_path` to the folder, creating the project row if CloudCLI needs one for the folder to appear;
    - sends the same session upsert broadcast a sync sends, so open sidebars move the row at once.
  - Both sit behind the same login as `/api/kit/agents`.
- **Patch 17 (filing):** a session with a chosen folder is filed under it. That is checked before the transcript's own folder, so a sync never undoes a move.
- **Patch 22 (where it runs):** no change in behaviour. A resumed session already runs at its row's `project_path`, which is now the chosen folder. The browser's `cwd` is still never trusted for a resumed session, so the leak patch 22 exists for stays closed.
- **Timing:** a change applies from the next turn.
  - A turn that is running keeps its folder, and the chip shows the pending one.
  - A process the kit is holding for background work keeps its folder until the hold ends. A message sent during the hold goes into that process. Releasing it early would kill the background jobs it is holding for. The chip shows the new folder as pending until then.

## Left to the builder

- Where the chip sits in the composer row, and its exact markup and style. Follow the agents pill.
- How completion is debounced.
- How the open session follows its row to another project: the URL and the selected project.
- The checks:
  - the route test (row updated, broadcast sent, bad paths refused);
  - the patch 17 case (a sync keeps the chosen folder);
  - the patch 22 case for a missing folder.
