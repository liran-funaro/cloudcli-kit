// Checks the saved-mode patch: a run starts in the session's saved permission mode.
//
//   node launcher/saved-mode-check.mjs <package dir>
//
// Lifts the block out of the installed chat websocket service and runs it with a
// stubbed saved mode: a send carrying a stale mode runs in the saved one.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const src = fs.readFileSync(`${pkg}/dist-server/server/modules/websocket/services/chat-websocket.service.js`, 'utf8');
const block = src.match(/\/\/ KIT: the saved mode wins[\s\S]*?\/\/ KIT: end saved mode\n/);
assert.ok(block, 'the saved-mode block is in the installed service');
const run = new Function('data', 'sessionId', 'providerModelsService', 'console',
  `${block[0].replace('const clientOptions', 'let clientOptions')}; return clientOptions;`);

const warned = [];
const quiet = { warn: (line) => warned.push(line) };
const saved = (mode) => ({ readSessionPermissionMode: () => mode });

const stale = { options: { permissionMode: 'default', model: 'opus' } };
assert.equal(run(stale, 's1', saved('auto'), quiet).permissionMode, 'auto',
  'a send carrying a stale mode runs in the saved one');
assert.match(warned.at(-1) ?? '', /s1 sent default; runs in its saved auto/, 'and says so in the log');
assert.equal(stale.options.permissionMode, 'default', "the client's payload itself is not rewritten");
assert.equal(run(stale, 's1', saved('auto'), quiet).model, 'opus', 'the rest of the options pass through');
assert.equal(run({ options: { permissionMode: 'plan' } }, 's2', saved(null), quiet).permissionMode, 'plan',
  'a session with no saved mode runs in the one sent');
const count = warned.length;
assert.equal(run({ options: { permissionMode: 'auto' } }, 's3', saved('auto'), quiet).permissionMode, 'auto',
  'a matching mode is left alone');
assert.equal(warned.length, count, 'without a log line');
assert.deepEqual(run({}, 's4', saved('auto'), quiet), {}, 'a send with no options gets none');
const broken = { readSessionPermissionMode: () => { throw new Error('db'); } };
assert.equal(run(stale, 's5', broken, quiet).permissionMode, 'default', 'a lookup that fails leaves the send as sent');
console.log('saved mode: all checks passed');
