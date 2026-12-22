// KIT: the agent map behind the composer's agents pill (see agents/ide-agents.js).
//
// Installed by cloudcli-start as dist-server/server/kit-agents.js and mounted at
// /api/kit/agents behind the app's own authenticateToken:
//
//   GET /:sessionId                         agents and background jobs
//   GET /:sessionId/tasks/:taskId/output    a job's output (tail; ?full=1 for all)
//   GET /:sessionId/agents/:agentId         what one agent did
//
// Everything is read from what Claude Code writes to disk: the session's
// transcript, and <transcript dir>/<session>/subagents/agent-<id>.jsonl with
// its .meta.json. Transcripts only grow, so each file is read incrementally:
// a poll costs the bytes appended since the last one, not a re-parse of a
// transcript that can run to tens of megabytes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const MAX_ACTIVITY = 500;
const TAIL_BYTES = 64 * 1024;
const FULL_BYTES = 4 * 1024 * 1024;
const MAX_READERS = 64;
const CHUNK = 8 * 1024 * 1024;

const clip = (s, n = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const ms = (ts) => (ts ? Date.parse(ts) || null : null);

/** What a tool call was about, in one line: the command, the file, the pattern. */
export function summarizeInput(name, input) {
  if (!input || typeof input !== 'object') return '';
  const pick = input.description && name === 'Bash' ? input.command
    : input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url
      ?? input.description ?? input.prompt ?? input.query ?? Object.values(input).find((v) => typeof v === 'string');
  return clip(pick);
}

const contextOf = (usage) => {
  if (!usage || typeof usage !== 'object') return null;
  const n = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  return n > 0 ? n : null;
};

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b === 'string' ? b : b?.type === 'text' ? b.text : '')).join('\n');
};

const NOTE_TAG = (body, tag) => body.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1]?.trim();
const OUTPUT_AT = /Output is being written to:\s*(\S+)/;
const TYPE_OF = { Bash: 'shell', Monitor: 'monitor', Agent: 'agent', Task: 'agent', Workflow: 'workflow' };

/** The state one transcript has built up, fed one parsed line at a time. */
function newState() {
  return {
    model: null, contextTokens: null, firstTs: null, lastTs: null,
    toolIds: new Set(),
    // Only a name and a line per call: a Write's input is the whole file it wrote.
    tools: new Map(),      // toolUseId -> { name, label, ts }
    // Calls the turn is inside of: no result yet, and not started in the
    // background. A steer is read only once the last of them returns.
    open: new Map(),       // toolUseId -> { name, label, ts }
    agentCalls: new Map(), // toolUseId -> { description, subagentType, background, startedAt, endedAt, failed, result }
    tasks: new Map(),      // taskId -> { ... }
    activity: [], activityCount: 0,
    lastText: null,        // an agent's answer, when its parent only got a launch acknowledgement
  };
}

function noteActivity(state, entry) {
  state.activityCount += 1;
  if (state.activity.length < MAX_ACTIVITY) state.activity.push(entry);
}

function applyNotification(state, body, ts) {
  const taskId = NOTE_TAG(body, 'task-id');
  if (!taskId) return;
  const status = NOTE_TAG(body, 'status');
  const toolUseId = NOTE_TAG(body, 'tool-use-id');
  const outputFile = NOTE_TAG(body, 'output-file');
  const summary = NOTE_TAG(body, 'summary');
  let task = state.tasks.get(taskId);
  if (!task && toolUseId) {
    const tool = state.tools.get(toolUseId);
    task = {
      taskId, toolUseId, type: TYPE_OF[tool?.name] ?? 'task',
      name: tool ? tool.label : clip(summary),
      startedAt: ms(tool?.ts) ?? ms(ts), endedAt: null, status: null, outputFile: null, summary: null,
    };
    state.tasks.set(taskId, task);
  }
  if (!task) return;
  if (outputFile) task.outputFile = outputFile;
  if (summary) task.summary = clip(summary, 300);
  if (status) {
    task.status = status === 'killed' ? 'stopped' : status;
    task.endedAt = ms(ts);
    const call = state.agentCalls.get(task.toolUseId);
    if (call && !call.endedAt) { call.endedAt = task.endedAt; call.failed = status === 'failed'; }
  }
}

/** Folds one transcript line into the state. Exported for the check. */
export function applyLine(state, entry) {
  if (!entry || typeof entry !== 'object') return;
  const ts = entry.timestamp;
  if (ts) { state.firstTs ??= ts; state.lastTs = ts; }
  const raw = JSON.stringify(entry.content ?? '');
  if (entry.type === 'queue-operation' && raw.includes('<task-notification>')) {
    applyNotification(state, typeof entry.content === 'string' ? entry.content : raw, ts);
    return;
  }
  const msg = entry.message;
  if (!msg || typeof msg !== 'object') return;
  if (entry.type === 'assistant') {
    if (msg.model && msg.model !== '<synthetic>') {
      state.model = msg.model;
      state.contextTokens = contextOf(msg.usage) ?? state.contextTokens;
    }
    for (const block of Array.isArray(msg.content) ? msg.content : []) {
      if (block?.type === 'tool_use') {
        state.toolIds.add(block.id);
        const summary = summarizeInput(block.name, block.input);
        state.tools.set(block.id, { name: block.name, label: clip(block.input?.description) || summary, ts });
        const backgrounded = block.input?.run_in_background === true
          || (TYPE_OF[block.name] === 'agent' && block.input?.run_in_background !== false);
        if (!backgrounded) state.open.set(block.id, state.tools.get(block.id));
        noteActivity(state, { kind: 'tool', id: block.id, name: block.name, summary, ts });
        if (TYPE_OF[block.name] === 'agent') {
          state.agentCalls.set(block.id, {
            description: block.input?.description, subagentType: block.input?.subagent_type,
            // An agent runs in the background unless the call says otherwise (the
            // runtime's startsBackgroundWork reads it the same way); its tool result
            // is then only the launch acknowledgement, and its end is a notification.
            background: block.input?.run_in_background !== false, startedAt: ms(ts), endedAt: null, failed: false, result: null,
          });
        }
      } else if (block?.type === 'text' && block.text?.trim()) {
        noteActivity(state, { kind: 'text', text: clip(block.text, 600), ts });
        state.lastText = clip(block.text, 4000);
      }
    }
    return;
  }
  if (entry.type !== 'user') return;
  const content = msg.content;
  const body = textOf(content);
  if (body.includes('<task-notification>')) applyNotification(state, body, ts);
  for (const block of Array.isArray(content) ? content : []) {
    if (block?.type !== 'tool_result') continue;
    const id = block.tool_use_id;
    state.open.delete(id);
    const resultText = textOf(block.content);
    const done = state.activity.find((a) => a.kind === 'tool' && a.id === id);
    if (done && block.is_error) done.error = true;
    // A background Bash names its task `backgroundTaskId`; a Monitor names it
    // `taskId`, with its own deadline beside it.
    const launched = entry.toolUseResult && typeof entry.toolUseResult === 'object' ? entry.toolUseResult : {};
    const bgId = launched.backgroundTaskId ?? launched.taskId;
    const tool = state.tools.get(id);
    if (bgId && tool) {
      const task = state.tasks.get(bgId) ?? {
        taskId: bgId, toolUseId: id, type: TYPE_OF[tool.name] ?? 'task',
        name: tool.label,
        startedAt: ms(tool.ts), endedAt: null, status: null, outputFile: null, summary: null,
      };
      task.outputFile ??= resultText.match(OUTPUT_AT)?.[1] ?? null;
      if (Number(launched.timeoutMs) > 0 && launched.persistent !== true) task.timeoutMs = Number(launched.timeoutMs);
      state.tasks.set(bgId, task);
    }
    const call = state.agentCalls.get(id);
    if (call && !call.background && !call.endedAt) {
      call.endedAt = ms(ts);
      call.failed = Boolean(block.is_error);
      call.result = clip(resultText, 4000);
    } else if (call && !call.result && !call.background) {
      call.result = clip(resultText, 4000);
    }
  }
}

/** Reads a transcript from where it left off, so each poll costs only what was appended. */
class Reader {
  constructor(file) { this.file = file; this.reset(); }
  reset() { this.offset = 0; this.carry = ''; this.state = newState(); }
  read() {
    let st;
    try { st = fs.statSync(this.file); } catch { return this.state; }
    if (st.size < this.offset) this.reset();
    if (st.size === this.offset) return this.state;
    // In chunks, so a first read of a 250 MB transcript never holds it whole.
    const fd = fs.openSync(this.file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(CHUNK, st.size - this.offset));
      while (this.offset < st.size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - this.offset), this.offset);
        if (n <= 0) break;
        this.offset += n;
        const lines = (this.carry + buf.toString('utf8', 0, n)).split('\n');
        this.carry = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          try { applyLine(this.state, JSON.parse(line)); } catch { /* a half-written line */ }
        }
      }
    } finally {
      fs.closeSync(fd);
    }
    return this.state;
  }
}

const readers = new Map();
function stateOf(file) {
  let r = readers.get(file);
  if (r) {
    readers.delete(file); // least recently used goes first: re-insert on every use
  } else {
    if (readers.size >= MAX_READERS) readers.delete(readers.keys().next().value);
    r = new Reader(file);
  }
  readers.set(file, r);
  return r.read();
}

const readMeta = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };

/**
 * The agents and background jobs of one session, from its files.
 *
 * `live` is what the runtime knows: whether the session's run is up, and the
 * background tasks its tracker still holds (by task id and by launching call).
 * Background work counts as running only while the tracker holds it. A task
 * whose end never reached the transcript (the CLI was restarted under it, as
 * in claudecodeui#1656) is otherwise `running` forever while the session lives.
 * Foreground agents run inside the turn, so they run while the run is up.
 */
const NOT_LIVE = { running: false, taskIds: new Set(), toolUseIds: new Set(), tasks: [], hold: null };
const LIVE_TYPE = { local_bash: 'shell', monitor: 'monitor', local_monitor: 'monitor', local_workflow: 'workflow' };
export function readAgentMap({ transcript, subagentDir }, live = NOT_LIVE, now = Date.now()) {
  live = { ...NOT_LIVE, ...live };
  const main = stateOf(transcript);
  const agents = [];
  const owners = new Map(); // toolUseId -> agent id that made the call ('main' for the session)
  for (const id of main.toolIds) owners.set(id, 'main');
  let files = [];
  try { files = fs.readdirSync(subagentDir).filter((f) => /^agent-.+\.jsonl$/.test(f)); } catch { /* no agents */ }
  const subs = files.map((f) => {
    const id = f.slice('agent-'.length, -'.jsonl'.length);
    const state = stateOf(path.join(subagentDir, f));
    for (const t of state.toolIds) owners.set(t, id);
    return { id, state, meta: readMeta(path.join(subagentDir, `agent-${id}.meta.json`)) };
  });
  const callOf = (toolUseId) => {
    for (const s of [main, ...subs.map((x) => x.state)]) if (s.agentCalls.has(toolUseId)) return s.agentCalls.get(toolUseId);
    return null;
  };
  for (const { id, state, meta } of subs) {
    const call = callOf(meta.toolUseId) ?? {};
    const endedAt = call.endedAt ?? null;
    const held = call.background ? live.toolUseIds.has(meta.toolUseId) : live.running;
    const status = call.failed ? 'failed'
      : meta.finished || endedAt ? 'completed'
        : held ? 'running' : 'stopped';
    agents.push({
      id,
      parentId: owners.get(meta.toolUseId) ?? 'main',
      name: meta.description || call.description || meta.agentType || id,
      type: meta.agentType || call.subagentType || 'agent',
      model: state.model || meta.model || null,
      contextTokens: state.contextTokens,
      status,
      background: Boolean(call.background),
      stoppable: status === 'running' && live.toolUseIds.has(meta.toolUseId),
      startedAt: call.startedAt ?? ms(state.firstTs),
      endedAt: endedAt ?? (status === 'running' ? null : ms(state.lastTs)),
      toolCalls: state.toolIds.size,
    });
  }
  const tasks = [];
  for (const s of [main, ...subs.map((x) => x.state)]) {
    for (const t of s.tasks.values()) {
      if (t.type === 'agent') continue; // drawn as an agent
      const status = t.status ?? (live.taskIds.has(t.taskId) ? 'running' : 'stopped');
      tasks.push({
        id: t.taskId, name: t.name, type: t.type, status, summary: t.summary,
        startedAt: t.startedAt, endedAt: t.endedAt ?? (status === 'running' ? null : t.startedAt),
        hasOutput: Boolean(t.outputFile),
        stoppable: status === 'running',
        expiresAt: status === 'running' && t.timeoutMs && t.startedAt ? t.startedAt + t.timeoutMs : null,
      });
    }
  }
  // Whatever the tracker holds that the transcript did not show (a tool this
  // reader does not know, a line not yet flushed) still runs, so it is listed:
  // a job that runs must never leave the pill.
  const listed = new Set(tasks.map((t) => t.id));
  for (const t of live.tasks) {
    if (listed.has(t.taskId) || t.taskType === 'local_agent') continue;
    tasks.push({
      id: t.taskId, name: clip(t.description) || t.taskType || t.taskId, type: LIVE_TYPE[t.taskType] ?? t.taskType ?? 'task',
      status: 'running', summary: null, startedAt: t.startedAt ?? null, endedAt: null,
      hasOutput: false, stoppable: true, expiresAt: null,
    });
  }
  // How long the process is held open for background work. When it runs out
  // the CLI is let go and the work with it: the pill counts down to it.
  const hold = live.running && live.hold && live.hold.until > now ? { since: live.hold.since, until: live.hold.until } : null;
  // The call the running turn is blocked in, newest first: a steer sent now is
  // read only when it returns. None while held: the turn is over then.
  const last = live.running && !hold ? [...main.open.values()].at(-1) : null;
  const waitingOn = last ? { name: last.name, label: last.label, since: ms(last.ts) } : null;
  return {
    now,
    hold,
    // A running turn reads a steer only at its next tool call, or at its end when
    // it makes none: Interrupt and send may cut it short at any point of the turn.
    main: { model: main.model, contextTokens: main.contextTokens, running: live.running, waitingOn,
      interruptible: Boolean(live.running && !hold) },
    agents: agents.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)),
    tasks: tasks.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)),
  };
}

/** A job's output: the tail by default, the whole file (capped) on request. */
export function readTaskOutput({ transcript, subagentDir }, taskId, full) {
  const states = [stateOf(transcript)];
  try {
    for (const f of fs.readdirSync(subagentDir)) if (/^agent-.+\.jsonl$/.test(f)) states.push(stateOf(path.join(subagentDir, f)));
  } catch { /* none */ }
  const task = states.map((s) => s.tasks.get(taskId)).find(Boolean);
  // Only a file the transcript itself named for this task is ever read.
  if (!task?.outputFile) return null;
  let st;
  try { st = fs.statSync(task.outputFile); } catch { return { text: '', size: 0, truncated: false, missing: true }; }
  if (!st.isFile()) return null;
  const want = full ? FULL_BYTES : TAIL_BYTES;
  const start = Math.max(0, st.size - want);
  const fd = fs.openSync(task.outputFile, 'r');
  try {
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return { text: buf.toString('utf8'), size: st.size, truncated: start > 0 };
  } finally {
    fs.closeSync(fd);
  }
}

/** One agent's recorded timeline, and its answer when the parent has it. */
export function readAgentActivity({ transcript, subagentDir }, agentId) {
  if (!/^[\w-]+$/.test(agentId)) return null;
  const file = path.join(subagentDir, `agent-${agentId}.jsonl`);
  if (!fs.existsSync(file)) return null;
  const state = stateOf(file);
  const meta = readMeta(path.join(subagentDir, `agent-${agentId}.meta.json`));
  let result = null;
  for (const f of [transcript, ...fs.readdirSync(subagentDir).filter((x) => /^agent-.+\.jsonl$/.test(x)).map((x) => path.join(subagentDir, x))]) {
    const call = stateOf(f).agentCalls.get(meta.toolUseId);
    if (call?.result) { result = call.result; break; }
  }
  return { activity: state.activity, activityCount: state.activityCount, result: result ?? state.lastText };
}

/** The routes, given how to find a session's files, what its live run knows, and how to stop a task. */
// Why a session's map could not be read, said once per change: the pill keeps
// its last map through a failure, so the journal is where one shows.
const lastOutcome = new Map();
function note(sessionId, outcome) {
  if (lastOutcome.get(sessionId) === outcome) return;
  if (lastOutcome.size > 500) lastOutcome.clear();
  if (outcome !== 'ok' || lastOutcome.has(sessionId)) console.log(`[KIT] agent map ${sessionId}: ${outcome}`);
  lastOutcome.set(sessionId, outcome);
}

/**
 * The folder a session runs in, when one was chosen from the folder chip: a map
 * of Claude session id to folder. Nothing on disk moves; the synchronizer (patch
 * 17) files the session under the folder and patch 22 runs it there. Missing or
 * unreadable means no choice.
 */
export const KIT_SESSION_CWD_FILE = process.env.KIT_SESSION_CWD_FILE
  ?? path.join(os.homedir(), '.config', 'cloudcli', 'session-cwd.json');
const readCwdMap = () => {
  try {
    const map = JSON.parse(fs.readFileSync(KIT_SESSION_CWD_FILE, 'utf8'));
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
};
export function readSessionCwd(claudeSessionId) {
  const folder = readCwdMap()[claudeSessionId];
  return typeof folder === 'string' ? folder : null;
}
export function writeSessionCwd(claudeSessionId, folder) {
  const map = readCwdMap();
  map[claudeSessionId] = folder;
  fs.mkdirSync(path.dirname(KIT_SESSION_CWD_FILE), { recursive: true });
  const tmp = `${KIT_SESSION_CWD_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 1) + '\n');
  fs.renameSync(tmp, KIT_SESSION_CWD_FILE);
}
const isDir = (folder) => {
  try { return fs.statSync(folder).isDirectory(); } catch { return false; }
};
/** The repository's worktrees, main first, as the chip lists them; none outside git. */
export function worktreesOf(folder) {
  let out;
  try {
    out = execFileSync('git', ['-C', folder, 'worktree', 'list', '--porcelain'],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return [];
  }
  return out.split(/\n\n+/).map((block) => {
    const wt = block.match(/^worktree (.+)$/m)?.[1];
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null;
    return wt && !/^bare$/m.test(block) ? { path: wt, branch } : null;
  }).filter(Boolean).map((w, i) => ({ ...w, label: i === 0 ? 'main' : path.basename(w.path) }));
}

export function createKitAgentsRoutes({ locate, liveOf, stopTask, interruptTurn, sendQueued, moveSession, worktreesOf: listWorktrees = worktreesOf }) {
  const router = express.Router();
  const withSession = (handler) => (req, res) => {
    const id = req.params.sessionId;
    try {
      const where = locate(id);
      if (!where) { note(id, 'no transcript for this session'); return res.status(404).json({ error: 'no transcript for this session' }); }
      const out = handler(req, res, where);
      if (req.method === 'GET' && req.path === `/${id}`) note(id, 'ok');
      return out;
    } catch (error) {
      note(id, `failed: ${error?.message || error}`);
      return res.status(500).json({ error: error?.message || String(error) });
    }
  };
  router.get('/:sessionId', withSession((req, res, where) => res.json(readAgentMap(where, liveOf(req.params.sessionId, where)))));
  router.get('/:sessionId/tasks/:taskId/output', withSession((req, res, where) => {
    const out = readTaskOutput(where, req.params.taskId, req.query.full === '1');
    return out ? res.json(out) : res.status(404).json({ error: 'no output recorded for this task' });
  }));
  // Stops go through the runtime's own stop, which counts only once the task has
  // left its tracker. A task the tracker no longer holds is not running any more
  // (claudecodeui#1656): that is a 409 the panel answers by redrawing, not an error.
  const stop = async (res, sessionId, where, find) => {
    const live = liveOf(sessionId, where);
    const target = find(live);
    if (!target) return res.status(409).json({ error: 'not running' });
    try {
      const stopped = await stopTask(target.key, target.taskId);
      return stopped ? res.json({ stopped: true }) : res.status(409).json({ error: 'not running' });
    } catch (error) {
      return res.status(502).json({ error: error?.message || 'the stop did not take' });
    }
  };
  router.post('/:sessionId/tasks/:taskId/stop', withSession((req, res, where) =>
    stop(res, req.params.sessionId, where, (live) => live.byTask.get(req.params.taskId))));
  router.post('/:sessionId/agents/:agentId/stop', withSession((req, res, where) => {
    if (!/^[\w-]+$/.test(req.params.agentId)) return res.status(404).json({ error: 'no such agent' });
    const meta = readMeta(path.join(where.subagentDir, `agent-${req.params.agentId}.meta.json`));
    return stop(res, req.params.sessionId, where, (live) => live.byToolUse.get(meta.toolUseId));
  }));
  // Interrupt and send: cuts the running turn short (and the call it is blocked
  // in, if any), so a steer waiting for its next tool call runs now, in the same
  // process. Refused when no turn runs, or the process is only held.
  router.post('/:sessionId/interrupt', withSession(async (req, res, where) => {
    const live = liveOf(req.params.sessionId, where);
    if (!readAgentMap(where, live).main.interruptible) return res.status(409).json({ error: 'no turn is running' });
    try {
      return (await interruptTurn(live.keys)) ? res.json({ interrupted: true }) : res.status(409).json({ error: 'no turn is running' });
    } catch (error) {
      return res.status(502).json({ error: error?.message || 'the interrupt did not take' });
    }
  }));
  // Send now: upstream's queue sends a message "when this finishes", and a turn
  // that ended with background work running counts as unfinished until that work
  // does -- however long it runs. A held process takes a message into its own
  // stdin without stopping the work (patch 10), so a queued message may go now.
  // Refused while a turn runs (the queue goes when it ends) and when nothing is live.
  router.post('/:sessionId/send-queued', withSession(async (req, res, where) => {
    if (!readAgentMap(where, liveOf(req.params.sessionId, where)).hold) {
      return res.status(409).json({ error: 'not held for background work: the queue sends on its own' });
    }
    // ?stop=1: the card's explicit send for a message with files, which only a
    // new run can carry. It stops the background work, and the card says so.
    const out = await sendQueued(req.params.sessionId, where, { stop: req.query.stop === '1' });
    return res.status(out.status).json(out.body);
  }));
  // The folder chip. A move only changes where the session runs and which project
  // files it: the transcript stays put, as `cd <dir> && claude -r <id>` leaves it.
  // Claude sessions only: no other provider's synchronizer reads the choice, so a
  // move there would be undone by its next sync.
  const folderOf = (row) => readSessionCwd(row.provider_session_id) ?? row.project_path;
  // Pending: a process alive since before the move (a running turn, or one held
  // for background work) keeps the folder it started in; the next one starts in
  // the new folder. In memory: a server restart ends every process anyway.
  const movedAt = new Map();
  const pendingOf = (sessionId, where) => {
    const moved = movedAt.get(where.row.provider_session_id);
    const { startedAt } = liveOf(sessionId, where);
    return Boolean(moved && startedAt && startedAt < moved);
  };
  router.get('/:sessionId/cwd', withSession((req, res, where) => {
    if (where.row.provider !== 'claude') return res.status(404).json({ error: 'only Claude sessions can change folder' });
    const folder = folderOf(where.row);
    const exists = isDir(folder);
    return res.json({
      folder,
      exists,
      pending: pendingOf(req.params.sessionId, where),
      worktrees: listWorktrees(exists ? folder : where.row.project_path),
    });
  }));
  router.put('/:sessionId/cwd', express.json(), withSession(async (req, res, where) => {
    if (where.row.provider !== 'claude') return res.status(400).json({ error: 'only Claude sessions can change folder' });
    const asked = req.body?.folder;
    if (typeof asked !== 'string' || !path.isAbsolute(asked) || !isDir(asked)) {
      return res.status(400).json({ error: `not an existing folder: ${asked}` });
    }
    // The real path: a symlink to a folder is that folder, not a second project.
    const folder = fs.realpathSync(asked);
    const before = folderOf(where.row);
    const sameRepo = listWorktrees(isDir(before) ? before : where.row.project_path).some((w) => w.path === folder);
    try {
      writeSessionCwd(where.row.provider_session_id, folder);
      movedAt.set(where.row.provider_session_id, Date.now());
      await moveSession(where.row, folder);
    } catch (error) {
      return res.status(502).json({ error: error?.message || 'the move did not take' });
    }
    return res.json({ folder, pending: pendingOf(req.params.sessionId, where), sameRepo });
  }));
  router.get('/:sessionId/agents/:agentId', withSession((req, res, where) => {
    const out = readAgentActivity(where, req.params.agentId);
    return out ? res.json(out) : res.status(404).json({ error: 'no such agent' });
  }));
  return router;
}

/**
 * Moves a session's row to a folder through the synchronizer's own upsert, which
 * records the project first. The row's own timestamps go with it, so the move
 * neither un-archives the session nor lifts it to the top of the list.
 */
export function sessionMover(sessionsDb, broadcast) {
  return async (row, folder) => {
    sessionsDb.createSession(row.provider_session_id, row.provider, folder, null, row.created_at, row.updated_at, row.jsonl_path);
    await broadcast(row.session_id);
  };
}

/** Wired to the app: the session row says where the transcript is, the runtime what is live. */
export async function kitAgentsRoutes() {
  const { sessionsDb } = await import('./modules/database/index.js');
  const runtime = await import('./modules/providers/list/claude/claude-runtime.provider.js');
  const locate = (sessionId) => {
    const row = sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId?.(sessionId);
    if (!row?.jsonl_path || !row.provider_session_id) return null;
    return { transcript: row.jsonl_path, subagentDir: path.join(path.dirname(row.jsonl_path), row.provider_session_id, 'subagents'), row };
  };
  const liveOf = (sessionId, { row }) => {
    const keys = new Set([sessionId, row.session_id, row.provider_session_id].filter(Boolean));
    const running = [...keys].some((k) => runtime.getClaudeSDKSessionStartTime?.(k));
    const taskIds = new Set();
    const toolUseIds = new Set();
    const tasks = [];
    const byTask = new Map();     // taskId -> { key, taskId }: what a stop names
    const byToolUse = new Map();  // launching call -> the same
    for (const entry of runtime.listClaudeSDKBackgroundWork?.() ?? []) {
      if (!keys.has(entry.sessionId)) continue;
      for (const t of entry.tasks) {
        const target = { key: entry.sessionId, taskId: t.taskId };
        taskIds.add(t.taskId);
        tasks.push(t);
        byTask.set(t.taskId, target);
        if (t.toolUseId) { toolUseIds.add(t.toolUseId); byToolUse.set(t.toolUseId, target); }
      }
    }
    const hold = [...keys].map((k) => runtime.kitHolds?.get(k)).find(Boolean) ?? null;
    // When the live process started (running or held): what "pending" compares a move against.
    const startedAt = [...keys].map((k) => runtime.getClaudeSDKSessionStartTime?.(k)).filter(Boolean).sort()[0] ?? null;
    return { running: running || taskIds.size > 0, taskIds, toolUseIds, tasks, hold, byTask, byToolUse, keys, startedAt };
  };
  const interruptTurn = async (keys) => {
    const key = [...keys].find((k) => runtime.getClaudeSDKSessionStartTime?.(k));
    return key ? Boolean(await runtime.kitInterruptTurn?.(key)) : false;
  };
  const { broadcastSessionUpserted } = await import('./modules/websocket/services/session-upsert-broadcast.service.js');
  // Upstream's own queued send (scheduled-message-dispatcher's
  // sendClaimedQueuedMessage), less its wait for background work.
  const { sessionDraftsDb } = await import('./modules/database/index.js');
  const { chatRunRegistry, runDetachedChatTurn } = await import('./modules/websocket/index.js');
  const { readQueuedChatMessage } = await import('./shared/utils.js');
  const { providerRuntimeService } = await import('./modules/providers/index.js');
  const sendQueued = async (sessionId, { row }, { stop = false } = {}) => {
    const appId = row.session_id;
    if (chatRunRegistry.isProcessing(appId)) return { status: 409, body: { error: 'a turn is running' } };
    const [candidate] = sessionDraftsDb.listQueuedMessages(appId);
    if (!candidate) return { status: 404, body: { error: 'nothing is queued' } };
    const message = readQueuedChatMessage(candidate.queuedMessage);
    // Files start a fresh run (the held stream carries text), and a fresh run
    // replaces the held one and stops its work: that is upstream's Send anyway.
    if (message?.attachments?.length && !stop) {
      return { status: 409, body: { error: 'it has files attached, which would stop the background work' } };
    }
    if (!sessionDraftsDb.claimQueuedMessage(candidate)) return { status: 409, body: { error: 'already sent' } };
    if (!message) {
      sessionDraftsDb.deleteEmptyDraft(candidate.userId, candidate.sessionId);
      return { status: 404, body: { error: 'nothing is queued' } };
    }
    // Not awaited: it settles when the turn it starts ends.
    runDetachedChatTurn({ sessionId: candidate.sessionId, userId: candidate.userId, content: message.content,
      options: { ...message.options, attachments: message.attachments } }, { runtime: providerRuntimeService })
      .then((result) => {
        if (!result.started && result.error === 'A run was already in progress for this session.') sessionDraftsDb.restoreQueuedMessage(candidate);
        else sessionDraftsDb.deleteEmptyDraft(candidate.userId, candidate.sessionId);
      })
      .catch((error) => { note(sessionId, `queued send failed: ${error?.message || error}`); sessionDraftsDb.restoreQueuedMessage(candidate); });
    console.log(message?.attachments?.length
      ? `[KIT] ${appId} sent its queued message, which has files, as a new run`
      : `[KIT] ${appId} sent its queued message into its held run`);
    return { status: 202, body: { sent: true } };
  };
  return createKitAgentsRoutes({ locate, liveOf, interruptTurn, sendQueued, moveSession: sessionMover(sessionsDb, broadcastSessionUpserted), stopTask: (key, taskId) => runtime.stopClaudeSDKTask(key, taskId) });
}
