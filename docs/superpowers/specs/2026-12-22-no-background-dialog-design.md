# Sending during background work, without the dialog

## Why

A message sent while a session waits on background work opens upstream's dialog: "A new message
starts a new turn, which stops that work". Since patch 10 sends text into the held process, and
patch 34 keeps that process reachable after a relay turn, that warning is false for a text
message. The CLI asks nothing here. A message between turns starts the next turn, and background
work keeps running. Any choice comes after you submit, not before. The kit should work the same
way.

## Goals

- The send key never opens the dialog while steering is on.
- A text-only message goes straight into the held process, and the work keeps running.
- A message with files, which cannot go into the held process, is queued. Its Queued card offers
  **Send now · stops the background work**, so the choice that stops the work comes after you
  submit, and it says what it costs.

## Non-goals

- No new keyboard chord. Ctrl+Enter already sends in the browser, and Ctrl+S saves the page.
- No change to a running turn. The send key still steers, and the card's Interrupt and send stays.
- Files are not pushed into the held stream.

## Anti-goals

- Never silently stop background work. A send that stops it is always an explicit click that
  says so.

## Approaches

1. **Drop the dialog. Text goes in; files queue, and the Queued card offers the stopping send.**
   Chosen: this matches the CLI, and it reuses the queue and the Send now button.
2. **Keep the dialog for files only, and reword it.** Rejected: it is still a question before
   submitting, which the CLI never asks.
3. **Send files anyway, without asking.** Rejected: it stops the work silently.

## Design

- **Browser (patch 2 item):** in the send handler, `Fe?.presetBackgroundChoice ?? await ze(Tn)`
  becomes a choice made without asking: "send" when there are no files, "queue" when there are.
  The menu's explicit choices (Queue, Side question, Send anyway) still pass through as presets.
  Gated like the other steer items: `CLOUDCLI_STEER=0`, or `__cloudcliSteer = false` in a tab,
  brings the dialog back.
- **Send menu:** the *Send anyway* description becomes true: text goes into the session, and
  files stop the background work.
- **Queued card:** for a message with files, the kit's Send now becomes **Send now · stops the
  background work**. The route `POST /api/kit/agents/:id/send-queued` accepts an explicit
  `stop` for such a message, and sends it as upstream's Send anyway would. Without `stop` it
  still refuses with a 409.

## Left to the builder

- How the card knows the queued message has files: the card's own "files attached" line, or the
  route's 409.
- The exact anchor strings, and the check (`pill-check` for the card, a bundle-lift check for
  the choice).
