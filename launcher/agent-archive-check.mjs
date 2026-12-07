// Checks patch 29: an Agent API key archives and restores a session, and an unknown session or a bad body is refused.
//
//   node launcher/agent-archive-check.mjs <package dir>
//
// Runs the patched route out of the installed agent.routes.js, with the router,
// the API-key middleware, the session lookup and sessionsService stubbed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const src = fs.readFileSync(path.join(pkg, 'dist-server/server/modules/agent/agent.routes.js'), 'utf8');
assert.match(src, /^import \{ sessionsService \} from '\.\.\/providers\/index\.js';$/m, 'the route brings its sessionsService import');
assert.match(src, /KIT: auto for the Agent API \(patch 28\)/, 'patch 28 is still applied beside it');
const m = src.match(/ {4}\/\/ KIT: archive a session through the Agent API \(patch 29\)\n {4}router\.post\('\/sessions\/:sessionId\/archive'[\s\S]*?\n {4}\}\);\n/);
assert.ok(m, 'the route is found');

const rows = { a1: { session_id: 'a1' } };
const byProvider = { p1: { session_id: 'a1' } };
const calls = [];
const sessionsService = {
  deleteOrArchiveSessionById: async (id, options) => { calls.push(['archive', id, options]); return { sessionId: id, action: 'archived' }; },
  restoreSessionById: (id) => { calls.push(['restore', id]); return { sessionId: id, isArchived: false }; },
};
const sessionGateway = { getSessionById: (id) => rows[id] ?? null, getSessionByProviderSessionId: (id) => byProvider[id] ?? null };
const auth = Symbol('validateExternalApiKey');
let route;
const router = { post: (p, mw, handler) => { route = { p, mw, handler }; } };
new Function('router', 'validateExternalApiKey', 'sessionGateway', 'sessionsService', m[0])(router, auth, sessionGateway, sessionsService);
assert.equal(route.p, '/sessions/:sessionId/archive', 'mounted at /api/agent/sessions/:sessionId/archive');
assert.equal(route.mw, auth, 'behind the Agent API key');

const call = async (sessionId, body) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await route.handler({ params: { sessionId }, body }, res);
  return [res.code, res.body];
};

assert.deepEqual(await call('a1', { archived: true }), [200, { sessionId: 'a1', archived: true }], 'archived: true archives the session');
assert.deepEqual(calls.pop(), ['archive', 'a1', undefined], 'through upstream archive, never its force delete');
assert.deepEqual(await call('p1', { archived: false }), [200, { sessionId: 'a1', archived: false }], 'a provider session id is found too, and archived: false restores');
assert.deepEqual(calls.pop(), ['restore', 'a1'], 'through restoreSessionById');
const [code, body] = await call('nope', { archived: true });
assert.deepEqual([code, body.code], [404, 'SESSION_NOT_FOUND'], 'an unknown session is a 404 that names itself, unlike a missing route');
for (const bad of [undefined, {}, { archived: 'true' }, { archived: 1 }]) {
  assert.equal((await call('a1', bad))[0], 400, `a bad body is a 400: ${JSON.stringify(bad)}`);
}
assert.equal(calls.length, 0, 'a refused request touches nothing');
sessionsService.restoreSessionById = () => { throw Object.assign(new Error('gone'), { statusCode: 404, code: 'SESSION_NOT_FOUND' }); };
assert.deepEqual(await call('a1', { archived: false }), [404, { error: 'gone', code: 'SESSION_NOT_FOUND' }], "the service's own error keeps its status");
console.log('agent archive: all checks passed');
