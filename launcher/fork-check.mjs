// Checks patch 33: a fork finds the transcript wherever it lives, not only under the session's folder.
//
//   node launcher/fork-check.mjs <package dir>
//
// Lifts ClaudeForkProvider out of the installed module, with the SDK's forkSession
// and the file check stubbed, and forks a session whose row names another folder
// than the one its transcript sits in -- a session the folder chip moved.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const src = fs.readFileSync(path.join(pkg,
  'dist-server/server/modules/providers/list/claude/claude-fork.provider.js'), 'utf8');
const body = src.replace(/^import .*$/gm, '').replace(/^export /m, '').replace(/\/\/# sourceMappingURL.*$/m, '');
const calls = [];
const Provider = new Function('stat', 'path', 'forkClaudeSession', 'AppError', `${body};return ClaudeForkProvider`)(
  async () => ({}), path,
  async (id, options) => { calls.push([id, options]); return { sessionId: 'new-id' }; },
  class extends Error {});
const out = await new Provider().forkSession({
  providerSessionId: 'old-id', projectPath: '/w/moved-to', upToAnchorId: 'a1', title: 't',
  jsonlPath: '/h/.claude/projects/-w-first-home/old-id.jsonl',
});
assert.equal(calls[0][0], 'old-id', 'the session is forked by its own id');
assert.equal(calls[0][1].dir, undefined, 'no folder narrows the search, so a moved session\'s transcript is found');
assert.deepEqual([calls[0][1].upToMessageId, calls[0][1].title], ['a1', 't'], 'the fork point and title pass through');
assert.equal(out.jsonlPath, '/h/.claude/projects/-w-first-home/new-id.jsonl', 'the fork lands beside the transcript it copies');

console.log('fork: all checks passed');
