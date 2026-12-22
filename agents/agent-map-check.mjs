// Checks the agent map's server side against the installed package (patch 26).
//
//   node agents/agent-map-check.mjs <package dir>
//
// Builds a session on disk the way Claude Code writes one: a background shell
// job that later reports its end, an agent the session ran, and an agent that
// agent spawned in the background. Then reads it through the installed
// dist-server/server/kit-agents.js, appends to the transcript and reads again.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-agentmap-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
process.env.KIT_SESSION_CWD_FILE = path.join(root, 'session-cwd.json'); // never the real map
const { readAgentMap, readTaskOutput, readAgentActivity } = await import(`${pkg}/dist-server/server/kit-agents.js`);
const transcript = path.join(root, 'sess.jsonl');
const subagentDir = path.join(root, 'sess', 'subagents');
fs.mkdirSync(subagentDir, { recursive: true });
const out = path.join(root, 'b1.output');
fs.writeFileSync(out, 'x'.repeat(70 * 1024) + '\nbuild finished\n');

const line = (o) => `${JSON.stringify(o)}\n`;
const t = (s) => `2026-11-20T10:00:${String(s).padStart(2, '0')}.000Z`;
const assistant = (s, model, content, usage) => line({ type: 'assistant', timestamp: t(s), message: { model, usage, content } });
const result = (s, id, text, extra = {}) => line({ type: 'user', timestamp: t(s), ...extra,
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const usage = (n) => ({ input_tokens: 10, cache_read_input_tokens: n, cache_creation_input_tokens: 0, output_tokens: 5 });

fs.writeFileSync(transcript,
  assistant(1, 'claude-main', [{ type: 'tool_use', id: 'tu_bash', name: 'Bash',
    input: { command: 'make build', description: 'Build the project', run_in_background: true } }], usage(1000))
  + result(2, 'tu_bash', `Command running in background with ID: b1. Output is being written to: ${out}`,
    { toolUseResult: { backgroundTaskId: 'b1' } })
  + assistant(3, 'claude-main', [{ type: 'tool_use', id: 'tu_a1', name: 'Agent',
    input: { description: 'Explore the code', subagent_type: 'Explore', prompt: 'look', run_in_background: false } }], usage(2000))
  + result(20, 'tu_a1', 'The answer the agent gave')
  + line({ type: 'queue-operation', operation: 'enqueue', timestamp: t(30), content:
    `<task-notification><task-id>b1</task-id><tool-use-id>tu_bash</tool-use-id><output-file>${out}</output-file><status>completed</status><summary>build done</summary></task-notification>` }));

fs.writeFileSync(path.join(subagentDir, 'agent-a1.jsonl'),
  assistant(4, 'claude-sub', [{ type: 'text', text: 'Looking around.' },
    { type: 'tool_use', id: 'tu_read', name: 'Read', input: { file_path: '/repo/x.ts' } }], usage(5000))
  + result(5, 'tu_read', 'file text')
  + assistant(6, 'claude-sub', [{ type: 'tool_use', id: 'tu_a2', name: 'Agent',
    input: { description: 'Check the tests' } }], usage(7000)));
fs.writeFileSync(path.join(subagentDir, 'agent-a1.meta.json'),
  JSON.stringify({ agentType: 'Explore', description: 'Explore the code', finished: true, model: 'claude-sub', toolUseId: 'tu_a1' }));
fs.writeFileSync(path.join(subagentDir, 'agent-a2.jsonl'),
  assistant(7, 'claude-tiny', [{ type: 'tool_use', id: 'tu_grep', name: 'Grep', input: { pattern: 'describe(' } }], usage(300)));
fs.writeFileSync(path.join(subagentDir, 'agent-a2.meta.json'),
  JSON.stringify({ agentType: 'general-purpose', description: 'Check the tests', finished: false, toolUseId: 'tu_a2' }));

const where = { transcript, subagentDir };
let map = readAgentMap(where, { running: true, taskIds: new Set(), toolUseIds: new Set(['tu_a2']) });
assert.equal(map.main.model, 'claude-main');
assert.equal(map.main.contextTokens, 2010, 'the session context is its latest reading');
assert.deepEqual(map.tasks.map((x) => [x.id, x.type, x.status, x.hasOutput, x.name]),
  [['b1', 'shell', 'completed', true, 'Build the project']], 'one shell job, ended by its notification');
assert.equal(map.tasks[0].endedAt - map.tasks[0].startedAt, 29000, 'its runtime runs from the call to the notification');
const byId = Object.fromEntries(map.agents.map((a) => [a.id, a]));
assert.equal(byId.a1.parentId, 'main');
assert.equal(byId.a1.status, 'completed');
assert.equal(byId.a1.model, 'claude-sub');
assert.equal(byId.a1.contextTokens, 7010);
assert.equal(byId.a1.endedAt - byId.a1.startedAt, 17000, 'a foreground agent ends when its result comes back');
assert.equal(byId.a2.parentId, 'a1', 'an agent an agent spawned hangs under it');
assert.equal(byId.a2.status, 'running');
assert.equal(byId.a2.background, true, 'an Agent call runs in the background unless it says false');
assert.equal(byId.a2.stoppable, true, 'the tracker holds it, so it can be stopped');
assert.equal(byId.a1.stoppable, false, 'a finished agent cannot');

map = readAgentMap(where, { running: false, taskIds: new Set() });
assert.equal(map.agents.find((a) => a.id === 'a2').status, 'stopped', 'no live run: unfinished work is not running');
map = readAgentMap(where, { running: true, taskIds: new Set(), toolUseIds: new Set() });
assert.equal(map.agents.find((a) => a.id === 'a2').status, 'stopped',
  'the run is up but its tracker lost the background agent: stopped, not running forever');

const tail = readTaskOutput(where, 'b1', false);
assert.equal(tail.truncated, true);
assert.ok(tail.text.endsWith('build finished\n'));
assert.equal(readTaskOutput(where, 'b1', true).truncated, false, 'the full output is read whole');
assert.equal(readTaskOutput(where, 'nope', false), null, 'only a file the transcript named is read');

const act = readAgentActivity(where, 'a1');
assert.deepEqual(act.activity.map((e) => e.kind === 'tool' ? `${e.name}:${e.summary}` : 'text'),
  ['text', 'Read:/repo/x.ts', 'Agent:Check the tests']);
assert.equal(act.result, 'The answer the agent gave', "the agent's answer comes from its parent");
assert.equal(readAgentActivity(where, '../etc'), null, 'an agent id cannot climb out');

// The transcript grows: only the new lines are read, and a running job shows.
fs.appendFileSync(transcript,
  assistant(40, 'claude-main', [{ type: 'tool_use', id: 'tu_watch', name: 'Bash',
    input: { command: 'npm run watch', run_in_background: true } }], usage(3000))
  + result(41, 'tu_watch', 'Command running in background with ID: b2. Output is being written to: /tmp/none',
    { toolUseResult: { backgroundTaskId: 'b2' } }));
map = readAgentMap(where, { running: false, taskIds: new Set(['b2']) });
assert.deepEqual(map.tasks.map((x) => [x.id, x.status, x.name]),
  [['b1', 'completed', 'Build the project'], ['b2', 'running', 'npm run watch']], 'the live tracker marks a job running');
assert.equal(map.main.contextTokens, 3010);
// claudecodeui#1656: the session's run is up, but the job's end never reached the
// transcript and the tracker no longer holds it. It must not read as running.
map = readAgentMap(where, { running: true, taskIds: new Set() });
assert.equal(map.tasks.find((x) => x.id === 'b2').status, 'stopped', 'a job the tracker dropped is not running');
assert.equal(map.tasks.find((x) => x.id === 'b2').stoppable, false, 'and offers no Stop');
assert.deepEqual(readTaskOutput(where, 'b2', false), { text: '', size: 0, truncated: false, missing: true });

// A Monitor names its task `taskId`, not `backgroundTaskId`, and carries its own
// deadline. Missing it left a session waiting on a Monitor with no pill at all.
fs.appendFileSync(transcript,
  assistant(50, 'claude-main', [{ type: 'tool_use', id: 'tu_mon', name: 'Monitor',
    input: { description: 'CI checks', timeout_ms: 1800000, command: 'gh pr checks' } }], usage(3100))
  + result(51, 'tu_mon', 'Monitor started (task m1, expires in 30m unless the source ends first)',
    { toolUseResult: { taskId: 'm1', timeoutMs: 1800000, persistent: false } }));
const until = Date.parse(t(52)) + 20 * 60000;
map = readAgentMap(where, { running: true, taskIds: new Set(['m1', 'x9']), hold: { since: Date.parse(t(52)), until },
  tasks: [{ taskId: 'm1', taskType: 'monitor', description: 'CI checks', toolUseId: 'tu_mon' },
    { taskId: 'x9', taskType: 'local_workflow', description: 'Work no transcript line names', startedAt: 7 },
    { taskId: 'a9', taskType: 'local_agent', description: 'an agent' }] }, Date.parse(t(53)));
const mon = map.tasks.find((x) => x.id === 'm1');
assert.deepEqual([mon.type, mon.status, mon.name], ['monitor', 'running', 'CI checks'], 'a Monitor is a job');
assert.equal(mon.expiresAt - mon.startedAt, 1800000, 'and says when it expires');
assert.deepEqual(map.tasks.filter((x) => x.id === 'x9').map((x) => [x.type, x.status, x.name, x.stoppable]),
  [['workflow', 'running', 'Work no transcript line names', true]], 'whatever the tracker holds is listed, even unparsed');
assert.ok(!map.tasks.some((x) => x.id === 'a9'), 'an agent task is drawn as an agent, not as a job');
assert.deepEqual(map.hold, { since: Date.parse(t(52)), until }, 'the hold the process is under');
assert.equal(readAgentMap(where, { running: false, hold: { since: 1, until } }, Date.parse(t(53))).hold, null, 'no run, no hold');
assert.equal(readAgentMap(where, { running: true, hold: { since: 1, until } }, until + 1).hold, null, 'a hold past its end is over');
const persistent = path.join(root, 'p.jsonl');
fs.writeFileSync(persistent, assistant(1, 'm', [{ type: 'tool_use', id: 'tu_p', name: 'Monitor', input: { description: 'forever', persistent: true } }])
  + result(2, 'tu_p', 'Monitor started', { toolUseResult: { taskId: 'p1', timeoutMs: 3600000, persistent: true } }));
assert.equal(readAgentMap({ transcript: persistent, subagentDir: root }, { running: true, taskIds: new Set(['p1']) }).tasks[0].expiresAt, null,
  'a persistent Monitor has no expiry');

// A foreground call the turn is blocked in: a steer is read only when it returns,
// so the map names it. Background calls and finished ones never count.
assert.equal(map.main.waitingOn, null, 'nothing blocks while the process is held: the turn is over');
const blocked = path.join(root, 'blocked.jsonl');
fs.writeFileSync(blocked,
  assistant(1, 'm', [{ type: 'tool_use', id: 'tu_bg', name: 'Bash', input: { command: 'make', run_in_background: true } }])
  + assistant(2, 'm', [{ type: 'tool_use', id: 'tu_ag', name: 'Agent', input: { description: 'bg agent' } }])
  + assistant(3, 'm', [{ type: 'tool_use', id: 'tu_done', name: 'Read', input: { file_path: '/x' } }])
  + result(4, 'tu_done', 'text')
  + assistant(5, 'm', [{ type: 'tool_use', id: 'tu_wait', name: 'Bash', input: { command: 'wait-for-ci', description: 'Wait for CI', timeout: 600000 } }]));
const bw = { transcript: blocked, subagentDir: root };
assert.deepEqual(readAgentMap(bw, { running: true }).main.waitingOn, { name: 'Bash', label: 'Wait for CI', since: Date.parse(t(5)) },
  'the turn waits on its foreground Bash');
assert.equal(readAgentMap(bw, { running: false }).main.waitingOn, null, 'no run, nothing blocks');
fs.appendFileSync(blocked, result(9, 'tu_wait', 'ci passed'));
assert.equal(readAgentMap(bw, { running: true }).main.waitingOn, null, 'once it returns, nothing blocks');
assert.equal(readAgentMap(bw, { running: true }).main.interruptible, true, 'a running turn can still be interrupted for a steer');
assert.equal(readAgentMap(bw, { running: false }).main.interruptible, false, 'no run, nothing to interrupt');
assert.equal(map.main.interruptible, false, 'a held process has no turn to interrupt');

// The interrupt route: sent to the live key while a turn runs, refused when none does.
const { createKitAgentsRoutes } = await import(`${pkg}/dist-server/server/kit-agents.js`);
const express = (await import(`${pkg}/node_modules/express/index.js`)).default;
fs.appendFileSync(blocked, assistant(10, 'm', [{ type: 'tool_use', id: 'tu_wait2', name: 'Bash', input: { command: 'sleep-ish' } }]));
let blocking = true;
const sent = [];
const app = express();
app.use(createKitAgentsRoutes({
  locate: () => bw,
  liveOf: () => ({ running: blocking, keys: new Set(['k1']) }),
  stopTask: async () => false,
  interruptTurn: async (keys) => { sent.push([...keys]); return true; },
}));
const server = app.listen(0);
const port = server.address().port;
const post = (p) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST' }).then((r) => r.status);
assert.equal(await post('/s1/interrupt'), 200, 'a blocked turn is interrupted');
assert.deepEqual(sent, [['k1']], "through the runtime, with the session's live keys");
fs.appendFileSync(blocked, result(11, 'tu_wait2', 'done'));
assert.equal(await post('/s1/interrupt'), 200, 'a running turn in no call is interrupted too: the steer runs now, not at the next call');
blocking = false;
assert.equal(await post('/s1/interrupt'), 409, 'no turn runs: nothing to interrupt');
assert.equal(sent.length, 2);
server.close();

// Send now: a queued message goes into a process held for its background work,
// which upstream's queue holds back until that work ends. Refused otherwise.
let liveQ = { running: true, keys: new Set(['k1']), hold: { since: Date.now() - 1000, until: Date.now() + 60_000 } };
const queued = [];
const stops = [];
let queueAnswer = { status: 202, body: { sent: true } };
const qApp = express();
qApp.use(createKitAgentsRoutes({
  locate: () => bw,
  liveOf: () => liveQ,
  stopTask: async () => false,
  interruptTurn: async () => false,
  sendQueued: async (id, where, how) => { queued.push(id); stops.push(how?.stop); return queueAnswer; },
}));
const qServer = qApp.listen(0);
const qPost = (p) => fetch(`http://127.0.0.1:${qServer.address().port}${p}`, { method: 'POST' }).then((r) => r.status);
assert.equal(await qPost('/s1/send-queued'), 202, 'a held session sends its queued message now');
assert.deepEqual(queued, ['s1'], 'for that session');
assert.deepEqual(stops, [false], 'a plain Send now never stops the work');
assert.equal(await qPost('/s1/send-queued?stop=1'), 202, "the card's stopping send for a message with files");
assert.deepEqual(stops, [false, true], 'reaches the sender as an explicit stop');
queued.pop();
queueAnswer = { status: 404, body: { error: 'nothing is queued' } };
assert.equal(await qPost('/s1/send-queued'), 404, 'what the sender says goes back to the page');
liveQ = { running: true, keys: new Set(['k1']), hold: null };
assert.equal(await qPost('/s1/send-queued'), 409, 'a running turn sends its queue itself when it ends');
liveQ = { running: false, keys: new Set(), hold: null };
assert.equal(await qPost('/s1/send-queued'), 409, 'nothing live: the queue is already free to go');
assert.equal(queued.length, 2, 'refusals never reach the sender');
qServer.close();

// The session's folder: kept by the kit, set through the route, refused unless it is a real directory.
const { readSessionCwd, sessionMover } = await import(`${pkg}/dist-server/server/kit-agents.js`);
const row = { session_id: 'app1', provider: 'claude', provider_session_id: 'claude1', project_path: '/r', jsonl_path: transcript };
const moved = [];
let live = { running: false, keys: new Set(['app1']), hold: null, startedAt: null };
const cwdApp = express();
let shown = row;
cwdApp.use(createKitAgentsRoutes({
  locate: () => ({ ...bw, row: shown }),
  liveOf: () => live,
  stopTask: async () => false,
  interruptTurn: async () => false,
  moveSession: async (r, folder) => { moved.push([r.session_id, folder]); },
  worktreesOf: () => [{ path: '/r', branch: 'main', label: 'main' }, { path: '/r-wt', branch: 'feat', label: 'r-wt' }],
}));
const cwdServer = cwdApp.listen(0);
const at = (p, init) => fetch(`http://127.0.0.1:${cwdServer.address().port}${p}`, init)
  .then(async (r) => ({ status: r.status, body: await r.json() }));
const put = (folder) => at('/app1/cwd', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder }) });
let got = await at('/app1/cwd');
assert.equal(got.status, 200);
assert.equal(got.body.folder, '/r', 'no choice yet: the folder the row records');
assert.equal(got.body.pending, false);
assert.equal(got.body.worktrees.length, 2);
const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(root, 'elsewhere-')));
got = await put(elsewhere + '/');
assert.equal(got.status, 200);
assert.equal(got.body.folder, elsewhere, 'stored normalized: a trailing slash is not a second folder');
assert.equal(got.body.sameRepo, false, 'not one of the worktrees');
assert.equal(got.body.pending, false, 'no process alive: the next turn starts there');
assert.equal(readSessionCwd('claude1'), elsewhere, 'keyed by the Claude session id');
assert.deepEqual(moved, [['app1', elsewhere]], 'the row moves with it');
assert.equal((await at('/app1/cwd')).body.folder, elsewhere, 'read back');
assert.equal((await at('/app1/cwd')).body.exists, true);
fs.writeFileSync(path.join(root, 'a-file'), 'x');
for (const bad of ['relative/dir', path.join(root, 'missing'), path.join(root, 'a-file'), '']) {
  assert.equal((await put(bad)).status, 400, `refused: ${JSON.stringify(bad)}`);
}
assert.equal(moved.length, 1, 'a refused folder moves nothing');
got = await put(`${root}/../${path.basename(root)}/${path.basename(elsewhere)}`);
assert.equal(got.body.folder, elsewhere, '".." is resolved');
const link = path.join(root, 'link-to-elsewhere');
fs.symlinkSync(elsewhere, link);
assert.equal((await put(link)).body.folder, elsewhere, 'a symlink is the folder it points to, not a second one');

// Pending: a process alive since before the move keeps its folder; the next one starts in the new one.
live = { ...live, running: true, hold: { since: Date.now() - 1000, until: Date.now() + 60000 }, startedAt: Date.now() - 2000 };
got = await put('/tmp');
assert.equal(got.body.pending, true, 'a held process started before the move keeps its folder for now');
assert.equal((await at('/app1/cwd')).body.pending, true, 'and a reload still says so');
live = { ...live, hold: null, startedAt: Date.now() + 1000 };
assert.equal((await at('/app1/cwd')).body.pending, false, 'a process started after the move runs in the new folder');
live = { ...live, running: false, startedAt: null };
assert.equal((await at('/app1/cwd')).body.pending, false, 'no process, nothing pending');
await put(elsewhere);

fs.rmSync(elsewhere, { recursive: true });
assert.equal((await at('/app1/cwd')).body.exists, false, 'a folder deleted since is reported missing');
shown = { ...row, provider: 'codex' };
assert.equal((await at('/app1/cwd')).status, 404, 'only Claude sessions: no other synchronizer keeps the choice');
assert.equal((await put('/tmp')).status, 400);
shown = row;
fs.writeFileSync(process.env.KIT_SESSION_CWD_FILE, '{');
assert.equal(readSessionCwd('claude1'), null, 'a corrupt map is no choice');
cwdServer.close();

// The row move, against the real sessions table: the project changes, nothing else does.
process.env.DATABASE_PATH = path.join(root, 'auth.db');
const db = await import(`${pkg}/dist-server/server/modules/database/index.js`);
await db.initializeDatabase?.();
db.sessionsDb.createSession('claude9', 'claude', '/old', null, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', transcript);
const appId = db.sessionsDb.getSessionByProviderSessionId('claude9').session_id;
db.sessionsDb.updateSessionIsArchived(appId, 1);
const before = db.sessionsDb.getSessionById(appId);
const announced = [];
await sessionMover(db.sessionsDb, async (id) => announced.push(id))(before, '/new');
const after = db.sessionsDb.getSessionById(appId);
assert.equal(after.project_path, '/new', 'the row is filed under the new folder');
assert.equal(after.isArchived, before.isArchived, 'an archived session stays archived');
assert.equal(after.updated_at, before.updated_at, 'and keeps its place in the list');
assert.deepEqual(announced, [appId], 'the move is broadcast for the row');

// The worktree list, from a real repository with one extra worktree.
const { worktreesOf } = await import(`${pkg}/dist-server/server/kit-agents.js`);
const { execFileSync } = await import('node:child_process');
const repo = fs.mkdtempSync(path.join(root, 'repo-'));
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
git('init', '-q', '-b', 'trunk');
git('-c', 'user.name=k', '-c', 'user.email=k@k', 'commit', '-q', '--allow-empty', '-m', 'x');
git('worktree', 'add', '-q', '-b', 'feat', path.join(root, 'repo-feat'));
assert.deepEqual(worktreesOf(path.join(root, 'repo-feat')).map((w) => [w.label, w.branch]),
  [['main', 'trunk'], ['repo-feat', 'feat']], 'main first, from any of its worktrees');
assert.deepEqual(worktreesOf(root), [], 'outside git: none');
console.log('agent map: all checks passed');
