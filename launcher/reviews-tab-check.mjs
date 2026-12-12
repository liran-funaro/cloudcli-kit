// Checks patch 31: PR review sessions (folder `*.pr-review.<N>`) are listed in their own Reviews tab, and Conversations lists the rest, paged, searched and live-updated apart.
//
//   node launcher/reviews-tab-check.mjs <package dir>
//
// Lifts the rule and the split out of the installed search service, the feed's
// page out of sessions.service.js and the routes' kind out of provider.routes.js,
// and runs them on stub rows. Then reads the bundle index.html serves: the patch
// is there once, the bundle parses, and the browser's rule, the tab's filter, the
// API URLs and the recency memo (19) are lifted out verbatim and run together.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const mod = (rel) => fs.readFileSync(path.join(pkg, 'dist-server/server/modules/providers', rel), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;

const YES = ['/x/repo.pr-review.936', '/home/u/workspace/acme-common.pr-review.7'];
const NO = ['/x/repo', '/x/repo.pr-review', '/x/repo.pr-review.936/sub', '/x/repo.pr-review.93a', '/x/repo.pr-review.', '', null, undefined];

// --- the server --------------------------------------------------------------
const scs = mod('services/session-conversations-search.service.js');
const rule = scs.match(/\/\/ KIT: a PR review session[\s\S]*?\/\/ KIT: end of the review split\./);
assert.ok(rule, 'the search service carries the rule');
assert.equal(count(scs, '/\\.pr-review\\.\\d+$/'), 1, 'the server states the rule once');
const server = new Function(`${rule[0].replace(/^export /gm, '')}\n;return {kitIsReviewFolder,kitSessionsOfKind}`)();
for (const f of YES) assert.equal(server.kitIsReviewFolder(f), true, `server: ${f} is a review session's folder`);
for (const f of NO) assert.equal(server.kitIsReviewFolder(f), false, `server: ${f} is not`);

const all = [
  { session_id: 'r1', project_path: '/w/repo.pr-review.936' },
  { session_id: 'c1', project_path: '/w/repo' },
  { session_id: 'r2', project_path: '/w/lib.pr-review.12' },
  { session_id: 'c2', project_path: '/w/repo.wt-1' },
  { session_id: 'c3', project_path: '/w/repo.pr-review' },
  { session_id: 'c4', project_path: null },
];
const ids = (rows) => rows.map((r) => r.session_id ?? r.sessionId);
assert.deepEqual(ids(server.kitSessionsOfKind(all, 'reviews')), ['r1', 'r2'], 'the reviews kind is the review sessions alone');
assert.deepEqual(ids(server.kitSessionsOfKind(all, 'conversations')), ['c1', 'c2', 'c3', 'c4'], 'the conversations kind is every other session');
assert.equal(server.kitSessionsOfKind(all, null), all, 'no kind is upstream\'s whole list');
assert.equal(server.kitSessionsOfKind(all, 'archived'), all, 'and so is a kind it does not know');

assert.equal(count(scs, 'const activeSessions = kitSessionsOfKind(sessionsDb.getAllSessions(), kind);'), 1,
  'the search reads only the tab\'s sessions, for titles and transcripts alike');
assert.equal(count(scs, 'input.onTitleResults ?? null, input.kind ?? null);'), 1, 'the search service passes the kind on');
const prt = mod('provider.routes.js');
assert.equal(count(prt, "sessionsService.listRecentSessions(limit, offset, typeof req.query.kind === 'string' ? req.query.kind : null);"), 1,
  'the feed route passes ?kind=');
assert.equal(count(prt, "kind: typeof req.query.kind === 'string' ? req.query.kind : null,"), 1, 'so does the search route');

// The feed: paged after the split, so a page of either tab is full.
const ssv = mod('services/sessions.service.js');
const method = ssv.match(/\n {4}listRecentSessions\(limit, offset, kind = null\) \{[\s\S]*?\n {4}\},\n/);
assert.ok(method, 'the feed takes a kind');
const rows = all.map((r, i) => ({ ...r, provider: 'claude', custom_name: r.session_id, updated_at: `2026-12-0${9 - i}T00:00:00Z` }));
const asked = [];
const sessionsDb = {
  getRecentSessionsPage: (limit, offset) => {
    asked.push([limit, offset]);
    return { sessions: limit < 0 ? rows.slice(offset) : rows.slice(offset, offset + limit), total: rows.length };
  },
};
const projectsDb = { getProjectPath: (p) => ({ project_id: `id:${p}`, custom_project_name: null }) };
const feed = new Function('sessionsDb', 'projectsDb', 'kitOwnerProject', 'resolveProjectDisplayName', 'kitSessionsOfKind',
  `return {${method[0]}}`)(sessionsDb, projectsDb, () => null, (p) => p && path.basename(p), server.kitSessionsOfKind);
let page = feed.listRecentSessions(1, 0, 'reviews');
assert.deepEqual([ids(page.conversations), page.total, page.hasMore], [['r1'], 2, true], 'page one of Reviews is a full page of reviews');
page = feed.listRecentSessions(1, 1, 'reviews');
assert.deepEqual([ids(page.conversations), page.hasMore], [['r2'], false], 'page two is the next review, and the last');
page = feed.listRecentSessions(3, 0, 'conversations');
assert.deepEqual([ids(page.conversations), page.total, page.hasMore], [['c1', 'c2', 'c3'], 4, true],
  'a page of Conversations is full, with no review in it');
assert.equal(page.conversations[1].kitFolder, '/w/repo.wt-1', 'each row carries its session folder');
asked.length = 0;
page = feed.listRecentSessions(2, 0, null);
assert.deepEqual([asked, ids(page.conversations), page.total], [[[2, 0]], ['r1', 'c1'], 6], 'no kind is upstream\'s page, read as upstream reads it');

// --- the browser -------------------------------------------------------------
const html = fs.readFileSync(path.join(pkg, 'dist/index.html'), 'utf8');
const served = html.match(/\/assets\/(ide-[0-9a-f]+\.js)/);
assert.ok(served, 'index.html serves the patched bundle');
const bundle = path.join(pkg, 'dist/assets', served[1]);
const src = fs.readFileSync(bundle, 'utf8');
assert.equal(count(src, '/*_kitReviewsTab*/'), 1, 'the patch is applied exactly once');
assert.equal(count(src, '/\\.pr-review\\.\\d+$/'), 1, 'the browser states the rule once');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reviews-tab-check-'));
try {
  fs.copyFileSync(bundle, path.join(tmp, 'entry.mjs'));
  const parsed = spawnSync(process.execPath, ['--check', path.join(tmp, 'entry.mjs')], { encoding: 'utf8' });
  assert.equal(parsed.status, 0, `the patched bundle parses: ${parsed.stderr}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const tab = src.match(/\{mode:"conversations",[^}]*\},\{mode:"reviews",label:\w+\("search\.modeReviews","Reviews"\),icon:([\w$]+),showLabel:!0\},\{mode:"running"/);
assert.ok(tab, 'Reviews is a labelled tab right after Conversations');
assert.ok(new RegExp(`[,;]${tab[1].replace('$', '\\$')}=[\\w$]+\\("git-compare",`).test(src), 'its icon is the git-compare glyph');

const helpers = src.match(/function kitIsReviewFolder\([\s\S]*?(?=function [\w$]+\(\{searchMode:)/);
assert.ok(helpers, 'the rule and the tab filter sit ahead of the tab switcher');
const browser = new Function(`${helpers[0]};return {kitIsReviewFolder,kitConversationsOfTab}`)();
for (const f of YES) assert.equal(browser.kitIsReviewFolder(f), true, `browser: ${f} is a review session's folder`);
for (const f of NO) assert.equal(browser.kitIsReviewFolder(f), false, `browser: ${f} is not`);
const tabRows = [{ sessionId: 'c', kitFolder: '/w/repo' }, { sessionId: 'r', kitFolder: '/w/repo.pr-review.5' }, { sessionId: 'old' }];
assert.deepEqual(ids(browser.kitConversationsOfTab(tabRows, 'conversations')), ['c', 'old'], 'Conversations drops a review row; a row with no folder stays');
assert.deepEqual(ids(browser.kitConversationsOfTab(tabRows, 'reviews')), ['r'], 'Reviews keeps only review rows');
const same = tabRows.slice(0, 1);
assert.equal(browser.kitConversationsOfTab(same, 'conversations'), same, 'nothing dropped is the same array, so the list does not re-render');

// Which tab asks for which set.
const mode = src.match(/([\w$]+)!=="conversations"&&\1!=="reviews"\|\|[\w$]+\.length>=2\|\|/);
assert.ok(mode, 'opening Reviews fetches its feed, as opening Conversations does');
const kind = `${mode[1]}==="reviews"?"reviews":"conversations"`;
assert.equal(count(src, `.recentConversations({limit:40,offset:`) , 1, 'one feed fetch');
assert.ok(src.includes(`,kind:${kind}})`), 'the feed fetch names the tab\'s kind');
assert.ok(new RegExp(`\\},\\[${mode[1].replace('$', '\\$')}\\]\\),[\\w$]+=[\\w$]+\\.useCallback\\(\\(\\)=>\\{[\\w$]+\\(0,!1\\)\\}`).test(src),
  'and is rebuilt when the tab changes, so switching refetches');
assert.ok(src.includes(`.searchConversationsUrl(`) && new RegExp(`\\.searchConversationsUrl\\([\\w$]+,void 0,${kind.replace(/[$?]/g, '\\$&')}\\)`).test(src),
  'the sidebar\'s search names the tab\'s kind');
assert.ok(new RegExp(`${mode[1].replace('$', '\\$')}==="conversations"\\|\\|${mode[1].replace('$', '\\$')}==="reviews"\\?[\\w$]+\\(0,!1\\):Promise\\.resolve\\(\\)`).test(src),
  'refresh reloads Reviews as it does Conversations');
const api = (name) => src.match(new RegExp(`${name}:\\([^)]*\\)=>[\\s\\S]*?\`[^\`]*\`\\)?`));
const xn = (q) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(q)) if (v != null && v !== '') u.set(k, String(v)); const t = u.toString(); return t ? `?${t}` : ''; };
const recent = api('recentConversations'); const search = api('searchConversationsUrl');
assert.ok(recent && search, 'the API client\'s feed and search URLs are found');
// The fetcher, query builder and token getter, by the names this build gave them.
const [, fetcher] = recent[0].match(/=>([\w$]+)\(`/);
const [, query] = recent[0].match(/\$\{([\w$]+)\(\{/);
const [, token] = search[0].match(/token:([\w$]+)\(\)/);
const urls = new Function(fetcher, query, token, `return {${recent[0]},${search[0]}}`)((u) => u, xn, () => 'T');
assert.equal(urls.recentConversations({ offset: 40, kind: 'reviews' }), '/api/providers/sessions/recent?limit=40&offset=40&kind=reviews', 'the feed URL carries kind');
assert.equal(urls.recentConversations({}), '/api/providers/sessions/recent?limit=40&offset=0', 'and leaves it out when none is given');
assert.equal(urls.searchConversationsUrl('fix', undefined, 'conversations'), '/api/providers/search/sessions?q=fix&limit=50&kind=conversations&token=T', 'so does the search URL');
assert.equal(urls.searchConversationsUrl('fix'), '/api/providers/search/sessions?q=fix&limit=50&token=T', 'whose other caller still searches everything');
const list = src.match(/:([\w$]+)==="conversations"\|\|\1==="reviews"\?[\w$]+\.jsx\([\w$]+,\{excludePinned:\1!=="reviews"&&![\w$]+\.trim\(\),conversations:kitConversationsOfTab\(([\w$]+),\1\),/);
assert.ok(list, 'Reviews renders the Conversations list, filtered to its tab');
assert.ok(/[\w$]+=\(([\w$]+)==="conversations"\|\|\1==="reviews"\)&&[\w$]+\.trim\(\)\.length>=2,/.test(src), 'a query in Reviews shows search results, as in Conversations');

// Live updates (19) stay in their own tab: the memo, verbatim, then the tab's filter.
const memo = src.match(/(\w+)=f\.useMemo\(\(\)=>\{if\((\w+)\.length===0\)return \2;const \w+=new Map;for\(const \w+ of (\w+)\)for\(const[\s\S]*?return _kitByRecency\},\[\3,\2\]\)/);
assert.ok(memo, 'the recency memo is found');
const live = (projects, feedRows) => new Function(memo[3], memo[2], 'f', `let ${memo[1]};${memo[0]};return ${memo[1]};`)(projects, feedRows, { useMemo: (fn) => fn() });
const row = (id, at, folder) => ({ sessionId: id, provider: 'claude', projectId: 'P', projectDisplayName: 'repo', sessionTitle: id, lastActivity: at, kitFolder: folder });
const repo = (sessions) => [{ projectId: 'P', path: '/w/repo', displayName: 'repo', sessions }];
const convFeed = [row('c1', '2026-12-09T10:00:00Z', '/w/repo'), row('c2', '2026-12-09T09:00:00Z', '/w/repo.wt-1')];
const revFeed = [row('r1', '2026-12-09T10:00:00Z', '/w/repo.pr-review.5')];
const newReview = { id: 'r9', summary: 'Review 9', worktree: '.pr-review.9', lastActivity: '2026-12-09T12:00:00Z' };
const newConv = { id: 'c9', summary: 'New work', worktree: '.wt-1', lastActivity: '2026-12-09T12:00:00Z' };
const shown = (mode, projects, feedRows) => ids(browser.kitConversationsOfTab(live(projects, feedRows), mode));
assert.deepEqual(shown('conversations', repo([newReview]), convFeed), ['c1', 'c2'], 'a review session\'s update does not pop it into Conversations');
assert.deepEqual(shown('conversations', repo([newConv]), convFeed), ['c9', 'c1', 'c2'], 'a conversation\'s still does');
assert.deepEqual(shown('reviews', repo([newConv]), revFeed), ['r1'], 'a conversation\'s update does not pop it into Reviews');
assert.deepEqual(shown('reviews', repo([newReview]), revFeed), ['r9', 'r1'], 'a new review session appears at the top of Reviews');
assert.deepEqual(shown('reviews', [{ projectId: 'Q', path: '/w/lib.pr-review.3', displayName: 'lib.pr-review.3', sessions: [{ ...newReview, worktree: '' }] }], revFeed),
  ['r9', 'r1'], 'so does one whose folder is a project row of its own');
assert.deepEqual(shown('reviews', repo([{ ...newReview, id: 'r1', lastActivity: '2026-12-09T13:00:00Z' }]), revFeed), ['r1'],
  'a review keeps its place in Reviews as it updates');
assert.deepEqual(shown('reviews', repo([]), convFeed), [], 'the old tab\'s rows are hidden while the new tab\'s page loads');
console.log('reviews tab: all checks passed');
