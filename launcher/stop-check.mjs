// Checks patches 4 and 32 and patch 2 item (33): Stop stops the turn and everything the session
// runs, held process included, and the page offers it while only background work runs.
//
//   node launcher/stop-check.mjs <package dir>
//
// Lifts the patched abortClaudeSDKSession out of the Claude runtime, the patched
// handleChatAbort out of the chat websocket service, and the two Stop gates out of the
// bundle index.html serves, and runs them on stubs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const mod = (rel) => fs.readFileSync(path.join(pkg, 'dist-server/server/modules', rel), 'utf8');
const lift = (src, name) => {
  const start = src.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `${name} is in the module`);
  const end = src.indexOf('\n}\n', start);
  return src.slice(start, end + 2);
};

// The runtime's abort: every outstanding task is asked to stop before the
// interrupt, and the process is closed after it, even when the interrupt answers.
const abortSrc = lift(mod('providers/list/claude/claude-runtime.provider.js'), 'abortClaudeSDKSession');
const make = new Function('getSession', 'abortedSessionIds', 'backgroundWork', 'removeSession', 'console',
  `${abortSrc};return abortClaudeSDKSession`);
const calls = [];
const instance = {
  stopTask: async (id) => { calls.push(`stop ${id}`); },
  interrupt: async () => { calls.push('interrupt'); },
  close: () => { calls.push('close'); },
};
const session = { instance, releaseInput: () => calls.push('release') };
const abort = make((id) => (id === 's1' ? session : null), new Set(),
  { outstanding: () => [{ taskId: 'a1' }, { taskId: 'b2' }] }, () => calls.push('remove'),
  { log() {}, warn() {}, error() {} });
assert.equal(await abort('s1'), true, 'the abort reports success');
assert.deepEqual(calls.slice(0, 2), ['stop a1', 'stop b2'], 'every background task is asked to stop, before the interrupt');
assert.ok(calls.indexOf('interrupt') > 1, 'then the turn is interrupted');
assert.ok(calls.includes('close'), 'and the process is closed, so nothing it ran survives the Stop');
assert.ok(calls.indexOf('close') > calls.indexOf('interrupt'), 'after the interrupt has been answered');
assert.equal(await abort('nope'), false, 'a session with no process is not aborted');

// The websocket's abort: a held process (turn over, work running) is stopped too.
const chatSrc = lift(mod('websocket/services/chat-websocket.service.js'), 'handleChatAbort');
const handler = (run, background, live = true) => {
  const out = { aborted: [], errors: [], completed: [] };
  const fn = new Function('readRequiredSessionId', 'sendProtocolError', 'chatRunRegistry', 'sessionsDb',
    `${chatSrc};return handleChatAbort`)(
    (d) => d.sessionId,
    (ws, code) => out.errors.push(code),
    { getRun: () => run, completeRunIfCurrent: (r) => out.completed.push(r) },
    { getSessionById: () => ({ provider: 'claude' }) });
  const deps = { runtime: { abort: async (p, id) => { out.aborted.push([p, id]); return live; }, hasBackgroundWork: () => background } };
  return { run: () => fn({}, { sessionId: 's1' }, deps), out };
};
let h = handler({ status: 'running', provider: 'claude' }, false);
await h.run();
assert.deepEqual([h.out.aborted, h.out.completed.length], [[['claude', 's1']], 1], 'a running turn is aborted and completed, as upstream does');
h = handler({ status: 'completed', provider: 'claude' }, true);
await h.run();
assert.deepEqual([h.out.aborted, h.out.errors], [[['claude', 's1']], []], 'a held process with work running is stopped, not refused');
h = handler(null, true);
await h.run();
assert.deepEqual(h.out.aborted, [['claude', 's1']], 'even when the run has left the registry: the provider comes from the session');
h = handler({ status: 'completed', provider: 'claude' }, false);
await h.run();
assert.deepEqual([h.out.aborted, h.out.errors], [[['claude', 's1']], []],
  'a turn the CLI started itself, to relay a finished task, is stopped though its run is over and no work is left');
h = handler({ status: 'completed', provider: 'claude' }, false, false);
await h.run();
assert.deepEqual(h.out.errors, ['NO_ACTIVE_RUN'], 'no process to stop: refused, as upstream does');

// Steer: with no running run, the message goes the way a send does, into the held
// CLI, rather than being refused while that CLI works on.
const steerSrc = lift(mod('websocket/services/chat-websocket.service.js'), 'handleChatSteer');
const steerer = (run, attachments = []) => {
  const out = { steered: [], sent: 0, errors: [], json: [] };
  const fn = new Function('resolveSendTarget', 'UUID_PATTERN', 'randomUUID', 'readVerifiedAttachments',
    'sendProtocolError', 'chatRunRegistry', 'isImageAttachmentDescriptor', 'sendJson',
    `${steerSrc};return handleChatSteer`)(
    () => ({ sessionId: 's1', provider: 'claude' }), /^m$/, () => 'm', () => attachments,
    (ws, code) => out.errors.push(code), { getRun: () => run }, () => false, (ws, frame) => out.json.push(frame.kind));
  const deps = { runtime: { steer: async () => { out.steered.push(1); return true; } } };
  return { run: () => fn({}, { sessionId: 's1', content: 'go left', messageId: 'm' }, deps, async () => { out.sent += 1; }), out };
};
let st = steerer({ status: 'running' });
await st.run();
assert.deepEqual([st.out.steered.length, st.out.sent, st.out.errors], [1, 0, []], 'a running turn is steered, as upstream does');
st = steerer({ status: 'completed' });
await st.run();
assert.deepEqual([st.out.steered.length, st.out.sent, st.out.errors, st.out.json], [0, 1, [], ['chat_steer_accepted']],
  'no running run: the steer is sent, and the page is told it went');
st = steerer(null, [{ path: 'x.png' }]);
await st.run();
assert.deepEqual([st.out.sent, st.out.errors], [0, ['STEER_UNAVAILABLE']], 'with attachments it is refused: a send would start a new run and end the held one');

// The running-sessions list: a busy CLI with no running run is upstream's
// "Running in the Claude CLI", not interruptible -- right for a terminal's CLI,
// wrong for one CloudCLI started, which its Stop reaches. Its own children are
// told apart by their parent pid.
const sessSrc = fs.readFileSync(path.join(pkg, 'dist-server/server/modules/providers/services/sessions.service.js'), 'utf8');
const ownStart = sessSrc.indexOf('function kitOwnChild(');
assert.ok(ownStart >= 0, 'the sessions service tells its own CLIs apart');
const ownChild = new Function('fs', `${sessSrc.slice(ownStart, sessSrc.indexOf('\n}\n', ownStart) + 2)};return kitOwnChild`)(fs);
const { spawn } = await import('node:child_process');
const child = spawn('sleep', ['5']);
assert.equal(ownChild(child.pid), true, 'a CLI this server started is its own');
assert.equal(ownChild(1), false, 'any other process is not');
assert.equal(ownChild(undefined), false, 'nor is an entry with no pid');
child.kill();
assert.match(sessSrc, /canInterrupt: kitOwnChild\(live\.pid\)/, 'the busy CLI entry is interruptible when it is its own');
assert.match(fs.readFileSync(path.join(pkg, 'dist-server/server/modules/providers/services/claude-cli-liveness.service.js'), 'utf8'),
  /return \{ providerSessionId, startedAt, pid \};/, 'the liveness entry carries its pid');

// The page: the abort callback and Esc follow canAbortSession, and the activity tab draws
// its Stop button on its own condition. Both must hold while only background work runs.
const html = fs.readFileSync(path.join(pkg, 'dist/index.html'), 'utf8');
const served = html.match(/src="\/?(assets\/[^"?]+\.js)/g).map((m) => m.replace(/^src="\/?/, ''));
const bundle = served.map((f) => fs.readFileSync(path.join(pkg, 'dist', f), 'utf8')).find((b) => b.includes('claudeStatus.stop'));
assert.ok(bundle, 'the served bundle has the activity tab');
const gate = bundle.match(/([\w$]+)=([\w$]+)!==null&&!\2\.background,([\w$]+)=([^,;]+),/);
assert.ok(gate, 'canAbortSession is found');
assert.ok(gate[4].includes('_kitStopHeld'), 'canAbortSession carries the kit edit');
const canAbort = new Function(gate[2], `const ${gate[1]}=${gate[2]}!==null&&!${gate[2]}.background;return ${gate[4]}`);
assert.ok(canAbort({ background: true, canInterrupt: false }), 'a session with only background work can be stopped');
assert.ok(canAbort({ canInterrupt: true }), 'a running turn can be stopped, as upstream allows');
assert.ok(!canAbort({ canInterrupt: false }), 'a turn that says it cannot be interrupted still cannot');
assert.ok(!canAbort(null), 'nothing running: nothing to stop');
const tab = bundle.match(/,([^,]{1,80})&&([\w$]+)&&[\w$]+\.jsxs\("button",\{type:"button",onClick:\2,className:[^}]{0,200}\}?[^]{0,120}claudeStatus\.stop/);
assert.ok(tab, 'the activity tab\'s Stop button is found');
assert.ok(tab[1].includes('_kitStopHeld'), 'the Stop button carries the kit edit');
const act = tab[1].match(/([\w$]+)\.canInterrupt/)[1];
const shows = new Function(act, `return ${tab[1]}`);
assert.ok(shows({ background: true, canInterrupt: false }), 'the Background work tab draws Stop');
assert.ok(shows({ canInterrupt: true }), 'a running turn\'s tab draws Stop, as upstream does');
assert.ok(!shows({ canInterrupt: false }), 'a turn that cannot be interrupted draws none');

console.log('stop: all checks passed');
