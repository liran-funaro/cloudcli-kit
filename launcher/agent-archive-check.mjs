// Checks patch 29: an Agent API key archives, restores, moves and removes a session, as the folder chip and the sidebar's Delete do, and an unknown session or a bad request is refused.
//
//   node launcher/agent-archive-check.mjs <package dir>
//
// Runs the patched routes out of the installed agent.routes.js, with the router,
// the API-key middleware, the session lookup, sessionsService and the database
// stubbed. The move runs the installed kit-agents.js against a temp cwd map, and
// the remove is held to what the served bundle's Delete sends.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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
const router = { post: (p, mw, handler) => { route = { p, mw, handler }; }, delete: (p, mw, handler) => { route = { p, mw, handler }; } };
new Function('router', 'validateExternalApiKey', 'sessionGateway', 'sessionsService', m[0])(router, auth, sessionGateway, sessionsService);
assert.equal(route.p, '/sessions/:sessionId/archive', 'mounted at /api/agent/sessions/:sessionId/archive');
assert.equal(route.mw, auth, 'behind the Agent API key');

const callOn = (r) => async (sessionId, body) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await r.handler({ params: { sessionId }, body }, res);
  return [res.code, res.body];
};
const call = callOn(route);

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

// The move: the folder chip's, through the installed kit-agents.js (its cwd map pointed at a temp file).
const lift = (what) => {
  const r = src.match(new RegExp(` {4}// KIT: ${what} a session through the Agent API \\(patch 29\\)\n[\\s\\S]*?\n {4}\\}\\);\n`));
  assert.ok(r, `the ${what} route is found`);
  return r[0];
};
const routesDir = path.join(pkg, 'dist-server/server/modules/agent');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-archive-check-'));
try {
  process.env.KIT_SESSION_CWD_FILE = path.join(tmp, 'session-cwd.json');
  const kitFile = path.resolve(routesDir, '../../kit-agents.js');
  assert.ok(fs.existsSync(kitFile), 'kit-agents.js is installed where the route imports it from');
  const kit = await import(pathToFileURL(kitFile));
  const db = [];
  const broadcasts = [];
  const sessionsDb = { createSession: (...a) => db.push(a) };
  const modules = {
    '../../kit-agents.js': kit,
    'node:fs': fs,
    '../database/index.js': { sessionsDb },
    '../websocket/services/session-upsert-broadcast.service.js': { broadcastSessionUpserted: async (id) => broadcasts.push(id) },
  };
  const cwdSrc = lift('move');
  for (const spec of cwdSrc.match(/import\('([^']+)'\)/g).map((x) => x.slice(8, -2))) {
    assert.ok(spec in modules, `the move imports only what the check stubs: ${spec}`);
    if (spec.startsWith('.')) assert.ok(fs.existsSync(path.resolve(routesDir, spec)), `${spec} exists beside agent.routes.js`);
  }
  let kitImport = async (spec) => modules[spec];
  const moveRow = { session_id: 'a1', provider: 'claude', provider_session_id: 'p1', created_at: 'c', updated_at: 'u', jsonl_path: '/t.jsonl' };
  rows.a1 = moveRow;
  byProvider.p1 = moveRow;
  rows.x1 = { ...moveRow, session_id: 'x1', provider: 'codex' };
  new Function('router', 'validateExternalApiKey', 'sessionGateway', 'path', 'kitImport', cwdSrc.replace(/\bimport\(/g, 'kitImport('))(
    router, auth, sessionGateway, path, (spec) => kitImport(spec));
  assert.deepEqual([route.p, route.mw], ['/sessions/:sessionId/cwd', auth], 'mounted at POST /api/agent/sessions/:sessionId/cwd, behind the Agent API key');
  const move = callOn(route);
  const real = path.join(tmp, 'clone');
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(tmp, 'link'));
  fs.writeFileSync(path.join(tmp, 'file'), '');
  assert.deepEqual(await move('p1', { folder: path.join(tmp, 'link') }), [200, { sessionId: 'a1', folder: real }], 'a provider session id moves, to the real path');
  assert.deepEqual(kit.readSessionCwd('p1'), real, "through kit-agents.js's writeSessionCwd, keyed by the Claude session id");
  assert.deepEqual(db, [['p1', 'claude', real, null, 'c', 'u', '/t.jsonl']], "and its sessionMover: the row moves with its own timestamps");
  assert.deepEqual(broadcasts, ['a1'], 'and the sidebar is told');
  for (const folder of [path.join(tmp, 'none'), path.join(tmp, 'file'), 'clone', undefined]) {
    const [c, b] = await move('a1', { folder });
    assert.deepEqual([c, b.error], [400, `not an existing folder: ${folder}`], `a folder that is not an existing absolute directory is refused: ${folder}`);
  }
  assert.deepEqual(await move('x1', { folder: real }), [400, { error: 'only Claude sessions can change folder' }], 'a non-Claude session is refused');
  assert.equal((await move('nope', { folder: real }))[1].code, 'SESSION_NOT_FOUND', 'an unknown session is a 404 that names itself');
  assert.deepEqual([db.length, broadcasts.length], [1, 1], 'a refused move touches nothing');
  kitImport = async (spec) => (spec === '../../kit-agents.js' ? Promise.reject(new Error('Cannot find module')) : modules[spec]);
  assert.equal((await move('a1', { folder: real }))[0], 501, 'without kit-agents.js the route answers 501, so the plugin can say so');

  // The remove: what the sidebar's Delete does.
  const bundle = fs.readFileSync(path.join(pkg, 'dist', fs.readFileSync(path.join(pkg, 'dist/index.html'), 'utf8').match(/src="\/(assets\/(?:ide|index)-[^"]+\.js)"/)[1]), 'utf8');
  assert.match(bundle, /deleteSession:\(([\w$]+),([\w$]+)=!1\)=>[\w$]+\(`\/api\/providers\/sessions\/\$\{\1\}\$\{[\w$]+\(\{force:\2\}\)\}`\)/, 'the UI sends only force to DELETE /api/providers/sessions/:id');
  const del = bundle.match(/([\w$]+)=[\w$]+\.useCallback\(async\(([\w$]+),([\w$]+)\)=>\{try\{const [\w$]+=await [\w$]+\.deleteSession\(\2,\3\)/);
  assert.ok(del, "the sidebar's delete-or-archive callback is found");
  const esc = del[1].replace(/\$/g, '\\$');
  assert.match(bundle, new RegExp(`kind!=="session"\\)return;const\\{sessionId:([\\w$]+)\\}=[\\w$]+;[\\w$]+\\(null\\),await ${esc}\\(\\1,!0\\)`), "the confirmed Delete sends force=true");
  const providerRoutes = fs.readFileSync(path.join(pkg, 'dist-server/server/modules/providers/provider.routes.js'), 'utf8');
  assert.match(providerRoutes, /const deletedFromDisk = parseOptionalBooleanQuery\(req\.query\.deletedFromDisk, 'deletedFromDisk'\) \?\? force;\n\s*const result = await sessionsService\.deleteOrArchiveSessionById\(sessionId, \{\n\s*force,\n\s*deletedFromDisk,\n\s*\}\);/,
    'and upstream defaults deletedFromDisk to force: the Delete takes the transcript off disk');
  new Function('router', 'validateExternalApiKey', 'sessionGateway', 'sessionsService', lift('remove'))(router, auth, sessionGateway, sessionsService);
  assert.deepEqual([route.p, route.mw], ['/sessions/:sessionId', auth], 'mounted at DELETE /api/agent/sessions/:sessionId, behind the Agent API key');
  const remove = callOn(route);
  sessionsService.deleteOrArchiveSessionById = async (id, options) => { calls.push(['delete', id, options]); return { sessionId: id, action: 'deleted', deletedFromDisk: true }; };
  assert.deepEqual(await remove('p1'), [200, { sessionId: 'a1', action: 'deleted', deletedFromDisk: true }], "a provider session id is removed, with the service's answer");
  assert.deepEqual(calls.pop(), ['delete', 'a1', { force: true, deletedFromDisk: true }], "with the options the UI's Delete sends: force, and so off disk");
  assert.equal((await remove('nope'))[1].code, 'SESSION_NOT_FOUND', 'an unknown session is a 404 that names itself');
  assert.equal(calls.length, 0, 'which touches nothing');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('agent archive: all checks passed');
