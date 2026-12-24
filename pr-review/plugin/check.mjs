// Checks the pure decisions of the PR review plugin.
//
//   node pr-review/plugin/check.mjs          offline
//   node pr-review/plugin/check.mjs --live   also read-only calls against GitHub, git and the session database
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as L from './logic.mjs';
import * as F from './fix.mjs';
import * as LP from './loop.mjs';

const min = 60000;
const now = Date.parse('2026-12-06T12:00:00Z');
const opts = { me: 'liran-funaro', ignoreAuthors: ['coveralls'] };
const pr = { repo: 'Chaguar/committer', number: 933, author: 'arner', authorType: 'User', association: 'MEMBER', headSha: 'b' };
// The shipped prompt's id: a session briefed with it gets the short UPDATE.
const PROMPT_ID = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(new URL('./review-prompt.md', import.meta.url), 'utf8')).digest('hex').slice(0, 12);
const entry = { lastReviewedSha: 'b', lastEventAt: 1000, status: 'waiting', needsRun: true, changedAt: 5 };
// The priority every agent block must carry.
// What every fresh block must carry: the priority pair and the brief.
const PRIO = { priority: 'P2', priorityWhy: 'worth a look, nothing blocks', effort: 'medium', effortWhy: 'one new idea', labels: [], brief: '### What it does\nfor Liran' };

const tests = [
  ...(() => {
    // The loop's local draft: L1 and L2 at a.go:3 and b.go:9.
    const item = (id, o = {}) => ({ id, path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, subjectType: 'LINE', body: `${id} text`, ...o });
    const loop = (o = {}) => ({ ...LP.emptyLoop(), comments: [item('L1'), item('L2', { path: 'b.go', line: 9 })], next: 3, ...o });
    const plan = (o = {}) => ({ threads: [], replies: [], edits: [], deletes: [], ...o });
    const MARKED = /^<sub>🤖 AI-generated<\/sub>/;
    const tag = (id, origin, body, o = {}) => ({ id, threadId: `T-${id}`, path: 'a.go', line: 4, side: 'RIGHT', startLine: null, startSide: null, originalLine: 4, subjectType: 'LINE', body, origin, marked: origin === 'agent', ...o });
    return [
      ['loop: splitPlan keeps new findings local and sends only his edits to GitHub', () => {
        const ext = [{ id: 'PRRT_e', take: 'change', note: 'n' }];
        const r = LP.splitPlan(loop(), plan({ threads: [{ path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, body: 'x' }],
          edits: [{ id: 'L1', body: 'y' }, { id: 'c9', body: 'his' }], deletes: ['L2'], external: ext }));
        assert.deepEqual(r.loop.comments.map((c) => c.id), ['L1', 'L3']);
        assert.equal(r.loop.comments[0].body, 'y');
        assert.equal(r.loop.comments[1].body, 'x');
        assert.equal(r.loop.next, 4);
        assert.deepEqual(r.github, { threads: [], replies: [], edits: [{ id: 'c9', body: 'his' }], deletes: [] });
        assert.deepEqual(r.loop.external, ext);
        const keep = LP.splitPlan(loop({ external: ext }), plan());
        assert.deepEqual(keep.loop.external, ext, 'a plan with no "external" leaves it');
        const reply = LP.splitPlan(loop(), plan({ replies: [{ threadId: 'T-his', body: 'see above' }] }));
        assert.deepEqual([reply.loop.comments[2].id, reply.loop.comments[2].replyTo, reply.github.replies], ['L3', 'T-his', []], 'a reply on his own thread is a local item');
        assert.deepEqual(loop().comments.map((c) => c.id), ['L1', 'L2'], 'the input is not changed');
      }],
      ['loop: an edit with a line moves a local item', () => {
        const r = LP.splitPlan(loop(), plan({ edits: [{ id: 'L1', body: 'z', line: 9, side: 'RIGHT', startLine: null, startSide: null }] }));
        assert.deepEqual([r.loop.comments[0].body, r.loop.comments[0].line], ['z', 9]);
      }],
      ['loop: loopComments shows the items as the agent\'s pending comments', () => {
        const [c] = LP.loopComments(loop({ comments: [item('L1', { replyTo: 'T-his' })] }));
        assert.deepEqual(c, { id: 'L1', threadId: 'T-his', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, originalLine: 3, subjectType: 'LINE', body: 'L1 text', origin: 'agent', marked: true });
      }],
      ['loop: restPlan writes waiting items with the question, replies only when resolved and not waiting', () => {
        const r = (id, o = {}) => ({ body: `reply ${id}`, fromLiran: false, kind: 'thread', author: 'ext', quote: `asks ${id}`, ...o });
        const l = loop({ external: [{ id: 'PRRT_c', take: 'change', note: '' }],
          replies: { PRRT_a: r('a'), PRRT_b: r('b'), PRRT_c: r('c'), IC_d: r('d', { kind: 'issue' }) } });
        const p = LP.restPlan(l, { fixWaiting: ['L1', 'PRRT_b'], questions: { L1: 'why?' }, moved: false });
        assert.deepEqual(p.threads.map((t) => t.key), ['L1', 'L2']);
        assert.match(p.threads[0].body, MARKED);
        assert.match(p.threads[0].body, /\*\*The fixer asks:\*\* why\?$/);
        assert.deepEqual([p.threads[1].path, p.threads[1].line, p.threads[1].side], ['b.go', 9, 'RIGHT']);
        assert.deepEqual(p.replies.map((x) => [x.key, x.threadId]), [['PRRT_a', 'PRRT_a']]);
        assert.match(p.replies[0].body, MARKED);
        assert.equal(p.summary.length, 1);
        assert.match(p.summary[0], /> @ext: asks d/);
        assert.match(p.summary[0], /reply d/);
        const local = LP.restPlan(loop({ comments: [item('L1', { replyTo: 'T-his' })] }), { fixWaiting: [], questions: {}, moved: false });
        assert.deepEqual([local.threads, local.replies.map((x) => [x.key, x.threadId])], [[], [['L1', 'T-his']]], 'a local reply goes on its thread');
      }],
      ['loop: a fromLiran reply goes out unmarked', () => {
        const p = LP.restPlan(loop({ comments: [], replies: { PRRT_a: { body: 'thanks', fromLiran: true, kind: 'thread', author: 'ext', quote: 'q' } } }), { fixWaiting: [], questions: {}, moved: false });
        assert.equal(p.replies[0].body, 'thanks');
      }],
      ['loop: moved puts line items on their file', () => {
        const p = LP.restPlan(loop({ comments: [item('L1', { body: 'x' })] }), { fixWaiting: [], questions: {}, moved: true });
        assert.equal(p.threads[0].subjectType, 'FILE');
        assert.equal(p.threads[0].path, 'a.go');
        assert.equal(p.threads[0].line, undefined);
        assert.match(p.threads[0].body, MARKED);
        assert.match(p.threads[0].body, /\(line 3\) x$/);
      }],
      ['loop: afterRest records what was written and empties the loop', () => {
        const l = loop({ replies: { PRRT_a: { body: 'thanks', fromLiran: false, kind: 'thread', author: 'ext', quote: 'q' }, IC_d: { body: 'd', fromLiran: false, kind: 'issue', author: 'ext', quote: 'q' } }, active: true });
        const p = LP.restPlan(l, { fixWaiting: [], questions: {}, moved: false });
        const a = LP.afterRest(l, { L1: 'g1', L2: 'g2', PRRT_a: 'g3' }, p);
        assert.deepEqual(a.comments, []);
        assert.equal(a.active, false);
        assert.deepEqual(a.written.L1, { githubId: 'g1', kind: 'comment', ...item('L1') });
        assert.deepEqual(a.written.PRRT_a, { githubId: 'g3', kind: 'reply', body: 'thanks', fromLiran: false, author: 'ext', quote: 'q' });
        assert.deepEqual(Object.keys(a.replies), ['IC_d'], 'an issue comment\'s reply stays: it lives in the summary');
      }],
      ['loop: takeBack restores the plugin\'s items, leaves Liran\'s, and drops what he deleted', () => {
        const l = { ...LP.emptyLoop(), next: 5, written: {
          L1: { githubId: 'g1', kind: 'comment', ...item('L1') }, L2: { githubId: 'g2', kind: 'comment', ...item('L2') },
          PRRT_a: { githubId: 'g3', kind: 'reply', body: 'thanks', fromLiran: true, author: 'ext', quote: 'q' } } };
        const tagged = { comments: [tag('g1', 'agent', 'L1 text\n\n**The fixer asks:** why?', { line: 7 }), tag('g3', 'liran-added', 'thanks', { threadId: 'PRRT_a' }),
          tag('g4', 'agent', 'from a run without a fixer'), tag('g5', 'liran-added', 'his own')] };
        const r = LP.takeBack(l, tagged);
        assert.deepEqual([...r.deletes].sort(), ['g1', 'g3', 'g4']);
        assert.deepEqual(r.loop.comments.map((c) => c.id), ['L1', 'L5']);
        assert.deepEqual([r.loop.comments[0].body, r.loop.comments[0].line], ['L1 text', 7], 'its own text, at the line GitHub moved it to');
        assert.equal(r.loop.comments[1].body, 'from a run without a fixer');
        assert.equal(r.loop.next, 6);
        assert.deepEqual(r.loop.replies.PRRT_a, { body: 'thanks', fromLiran: true, kind: 'thread', author: 'ext', quote: 'q' });
        assert.deepEqual(r.loop.written, {});
        assert.equal(r.loop.active, true);
      }],
      ['externalOf: others\' threads, issue comments and reviews; never Liran\'s, bots\' or ignored', () => {
        const c = (login, body, at = '2026-12-01T00:00:00Z') => ({ id: `C-${login}-${body}`, body, createdAt: at, author: { login } });
        const threads = [
          { id: 't-ext', path: 'a.go', line: 5, originalLine: 5, comments: { nodes: [c('ext', 'please rename')] } },
          { id: 't-mine', path: 'a.go', line: 6, originalLine: 6, comments: { nodes: [c('me', 'note to self')] } },
          { id: 't-mixed', path: 'b.go', line: null, originalLine: 8, comments: { nodes: [c('me', 'why?'), c('ext', 'because', '2026-12-02T00:00:00Z')] } },
          { id: 't-bot', path: 'a.go', line: 1, originalLine: 1, comments: { nodes: [c('ci[bot]', 'lint')] } },
          { id: 't-ign', path: 'a.go', line: 1, originalLine: 1, comments: { nodes: [c('noisy', 'hi')] } }];
        const user = (login, type = 'User') => ({ login, type });
        const issueComments = [{ node_id: 'IC_0', user: user('dependabot[bot]', 'Bot'), body: 'bump', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
          { node_id: 'IC_1', user: user('ext'), body: 'and the docs?', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z' },
          { node_id: 'IC_2', user: user('me'), body: 'mine', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }];
        const reviews = [{ node_id: 'PRR_0', user: user('ext'), state: 'COMMENTED', body: '', submitted_at: '2026-12-01T00:00:00Z' },
          { node_id: 'PRR_1', user: user('ext'), state: 'PENDING', body: 'draft', submitted_at: null }];
        const x = L.externalOf({ issueComments, reviews, threads }, { me: 'me', ignoreAuthors: ['noisy'] });
        assert.deepEqual(x.map((e) => e.id), ['t-ext', 't-mixed', 'IC_1']);
        assert.deepEqual(x[0], { id: 't-ext', kind: 'thread', author: 'ext', path: 'a.go', line: 5, quote: '**ext**: please rename', at: Date.parse('2026-12-01T00:00:00Z') });
        assert.deepEqual([x[1].author, x[1].line, x[1].quote, x[1].at], ['ext', 8, '**me**: why?\n**ext**: because', Date.parse('2026-12-02T00:00:00Z')]);
        assert.deepEqual([x[2].kind, x[2].author, x[2].quote, x[2].path], ['issue', 'ext', 'and the docs?', undefined]);
      }],
      ['validateDesired: loop mode needs "external", with known ids and a take', () => {
        const loop = { externalIds: new Set(['t-ext']), externalThreads: new Set(['t-ext']) };
        const val = (d) => L.validateDesired({ ...PRIO, comments: [], audit: [], ...d }, L.tagOrigins(null, null), new Set(['t-ext']), new Map(), '', { loop });
        assert.match(val({}).errors.join(), /"external"/);
        assert.match(val({ external: [{ id: 't-nope', take: 'change', note: 'n' }] }).errors.join(), /not an external comment/);
        assert.match(val({ external: [{ id: 't-ext', take: 'maybe', note: 'n' }] }).errors.join(), /take/);
        assert.match(val({ external: [{ id: 't-ext', take: 'change', note: '' }] }).errors.join(), /note/);
        assert.match(val({ external: [{ id: 't-ext', take: 'change', note: 'a' }, { id: 't-ext', take: 'change', note: 'b' }] }).errors.join(), /more than once/);
        const ok = val({ external: [{ id: 't-ext', take: 'no-change', note: 'already handled' }] });
        assert.equal(ok.ok, true, ok.errors?.join());
        assert.deepEqual(ok.plan.external, [{ id: 't-ext', take: 'no-change', note: 'already handled' }]);
        assert.deepEqual(val({ external: [] }).plan.external, [], 'none needs a response');
      }],
      ['validateDesired: a reply on an external thread is refused in loop mode', () => {
        const loop = { externalIds: new Set(['t-ext']), externalThreads: new Set(['t-ext']) };
        const v = L.validateDesired({ ...PRIO, comments: [{ replyTo: 't-ext', body: 'done' }], audit: [], external: [] }, L.tagOrigins(null, null), new Set(['t-ext']), new Map(), '', { loop });
        assert.match(v.errors.join(), /replyTo t-ext is an external reviewer's thread: in loop mode, put your take in "external"/);
      }],
      ['validateDesired: "external" outside loop mode is refused', () => {
        const v = L.validateDesired({ ...PRIO, comments: [], external: [] }, L.tagOrigins(null, null), new Set(), new Map());
        assert.deepEqual(v.errors, ['"external" is only for loop mode']);
      }],
      ['validateDesired: a local comment\'s line may move; a GitHub comment\'s may not', () => {
        const anchors = new Map([['a.go', { RIGHT: new Map([[2, 0], [3, 0]]), LEFT: new Map() }]]);
        const live = { id: 'r', body: '', comments: [{ id: 'c1', path: 'a.go', line: 2, body: 'agent text' }] };
        const tagged = L.tagOrigins(live, live);
        tagged.comments.push(...LP.loopComments({ ...LP.emptyLoop(), comments: [{ id: 'L1', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, subjectType: 'LINE', body: 'x' }] }));
        const loop = { externalIds: new Set(), externalThreads: new Set() };
        const v = (comments) => L.validateDesired({ ...PRIO, comments, audit: [], external: [] }, tagged, new Set(), anchors, '', { loop });
        const ok = v([{ id: 'c1' }, { id: 'L1', line: 2 }]);
        assert.equal(ok.ok, true, ok.errors?.join());
        assert.deepEqual(ok.plan.edits, [{ id: 'L1', body: 'x', line: 2, side: 'RIGHT', startLine: null, startSide: null }]);
        assert.match(v([{ id: 'c1', line: 3 }, { id: 'L1' }]).errors.join(), /comment c1: only the loop's own comments can move lines/);
        assert.match(v([{ id: 'c1' }, { id: 'L1', line: 40 }]).errors.join(), /line 40 of a\.go is not in diff\.patch/);
      }],
      ['loop: takeBack keeps a fromLiran reply Liran edited', () => {
        const l = { ...LP.emptyLoop(), written: { PRRT_a: { githubId: 'g3', kind: 'reply', body: 'thanks', fromLiran: true, author: 'ext', quote: 'q' } } };
        const r = LP.takeBack(l, { comments: [tag('g3', 'liran-added', 'thanks!', { threadId: 'PRRT_a' })] });
        assert.deepEqual([r.deletes, r.loop.replies.PRRT_a, r.loop.written], [[], undefined, {}]);
      }],
    ];
  })(),
  ...(() => {
    // The fix loop's rules: a request of three comments, c2 waiting from an earlier round.
    const req = { key: 'O/r#1', round: 1, head: 'h1', comments: [
      { id: 'c1', path: 'a.go', line: 3, body: 'nil check', waiting: false },
      { id: 'c2', path: 'b.go', line: 9, body: 'rename it?', waiting: true },
      { id: 'c3', path: 'c.go', line: null, body: 'split this', waiting: false }] };
    return [
      ['fix: validateHandoff takes a good file and names each fault', () => {
        assert.deepEqual(F.validateHandoff({}, req), []);
        assert.deepEqual(F.validateHandoff({ fixed: [{ id: 'c1', note: 'done in abc' }], disputed: [{ id: 'c3', why: 'one caller' }], waiting: [{ id: 'c2', question: 'which name?' }], note: 'x' }, req), []);
        assert.ok(F.validateHandoff({ fixed: [{ id: 'c1', note: 'x' }], waiting: [{ id: 'c1', question: 'q' }] }, req).includes('c1 is in two lists'));
        assert.ok(F.validateHandoff({ fixed: [{ id: 'c9', note: 'x' }] }, req).includes('c9 is not a comment in the request'));
        assert.ok(F.validateHandoff({ fixed: 'c1' }, req).includes('"fixed" must be a list'));
        assert.ok(F.validateHandoff({ disputed: [{ id: 'c3' }] }, req).includes('disputed c3 needs "why"'));
        assert.ok(F.validateHandoff({ waiting: [{ question: 'q' }] }, req).includes('every item needs a string "id"'));
        assert.ok(F.validateHandoff([], req).includes('the hand-off must be a JSON object'));
      }],
      ['fix: applyHandoff moves ids between waiting and done, counts disputes, and resets on an answered one', () => {
        assert.deepEqual(F.applyHandoff({ fixWaiting: ['c2'], fixDisputes: {} }, { fixed: [{ id: 'c2' }], disputed: [{ id: 'c3' }], waiting: [{ id: 'c4' }] }),
          { fixWaiting: ['c4'], fixDisputes: { c3: 1 }, reset: true });
        assert.deepEqual(F.applyHandoff({ fixWaiting: ['c2'], fixDisputes: { c3: 1 } }, { disputed: [{ id: 'c3' }] }),
          { fixWaiting: ['c2'], fixDisputes: { c3: 2 }, reset: false }, 'a waiting comment it does not mention stays waiting');
        assert.deepEqual(F.applyHandoff({}, { waiting: [{ id: 'c1' }, { id: 'c1' }] }), { fixWaiting: ['c1'], fixDisputes: {}, reset: false });
      }],
      ['fix: afterReview decides the next step', () => {
        const e = (o) => ({ fixWaiting: [], fixDisputes: {}, fixRound: 1, fixState: 'fixing', ...o });
        assert.deepEqual(F.afterReview(e(), ['c1']), { fixWaiting: [], fixDisputes: {}, fixRound: 1, fixState: 'fixing', request: true });
        assert.deepEqual(F.afterReview(e(), []), { fixWaiting: [], fixDisputes: {}, fixRound: 1, fixState: 'done', request: false });
        assert.deepEqual(F.afterReview(e({ fixWaiting: ['c1', 'gone'] }), ['c1']), { fixWaiting: ['c1'], fixDisputes: {}, fixRound: 1, fixState: 'waiting-for-you', request: false },
          'only waiting ones left, and a waiting id that left the draft is pruned');
        assert.deepEqual(F.afterReview(e({ fixDisputes: { c3: 2, c9: 1 } }), ['c1', 'c3']), { fixWaiting: ['c3'], fixDisputes: { c3: 2 }, fixRound: 1, fixState: 'fixing', request: true },
          'disputed twice and kept: Liran decides');
        assert.deepEqual(F.afterReview(e({ fixRound: F.FIX_ROUNDS }), ['c1']).fixState, 'paused');
        assert.equal(F.FIX_ROUNDS, 5);
        assert.deepEqual(F.afterReview(e({ fixOpen: true, fixState: 'fixing' }), ['c1']), { fixWaiting: [], fixDisputes: {}, fixRound: 1, fixState: 'fixing', request: false }, 'a round is open');
        assert.deepEqual(F.actionable(req, ['c2']).map((c) => c.id), ['c1', 'c3']);
        for (const fixState of ['done', 'waiting-for-you', 'error']) {
          assert.deepEqual([F.afterReview(e({ fixState, fixRound: F.FIX_ROUNDS }), ['c1']).fixState, F.afterReview(e({ fixState, fixRound: F.FIX_ROUNDS }), ['c1']).fixRound], ['fixing', 0],
            `a loop that stopped (${fixState}) starts its count again when new comments come`);
        }
        assert.equal(F.afterReview(e({ fixRound: 3 }), ['c1']).fixRound, 3, 'a running loop keeps its count');
      }],
      ['handoff: the command checks the file, adds the head and drops it in the inbox', async () => {
        const { spawnSync, execFileSync } = await import('node:child_process');
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-handoff-'));
        try {
          const data = path.join(home, '.local', 'share', 'cloudcli-pr-review');
          const rec = path.join(data, 'prs', 'O__r', '1');
          fs.mkdirSync(rec, { recursive: true });
          const state = (fixer) => fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ repos: {}, prs: { 'O/r#1': { key: 'O/r#1', repo: 'O/r', number: 1, ...(fixer && { fixerSessionId: 's-fix' }) } } }));
          state(true);
          fs.writeFileSync(path.join(rec, 'fix-request.json'), JSON.stringify(req));
          const repo = path.join(home, 'repo');
          fs.mkdirSync(repo);
          const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
          git('init', '-q');
          git('commit', '-q', '--allow-empty', '-m', 'one');
          const sha = git('rev-parse', 'HEAD');
          const file = path.join(home, 'h.json');
          const run = (body, key = 'O/r#1') => {
            fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
            return spawnSync(process.execPath, [new URL('./handoff.mjs', import.meta.url).pathname, key, file], { cwd: repo, env: { ...process.env, HOME: home }, encoding: 'utf8' });
          };
          const inbox = path.join(data, 'inbox');
          const files = () => (fs.existsSync(inbox) ? fs.readdirSync(inbox) : []);
          let r = run({ fixed: [{ id: 'c1', note: 'guarded' }], waiting: [{ id: 'c3', question: 'split how?' }] });
          assert.equal(r.status, 0, r.stderr);
          assert.match(r.stdout, /handed off: 1 fixed, 0 disputed, 1 waiting/);
          assert.equal(files().length, 1);
          const got = JSON.parse(fs.readFileSync(path.join(inbox, files()[0]), 'utf8'));
          assert.deepEqual([got.key, got.head, got.fixed, got.waiting, typeof got.at], ['O/r#1', sha, [{ id: 'c1', note: 'guarded' }], [{ id: 'c3', question: 'split how?' }], 'number']);
          assert.match(files()[0], /^O__r__1-\d+\.json$/);
          r = run({ fixed: [{ id: 'c9', note: 'x' }] });
          assert.deepEqual([r.status, /c9 is not a comment in the request/.test(r.stderr + r.stdout), files().length], [1, true, 1], 'a bad file writes nothing');
          fs.writeFileSync(path.join(rec, 'fix-request.json'), JSON.stringify({ ...req, external: [{ id: 'PRRT_e', kind: 'thread', author: 'ext', quote: 'q', take: 'change', note: 'n', waiting: false }] }));
          r = run({ fixed: [{ id: 'PRRT_e', note: 'renamed' }] });
          assert.deepEqual([r.status, /give its "reply"/.test(r.stderr + r.stdout), files().length], [1, true, 1], 'an external comment fixed with no reply writes nothing');
          r = run({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks', fromLiran: true }] });
          assert.equal(r.status, 0, r.stderr);
          const ext = JSON.parse(fs.readFileSync(path.join(inbox, files().sort().at(-1)), 'utf8'));
          assert.deepEqual(ext.fixed, [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks', fromLiran: true }], 'the reply reaches the inbox');
          for (const f of files()) fs.rmSync(path.join(inbox, f));
          fs.writeFileSync(path.join(rec, 'fix-request.json'), JSON.stringify(req));
          r = run('{ not json');
          assert.deepEqual([r.status, files().length], [1, 0]);
          r = run({}, 'O/r#7');
          assert.deepEqual([r.status, /O\/r#7 is not a PR the plugin watches/.test(r.stderr)], [1, true]);
          state(false);
          r = run({});
          assert.deepEqual([r.status, /has no fixer/.test(r.stderr)], [1, true]);
          assert.ok(!files().some((f) => f.endsWith('.tmp')), 'nothing half-written is left');
        } finally {
          fs.rmSync(home, { recursive: true, force: true });
        }
      }],
      ...(() => {
        const ext = { id: 'PRRT_e', kind: 'thread', author: 'ext', path: 'a.go', line: 5, quote: '**ext**: please rename\n**ext**: or not', take: 'no-change', note: 'already handled', waiting: false };
        const xreq = { ...req, external: [ext] };
        return [
          ['fix: an external id fixed or disputed needs a reply', () => {
            assert.match(F.validateHandoff({ fixed: [{ id: 'PRRT_e', note: 'renamed' }] }, xreq).join(), /PRRT_e is an external comment: give its "reply"/);
            assert.match(F.validateHandoff({ disputed: [{ id: 'PRRT_e', why: 'fine' }] }, xreq).join(), /give its "reply"/);
            assert.deepEqual(F.validateHandoff({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] }, xreq), []);
            assert.deepEqual(F.validateHandoff({ waiting: [{ id: 'PRRT_e', question: 'rename to what?' }] }, xreq), [], 'waiting takes no reply');
            assert.match(F.validateHandoff({ fixed: [{ id: 'PRRT_x', reply: 'x' }] }, xreq).join(), /PRRT_x is not a comment in the request/);
          }],
          ['fix: a reply on a review comment is refused', () => {
            assert.match(F.validateHandoff({ fixed: [{ id: 'c1', reply: 'x' }] }, xreq).join(), /c1 is not an external comment: "reply" is only for those/);
          }],
          ['fix: fromLiran must be boolean', () => {
            assert.match(F.validateHandoff({ fixed: [{ id: 'PRRT_e', reply: 'x', fromLiran: 'yes' }] }, xreq).join(), /"fromLiran" must be true or false/);
            assert.deepEqual(F.validateHandoff({ fixed: [{ id: 'PRRT_e', reply: 'x', fromLiran: true }] }, xreq), []);
          }],
          ['fix: the request quotes the external reviewer exactly, with the reviewer\'s take', () => {
            const m = F.requestMessage({ key: 'O/r#1', branch: 'feat', head: 'h1', comments: F.actionable(xreq, []), external: F.actionable({ comments: xreq.external }, []), command: 'node /p/handoff.mjs' });
            assert.match(m, /External reviewers' comments/);
            assert.match(m, /- PRRT_e by ext, a\.go:5\n> \*\*ext\*\*: please rename\n> \*\*ext\*\*: or not\nThe reviewer's take: no change needed — already handled/);
            assert.match(m, /"reply"/);
            assert.match(m, /fromLiran/);
            assert.match(m, /nothing is posted until Liran publishes/i);
            const plain = F.requestMessage({ key: 'O/r#1', branch: 'feat', head: 'h1', comments: F.actionable(req, []), external: [], command: 'node /p/handoff.mjs' });
            assert.doesNotMatch(plain, /External reviewers/);
          }],
          ['fix: handoffMd shows the reply', () => {
            const md = F.handoffMd([{ at: 0, head: 'h2', fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }], disputed: [{ id: 'PRRT_f', why: 'fine', reply: 'It is fine because…', fromLiran: true }], waiting: [] }]);
            assert.match(md, /- PRRT_e: renamed\n  Reply: Renamed, thanks\n/);
            assert.match(md, /- PRRT_f: fine\n  Reply \(Liran's words\): It is fine because…\n/);
          }],
          ['fix: applyHandoff and afterReview take external ids like any other', () => {
            assert.deepEqual(F.applyHandoff({ fixWaiting: [] }, { waiting: [{ id: 'PRRT_e', question: 'q' }] }).fixWaiting, ['PRRT_e']);
          }],
        ];
      })(),
      ['fix: the request, the hand-off for the reviewer, and the row\'s words', () => {
        const m = F.requestMessage({ key: 'O/r#1', branch: 'feat', head: 'h1abcdef', comments: F.actionable(req, ['c2']), command: 'node /p/handoff.mjs' });
        for (const t of ['O/r#1', 'feat', '- c1 a.go:3', '> nil check', '- c3 c.go', 'node /p/handoff.mjs O/r#1 <file>', 'ask Liran', 'end your turn', '"waiting"']) assert.ok(m.includes(t), t);
        assert.ok(!m.includes('c2'), 'a waiting comment is not asked again');
        const md = F.handoffMd([{ at: 1, fixed: [{ id: 'c1', note: 'guarded in abc' }], disputed: [], waiting: [{ id: 'c2', question: 'which name?' }], note: 'pushed' }]);
        for (const t of ['data from the fixer', '### Fixed', '- c1: guarded in abc', '### Waiting for Liran', '- c2: which name?', 'pushed']) assert.ok(md.includes(t), t);
        assert.equal(F.fixWhy({ fixState: 'fixing', fixRound: 2 }), 'fixing (round 2)');
        assert.equal(F.fixWhy({ fixState: 'waiting-for-you', fixWaiting: ['a', 'b'] }), 'waiting for you: 2 comments need your call');
        assert.equal(F.fixWhy({ fixState: 'waiting-for-you', fixWaiting: ['a'] }), 'waiting for you: 1 comment needs your call');
        assert.equal(F.fixWhy({ fixState: 'done' }), 'fix loop done');
        assert.equal(F.fixWhy({ fixState: 'paused' }), 'fix loop paused after 5 rounds');
        assert.equal(F.fixWhy({ fixState: 'not-pushed', fixHead: 'abcdef123' }), 'not pushed: abcdef1');
        assert.equal(F.fixWhy({ fixState: 'error', fixError: 'fixer session not found' }), 'fixer session not found');
        assert.equal(F.fixWhy({}), '');
      }],
    ];
  })(),
  ['an empty pending review is not an open draft', () => {
    assert.equal(L.draftOpen([]), false);
    assert.equal(L.draftOpen([{ body: '', comments: { totalCount: 0 } }]), false, 'empty: nothing to publish');
    assert.equal(L.draftOpen([{ body: ' \n', comments: { totalCount: 0 } }]), false);
    assert.equal(L.draftOpen([{ body: '', comments: { totalCount: 1 } }]), true);
    assert.equal(L.draftOpen([{ body: 'LGTM', comments: { totalCount: 0 } }]), true);
  }],
  ['approved without required reviews: the latest reviews decide', () => {
    assert.equal(L.decisionOf('REVIEW_REQUIRED', ['APPROVED']), 'REVIEW_REQUIRED', "GitHub's decision wins when it has one");
    assert.equal(L.decisionOf(null, ['COMMENTED', 'APPROVED']), 'APPROVED', 'one approval and no change request is approved');
    assert.equal(L.decisionOf(null, ['APPROVED', 'CHANGES_REQUESTED']), 'CHANGES_REQUESTED');
    assert.equal(L.decisionOf(null, ['COMMENTED', 'DISMISSED']), null);
    assert.equal(L.decisionOf(null, []), null);
  }],
  ['watch skips bots and ignored authors, not me', () => {
    assert.equal(L.shouldWatch({ ...pr, author: 'liran-funaro' }, opts), true, 'his own PRs are reviewed too');
    assert.equal(L.shouldWatch({ ...pr, author: 'dependabot[bot]', authorType: 'Bot' }, opts), false);
    assert.equal(L.shouldWatch({ ...pr, author: 'coveralls' }, opts), false);
    assert.equal(L.shouldWatch(pr, opts), true);
    assert.equal(L.prKey('Chaguar/committer', 933), 'Chaguar/committer#933');
  }],
  ['needs run: new / commits / discussion', () => {
    assert.deepEqual(L.needsRun(undefined, pr, [], opts), { needed: true, reasons: ['new'] });
    assert.deepEqual(L.needsRun(entry, pr, [], opts), { needed: false, reasons: [] });
    assert.ok(L.needsRun(entry, { ...pr, headSha: 'c' }, [], opts).reasons.includes('commits'));
    const ev = (author, at = 2000) => [{ kind: 'issue_comment', author, at }];
    assert.ok(L.needsRun(entry, pr, ev('arner'), opts).reasons.includes('discussion'));
    assert.equal(L.needsRun(entry, pr, ev('liran-funaro'), opts).needed, false);
    assert.equal(L.needsRun(entry, pr, ev('coveralls'), opts).needed, false);
    assert.equal(L.needsRun(entry, pr, ev('arner', 1000), opts).needed, false);
    assert.equal(L.needsRun(entry, pr, ev('github-actions[bot]'), opts).needed, false);
    assert.equal(L.needsRun(entry, pr, [{ kind: 'review', author: 'some-app', authorType: 'Bot', at: 2000 }], opts).needed, false);
  }],
  ['hourly limit', () => {
    assert.equal(L.isEligible({ ...entry, lastRunAt: now - 59 * min }, now, 60), false);
    assert.equal(L.isEligible({ ...entry, lastRunAt: now - 60 * min }, now, 60), true);
    assert.equal(L.isEligible({ ...entry, status: 'running' }, now, 60), false);
    assert.equal(L.isEligible({ ...entry, needsRun: false }, now, 60), false);
    for (const status of ['merged', 'closed']) assert.equal(L.isEligible({ ...entry, status, manual: true }, now, 60), false, `${status} never runs`);
    assert.equal(L.pickNext([{ ...entry, key: 'm', status: 'merged' }], now, 60), null, 'a merged PR is never picked');
    assert.equal(L.isEligible({ ...entry, ended: { moved: {} }, manual: true }, now, 60), false, 'a reopened PR waits until what was put away is back');
    assert.equal(L.nextEligibleAt({ ...entry, lastRunAt: 1000 }, 60), 1000 + 3600000);
    assert.equal(L.nextEligibleAt(entry, 60), null);
  }],
  ['one at a time, oldest change first', () => {
    const a = { ...entry, key: 'a', changedAt: 20 };
    const b = { ...entry, key: 'b', changedAt: 10 };
    assert.equal(L.pickNext([a, b], now, 60), 'b');
    assert.equal(L.pickNext([a, { ...b, status: 'running' }], now, 60), null);
  }],
  ['mode by association', () => {
    const trusted = ['OWNER', 'MEMBER', 'COLLABORATOR'];
    assert.equal(L.chooseMode('MEMBER', trusted), 'auto');
    assert.equal(L.chooseMode('FIRST_TIME_CONTRIBUTOR', trusted), 'default');
    const cfg = { trustedAssociations: trusted, allowAuthors: ['Syn'] };
    const by = (author, association) => L.authorBlocked({ author, association }, cfg, 'liran');
    assert.deepEqual(['FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'NONE', 'CONTRIBUTOR', 'MEMBER'].map((a) => by('x', a)), [true, true, true, false, false],
      'only an author with no commit in the repo is blocked');
    assert.deepEqual([by('syn', 'NONE'), by('liran', 'NONE'), L.authorBlocked({ author: 'x', association: 'NONE' }, { trustedAssociations: ['NONE'] }, 'liran')], [false, false, false],
      'an allowed author (any case), his own PR, and a trusted association are not');
  }],
  ['claude config in diff', () => {
    assert.deepEqual(L.touchesClaudeConfig(['a/.claude/settings.json', '.mcp.json', 'src/x.go', 'docs/CLAUDE.md']), ['a/.claude/settings.json', '.mcp.json']);
    assert.deepEqual(L.touchesClaudeConfig(['.claude', 'sub/.claude', '.claudex/a', 'x.claude', 'a.mcp.json', 'b/.mcp.json']), ['.claude', 'sub/.claude', 'b/.mcp.json']);
  }],
  ['folder settings problems', () => {
    const p = (settings, extra = {}) => L.folderSettingsProblems({ settings, settingsLocal: null, hasMcpJson: false, ...extra });
    const bash = p({ permissions: { allow: ['Read', 'Bash(go test:*)'] } });
    assert.equal(bash.length, 1);
    assert.match(bash[0], /Bash\(go test:\*\)/);
    assert.equal(p({ hooks: {} }).length, 1);
    assert.deepEqual(p({ permissions: { allow: ['Grep(src/**)'] } }), []);
    assert.deepEqual(p(null), []);
    assert.equal(p(null, { hasMcpJson: true }).length, 1);
    assert.equal(p({ enableAllProjectMcpServers: true }).length, 1);
  }],
  ['session match', () => {
    const clone = '~/workspace/chaguar-committer';
    const row = (id, name, path, at) => ({ session_id: id, custom_name: name, project_path: path, updated_at: at });
    const rows = [
      row('old', 'PR 933 audit', clone + '.sdlr', '2026-12-01 10:00:00'),
      row('new', 'review pr #933', clone, '2026-12-05 10:00:00'),
      row('other', 'PR 9331', clone, '2026-12-06 10:00:00'),
      row('common', 'PR 933', '~/workspace/chaguar-common', '2026-12-06 11:00:00'),
    ];
    assert.equal(L.matchSession(rows, { number: 933, clonePath: clone }).session_id, 'new');
    assert.equal(L.matchSession(rows.slice(0, 1), { number: 933, clonePath: clone }).session_id, 'old');
    assert.equal(L.matchSession(rows.slice(2), { number: 933, clonePath: clone }), null);
  }],
  ['agent-approved: only at the commit it reviewed, with no run due, while Liran has not approved that commit', () => {
    const e = { status: 'reviewed', agentApproved: true, agentApprovedSha: 'h1', lastReviewedSha: 'h1', needsRun: false, myApprovedSha: null };
    assert.equal(L.agentApproved(e), true);
    for (const [over, why] of [[{ agentApproved: false }, 'the agent would not'], [{ agentApproved: undefined }, 'reviewed before the verdict existed'],
      [{ lastReviewedSha: 'h2' }, 'judged at an older commit'], [{ needsRun: true }, 'new commits wait for a run'], [{ myApprovedSha: 'h1' }, 'Liran approved it'],
      [{ status: 'merged' }, 'merged']]) assert.equal(L.agentApproved({ ...e, ...over }), false, why);
    assert.equal(L.agentApproved({ ...e, myApprovedSha: 'h0' }), true, 'his approval of an older commit does not count');
    assert.deepEqual(L.validateDesired({ ...PRIO, agentApproved: 'yes', comments: [] }, L.tagOrigins(null, null), new Set(), new Map()).errors, ['"agentApproved" must be true or false']);
    // Approved means nits and suggestions only (#919, #968, #991 were approved with a fresh Minor in the same review).
    const anchors = new Map([['a.go', { RIGHT: new Map([[2, 0]]), LEFT: new Map() }]]);
    const live = { id: 'r', body: '', comments: [{ id: 'c1', path: 'a.go', line: 2, body: '⚠️ **Major** 🔴: kept' }, { id: 'c2', path: 'a.go', line: 2, body: 'his: ⚠️ **Minor**: x' }] };
    const tagged = L.tagOrigins(live, { id: 'r', body: '', comments: [live.comments[0]] });
    const v = (comments, removed, o = {}) => L.validateDesired({ ...PRIO, agentApproved: true, comments, removed, audit: removed?.length ? [] : [{ id: 'c2', verdict: 'agree' }], ...o }, tagged, new Set(['t1']), anchors);
    const errs = (...a) => (v(...a).errors ?? []).join();
    assert.match(errs([{ path: 'a.go', line: 2, body: '⚠️ **Minor** 🟡: new' }], [{ id: 'c2', reason: 'r' }]), /"agentApproved" is true, but the draft has a Minor or worse finding \(a\.go:2\)/, 'a new Minor');
    assert.match(errs([{ id: 'c1' }], [{ id: 'c2', reason: 'r' }]), /finding \(a\.go:2\)/, 'an agent comment it keeps');
    assert.match(errs([], [], { audit: [{ id: 'c2', verdict: 'agree' }] }), /finding \(a\.go:2\)/, 'his Minor, left in the draft');
    assert.match(errs([{ replyTo: 't1', body: '**Critical**: still open' }], [{ id: 'c2', reason: 'r' }]), /thread t1/, 'a reply');
    assert.equal(v([{ id: 'c1', body: '⚠️ **Nit** 🔵: smaller' }, { path: 'a.go', body: '⚠️ **Nit**: x' }], [{ id: 'c2', reason: 'r' }]).ok, true, 'nits only: approved');
    assert.equal(v([], [{ id: 'c2', reason: 'r' }]).ok, true, 'c1 left out is deleted: nothing stands');
    assert.equal(v([{ path: 'a.go', line: 2, body: '⚠️ **Minor**: new' }], [], { agentApproved: false }).ok, true, 'not approved: any finding');
    // Published findings (#919: five open threads, the author silent, and still approved).
    const me = 'liran-funaro';
    const th = (id, bodies, o = {}) => ({ id, path: 'ci.yml', line: 116, isResolved: false, isOutdated: false,
      comments: { nodes: bodies.map(([who, body], i) => ({ id: `${id}c${i}`, author: { login: who }, body })) }, ...o });
    const threads = [
      th('t1', [[me, 'minor: add -race to the Makefile']]),
      th('t2', [[me, '<sub>🤖 AI-generated</sub>\n\n(line 40) ⚠️ **Major** 🔴: x\n\n<sub>🤖 AI-added context:</sub>\n\nmore']]),
      th('t3', [[me, '⚠️ **Minor** 🟡: answered'], ['author', 'done']]),
      th('t4', [[me, '⚠️ **Nit** 🔵: a nit']]),
      th('t5', [[me, 'Minor: resolved']], { isResolved: true }),
      th('t6', [[me, 'Minor: on old code']], { isOutdated: true }),
      th('t7', [['author', 'Minor: their own note']]),
      th('t8', [[me, '⚠️ **Minor**: in the draft']]),
      th('t9', [[me, 'Is this a minor point? no rating']]),
      th('t10', [[me, '⚠️ **Minor** 🟡: x'], [me, '<sub>🤖 AI-generated</sub>\n\nStill open.']]),
    ];
    assert.deepEqual(L.openFindings(threads, me, new Set(['t8c0'])).map((t) => t.id), ['t1', 't2', 't10'],
      'his and the agent\'s rated Minor or worse, open, current and unanswered; not answered, resolved, outdated, nits, others\', the draft\'s or unrated');
    const pub = (o) => L.validateDesired({ ...PRIO, agentApproved: true, comments: [], audit: [] }, L.tagOrigins(null, null), new Set(), new Map(), '', o);
    assert.match((pub({ openFindings: L.openFindings(threads, me) }).errors ?? []).join(), /published findings rated Minor or worse are still open with no answer from the author \(thread t1 at ci\.yml:116, /);
    assert.equal(pub({ openFindings: [] }).ok, true, 'none open: approved');
  }],
  ['recover running on start', () => {
    const s = L.recoverOnStart({ repos: {}, prs: { k: { status: 'running', runStartedAt: 5 }, j: { status: 'slow', runStartedAt: 9, recoverFrom: 3 }, i: { status: 'done' } } });
    assert.equal(s.prs.k.status, 'waiting');
    assert.deepEqual([s.prs.k.statusDetail, s.prs.k.needsRun, s.prs.k.manual], ['', true, 'restart'], 're-queued, past the hourly limit');
    assert.equal(L.pickNext(Object.values(s.prs).map((e, i) => ({ key: 'x' + i, lastRunAt: 1e12, ...e })), 1e12 + 1, 60), 'x0', 'and runs next, though it ran a moment ago');
    assert.deepEqual([s.prs.k.recoverFrom, s.prs.j.recoverFrom, s.prs.i.recoverFrom], [5, 3, undefined], 'an earlier unsettled recovery is kept');
    assert.equal(s.prs.j.status, 'waiting');
    assert.equal(s.prs.i.status, 'done');
  }],
  ['a PR that carries another open PR\'s commits depends on it, until it no longer carries them', () => {
    const pr = (number, commits) => ({ number, commits });
    const nums = (a, open, prev) => L.dependsOn(a, open, prev).map((d) => [d.number, d.commits.join(''), d.open]);
    const base = pr(737, ['a']);
    const stacked = pr(744, ['a', 'b']);
    assert.deepEqual(nums(stacked, [base, stacked]), [[737, 'a', true]], 'branched off #737: depends on it');
    assert.deepEqual(nums(base, [base, stacked]), [], 'the one depended on depends on nothing');
    const moved = pr(737, ['a', 'c']); // #737 got a new commit after #744 branched off it
    assert.deepEqual([nums(stacked, [moved, stacked]), nums(moved, [moved, stacked])], [[[737, 'a', true]], []], 'diverged: the older PR is depended on');
    assert.deepEqual(nums(pr(9, ['a']), [pr(8, ['a'])]), [], 'the same commits: a duplicate, not a dependency');
    assert.deepEqual(nums(pr(9, ['x']), [base]), [], 'nothing shared');
    assert.deepEqual(nums(pr(9, []), [base]), [], 'no commits known');
    const prev = L.dependsOn(stacked, [base, stacked]);
    assert.deepEqual(nums(stacked, [stacked], prev), [[737, 'a', false]], 'squash-merged, not rebased yet: still carries a');
    assert.deepEqual(nums(pr(744, ['b2']), [pr(744, ['b2'])], prev), [], 'rebased onto the base: ready');
    assert.deepEqual(nums(pr(744, ['b']), [base, pr(744, ['b'])], prev), [], 'rebased away from an open #737: ready');
  }],
  ['manual: first in the queue, past the hourly limit', () => {
    const a = { ...entry, key: 'a', changedAt: 10 };
    const m = { ...entry, key: 'm', changedAt: 20, lastRunAt: now - 5 * min, manual: true };
    assert.equal(L.isEligible({ ...m, manual: false }, now, 60), false);
    assert.equal(L.isEligible(m, now, 60), true);
    assert.equal(L.pickNext([a, m], now, 60), 'm');
    assert.equal(L.pickNext([a, { ...m, manual: false }], now, 60), 'a');
  }],
  ['rank turn: a reviewed PR with no priority, its session, no review due, and no failure in the last hour', () => {
    const r = { key: 'r', status: 'reviewed', needsRun: false, sessionId: 's' };
    assert.equal(L.pickRank([r], now), 'r');
    for (const [over, why] of [[{ priority: 'P2', effort: 'easy', labels: [] }, 'ranked and labelled'], [{ status: 'merged' }, 'merged'], [{ status: 'closed' }, 'closed'],
      [{ ended: { moved: {} } }, 'reopened, not put back yet'], [{ sessionId: null }, 'no session'], [{ needsRun: true }, 'a review is due, and ranks it'],
      [{ status: 'waiting' }, 'waiting'], [{ status: 'failed' }, 'failed'], [{ rankFailedAt: now - 59 * min }, 'a rank turn failed in the last hour']]) {
      assert.equal(L.needsRank({ ...r, ...over }, now), false, why);
    }
    assert.equal(L.needsRank({ ...r, rankFailedAt: now - 60 * min }, now), true, 'an hour after a failure');
    assert.equal(L.needsRank({ ...r, priority: 'P9' }, now), true, 'an invalid priority is none');
    assert.equal(L.needsRank({ ...r, priority: 'P2', priorityScale: 'old' }, now, 'new'), true, 'ranked on an older scale: asked again');
    assert.equal(L.needsRank({ ...r, priority: 'P2' }, now, 'new'), true, 'ranked before scales had an id: asked again');
    const done = { ...r, priority: 'P2', priorityScale: 'new', effort: 'hard' };
    assert.equal(L.needsRank({ ...done, labels: ['bug'] }, now, 'new'), false, 'ranked on this scale, with effort and labels');
    assert.equal(L.needsRank(done, now, 'new'), true, 'no labels picked yet: asked for them');
    assert.equal(L.needsRank({ ...done, labeled: ['P2'] }, now, 'new'), false, 'already labelled: not asked');
    for (const effort of [undefined, 'trivial']) assert.equal(L.needsRank({ ...done, effort, labels: [] }, now, 'new'), true, `effort ${effort}: asked for it`);
    assert.equal(L.pickRank([{ ...r, priority: 'P1', effort: 'easy', labels: [] }, { ...r, key: 'q' }], now), 'q');
    assert.equal(L.pickRank([r, { ...entry, key: 'b', status: 'running' }], now), null, 'one at a time');
    assert.deepEqual(L.priorityErrors({ priority: 'P1', priorityWhy: 'a race' }), []);
    assert.deepEqual(L.effortErrors({ effort: 'hard', effortWhy: 'a lock order' }), []);
    assert.equal(L.effortErrors({ effort: 'medium' }).length, 1, 'no why');
    for (const effort of ['Easy', 'light', 2, undefined]) assert.match(L.effortErrors({ effort, effortWhy: 'w' }).join(), /"effort": one of "easy", "medium", "hard"/, String(effort));
    const shape = (d) => L.validateDesired({ ...PRIO, comments: [], ...d }, L.tagOrigins(null, null), new Set(), new Map()).errors ?? [];
    assert.deepEqual(shape({ effort: undefined, effortWhy: undefined }), [], 'a review block without effort is valid: the rank turn asks for it');
    assert.deepEqual(shape({ effort: 'huge' }), ['the block needs "effort": one of "easy", "medium", "hard"'], 'but one it has must be valid');
    assert.deepEqual(L.priorityErrors([]), ['the block must be a JSON object']);
    assert.equal(L.priorityErrors({ priority: 'P4' }).length, 2);
  }],
  ['the transcript\'s newest assistant text after a time, and the run\'s session', () => {
    const at = (t) => new Date(t).toISOString();
    const jsonl = [
      { type: 'assistant', timestamp: at(100), message: { content: [{ type: 'text', text: 'old' }] } },
      { type: 'user', timestamp: at(300), message: { content: 'go' } },
      { type: 'assistant', timestamp: at(400), message: { content: [{ type: 'text', text: 'mid' }] } },
      { type: 'assistant', timestamp: at(500), isSidechain: true, message: { content: [{ type: 'text', text: 'sub-agent' }] } },
      { type: 'assistant', timestamp: at(600), message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'new' }] } },
      { type: 'assistant', timestamp: at(700), message: { content: [{ type: 'tool_use' }] } },
    ].map((x) => JSON.stringify(x)).join('\n') + '\nnot json\n';
    assert.equal(L.lastAssistantText(jsonl, 200), 'new');
    assert.equal(L.lastAssistantText(jsonl, 600), null);
    const rows = [
      { session_id: 'a', project_path: '/w', created_at: '2026-12-06 11:59:00' },
      { session_id: 'b', project_path: '/w', created_at: '2026-12-06 12:00:05' },
      { session_id: 'c', project_path: '/other', created_at: '2026-12-06 12:00:09' },
    ];
    assert.equal(L.runSession(rows, { sessionId: 'a', folder: '/w', since: now }).session_id, 'a');
    assert.equal(L.runSession(rows, { sessionId: null, folder: '/w', since: now }).session_id, 'b');
    assert.equal(L.runSession(rows, { sessionId: null, folder: '/w', since: now + 60000 }), null);
  }],
  ['slow after an hour', () => {
    assert.equal(L.statusFor({ status: 'running', runStartedAt: now - 80 * min }, now), 'slow (1h20m)');
    assert.equal(L.statusFor({ status: 'running', runStartedAt: now - 65 * min }, now), 'slow (1h05m)');
    assert.equal(L.statusFor({ status: 'running', runStartedAt: now - 10 * min }, now), 'running');
  }],
  ['folder settings: command-running keys', () => {
    const p = (settings) => L.folderSettingsProblems({ settings, settingsLocal: null, hasMcpJson: false });
    assert.equal(p({ statusLine: { type: 'command', command: 'x' } }).length, 1);
    assert.equal(p({ apiKeyHelper: 'x' }).length, 1);
    assert.equal(p({ enabledMcpjsonServers: ['a'] }).length, 1);
    assert.deepEqual(p({ env: { A: '1' } }), []);
  }],
  ['origins', () => {
    const c = (id, body) => ({ id, threadId: 't' + id, path: 'x.go', line: 1, side: 'RIGHT', startLine: null, startSide: null, originalLine: 1, body });
    const posted = { id: 'r', body: 'B', comments: [c('c1', 'a'), c('c2', 'b'), c('c4', 'gone')] };
    const live = { id: 'r', body: 'B', comments: [c('c1', 'a'), c('c2', 'B'), c('c3', 'new')] };
    const t = L.tagOrigins(live, posted);
    assert.deepEqual(t.comments.map((x) => x.origin), ['agent', 'liran-edited', 'liran-added']);
    assert.deepEqual(t.deleted.map((x) => x.id), ['c4']);
    assert.equal(L.tagOrigins({ ...live, body: 'his' }, posted).body, 'his', 'the live body passes through as information');
    assert.ok(!('bodyOrigin' in t));
    const n = L.tagOrigins(live, null);
    assert.ok(n.comments.every((x) => x.origin === 'liran-added'));
    const gone = L.tagOrigins(null, posted);
    assert.equal(gone.comments.length, 0);
    assert.equal(gone.deleted.length, 3);
  }],
  ['origins: a comment of Liran\'s that the agent kept stays his', () => {
    const c = (id, body, extra = {}) => ({ id, threadId: 't' + id, path: 'x.go', line: 1, body, ...extra });
    const posted = { id: 'r', body: 'his body', comments: [c('c1', 'his', { liran: true }), c('c2', 'mine'), c('c3', 'his gone', { liran: true })] };
    const t = L.tagOrigins({ id: 'r', body: 'his body', comments: [c('c1', 'his'), c('c2', 'mine')] }, posted);
    assert.deepEqual(t.comments.map((x) => x.origin), ['liran-added', 'agent']);
    assert.deepEqual(t.deleted.map((x) => x.id), ['c3']);
  }],
  ['markAgentText: the agent\'s text is marked as written; his own, and the context under it, are not', () => {
    const A = '<sub>🤖 AI-generated</sub>';
    const E = '<sub>🤖 AI-generated, edited by Liran</sub>';
    const C = '<sub>🤖 AI-added context:</sub>';
    const c = (id, body) => ({ id, path: 'a.go', line: 1, body });
    const live = { id: 'r', body: '', comments: [c('a1', 'mine'), c('a2', `his edit\n\n${C}\n\nwhy`), c('h1', 'his'), c('a3', `${A}\n\nkept`)] };
    const was = { id: 'r', body: '', comments: [c('a1', 'mine'), { ...c('a2', 'mine, first') }, { ...c('h1', 'his'), liran: true }, c('a3', `${A}\n\nkept`)] };
    const plan = { threads: [{ path: 'a.go', body: 'new' }], replies: [{ threadId: 't', body: 'answer' }], edits: [{ id: 'h1', body: `his\n\n${C}\n\nmore` }], deletes: [] };
    const m = L.markAgentText(plan, L.tagOrigins(live, was));
    assert.deepEqual([m.threads[0].body, m.replies[0].body], [`${A}\n\nnew`, `${A}\n\nanswer`], 'new threads and replies');
    assert.deepEqual(m.edits, [{ id: 'h1', body: `his\n\n${C}\n\nmore` }, { id: 'a1', body: `${A}\n\nmine` }, { id: 'a2', body: `${E}\n\nhis edit\n\n${C}\n\nwhy` }],
      'his comment and its context as the audit wrote them; the legacy draft\'s unmarked AI comments marked, the context kept; a3 already is');
    assert.deepEqual(plan.edits.length, 1, 'the plan it was given is unchanged');
    const since = L.markAgentText({ ...plan, edits: [] }, L.tagOrigins(live, { ...was, marked: true }));
    assert.deepEqual(since.edits, [], 'in a draft marked as written, an unmarked one is one he unmarked');
  }],
  ['the bot mark: added to AI text only, on top, never twice, and the variant follows the origin', () => {
    const A = '<sub>🤖 AI-generated</sub>';
    const E = '<sub>🤖 AI-generated, edited by Liran</sub>';
    assert.equal(L.withMark('a point', 'agent'), `${A}\n\na point`);
    assert.equal(L.withMark('a point', 'liran-edited'), `${E}\n\na point`);
    assert.equal(L.withMark('his point', 'liran-added'), 'his point', "Liran's own comment gets none");
    assert.equal(L.withMark(`his ${A} copy`, 'liran-added'), `his ${A} copy`, 'and his text is left exactly as it is');
    for (const o of ['agent', 'liran-edited']) assert.equal(L.withMark(L.withMark('x\n', o), o), L.withMark('x\n', o), `idempotent: ${o}`);
    assert.equal(L.withMark(`${A}\n\na point`, 'liran-edited'), `${E}\n\na point`, 'one variant replaces the other');
    assert.equal(L.withMark(`${E}\r\n\r\na point`, 'agent'), `${A}\n\na point`, 'also after a web edit (CRLF)');
    assert.equal(L.withMark(`a point\n\n${A}`, 'agent'), `${A}\n\na point`, 'a mark at the foot, from before, moves to the top');
    assert.equal(L.withMark(`a\n\n${A}\n\nmore\n\n${A}`, 'agent'), `${A}\n\na\n\nmore`, 'a mark in the middle is not kept twice');
    assert.equal(L.stripMark(`${E}\n\na point`), 'a point');
    assert.equal(L.stripMark(`a point\n\n${E}`), 'a point', 'at the foot too');
    assert.equal(L.stripMark(`${A}\n\n\`\`\`suggestion\nx\n\`\`\``), '```suggestion\nx\n```', 'the body under it is kept whole');
    assert.equal(L.stripMark('no mark'), 'no mark');
    assert.equal(L.reviewBody('Please split it.'), `${L.DISCLOSURE}\n\nPlease split it.`);
    assert.equal(L.reviewBody(''), '', 'no PR summary, no body: the marked comments and replies say it all');
    assert.equal(L.reviewBody('  \n'), '');
    assert.equal(L.reviewBody('', 'his own words'), 'his own words', 'a body Liran started by hand is kept, as his');
    assert.equal(L.reviewBody('sum', 'his own words'), `${L.DISCLOSURE}\n\nsum\n\nhis own words`);
    assert.match(L.DISCLOSURE, /^🤖 This review was written by an AI agent \(Claude\) and posted automatically from Liran's account\. Comments marked 🤖 are AI-generated\.$/);
  }],
  ['the AI-added context: under his text, marked, replaced each time, removed without one, and his text untouched', () => {
    const C = '<sub>🤖 AI-added context:</sub>';
    const his = 'We need a test for the 409 path.\n\n```go\nx := 1\n```';
    assert.equal(L.withContext(his, 'see a.go:12'), `${his}\n\n${C}\n\nsee a.go:12`, 'his text, then the marked context');
    assert.equal(L.withContext(L.withContext(his, 'see a.go:12'), 'see a.go:12'), L.withContext(his, 'see a.go:12'), 'idempotent');
    assert.equal(L.withContext(L.withContext(his, 'old'), 'new'), `${his}\n\n${C}\n\nnew`, 'the new context replaces the old');
    assert.equal(L.withContext(L.withContext(his, 'old')), his, 'none removes it');
    assert.equal(L.withContext(L.withContext(his, 'old'), '  \n'), his, 'nor does a blank one');
    assert.equal(L.withContext(his), his, 'and nothing to remove changes nothing');
    assert.equal(L.stripContext(`${his}\r\n\r\n${C}\r\n\r\nold\r\nmore`), his, 'after a web edit (CRLF)');
    assert.equal(L.withContext(`${his}\r\n\r\n${C}\r\n\r\nold`, 'new'), `${his}\n\n${C}\n\nnew`);
    assert.equal(L.stripContext(his), his);
    const marked = L.withMark(L.withContext('his edit', 'ctx'), 'liran-edited');
    assert.equal(marked, `<sub>🤖 AI-generated, edited by Liran</sub>\n\nhis edit\n\n${C}\n\nctx`, 'the bot mark keeps the context');
    assert.equal(L.withMark(L.withContext(his, 'ctx'), 'liran-added'), L.withContext(his, 'ctx'), 'his own gets no bot mark');
    assert.equal(L.ownText(marked), 'his edit', 'his text alone: no mark, no context');
  }],
  ['origins: his comment with context is still his, and the agent sees it without the context', () => {
    const C = '<sub>🤖 AI-added context:</sub>';
    const c = (id, body, extra = {}) => ({ id, threadId: 't' + id, path: 'x.go', line: 1, body, ...extra });
    // As write leaves posted.json after an audit: his comments marked liran, with the context in their bodies.
    const posted = { id: 'r', body: '', comments: [c('c1', 'mine'), c('c2', `his edit\n\n${C}\n\nctx`, { liran: true, edited: true }), c('c3', `his\n\n${C}\n\nctx`, { liran: true })] };
    const live = { id: 'r', body: '', comments: [c('c1', 'mine'), c('c2', `his edit\n\n${C}\n\nctx`), c('c3', `his\n\n${C}\n\nctx`), c('c4', `new\n\n${C}\n\nx`)] };
    const t = L.tagOrigins(live, posted);
    assert.deepEqual(t.comments.map((x) => [x.id, x.origin, x.body]), [['c1', 'agent', 'mine'], ['c2', 'liran-edited', 'his edit'], ['c3', 'liran-added', 'his'], ['c4', 'liran-added', 'new']]);
    assert.equal(t.withContext.c3, `his\n\n${C}\n\nctx`, 'the body with its context is kept for the write');
    // posted.json from before the context (the agent's comment, unmarked): the context is no edit of Liran's.
    const before = L.tagOrigins({ id: 'r', body: '', comments: [c('c1', `mine\n\n${C}\n\nctx`)] }, { id: 'r', body: '', comments: [c('c1', 'mine')] });
    assert.equal(before.comments[0].origin, 'agent', 'compared by its own text');
  }],
  ['origins: the mark is invisible to tagging, and an agent comment Liran edited stays liran-edited', () => {
    const c = (id, body, extra = {}) => ({ id, threadId: 't' + id, path: 'x.go', line: 1, body, ...extra });
    const posted = { id: 'r', body: '', comments: [c('c1', 'mine'), c('c2', 'his edit', { liran: true, edited: true }), c('c3', 'his', { liran: true }), c('c4', 'his old', { liran: true })] };
    const live = { id: 'r', body: '', comments: [c('c1', 'mine\n\n<sub>🤖 AI-generated</sub>'), c('c2', 'his edit'), c('c3', 'his'), c('c4', 'his new')] };
    const t = L.tagOrigins(live, posted);
    assert.deepEqual(t.comments.map((x) => [x.id, x.origin, x.body]), [['c1', 'agent', 'mine'], ['c2', 'liran-edited', 'his edit'], ['c3', 'liran-added', 'his'], ['c4', 'liran-added', 'his new']],
      'a marked agent comment is still the agent\'s, shown without the mark; an edit of his own comment is still his');
  }],
  ['origins: a file-level comment is tagged by id and body like any other', () => {
    const f = (id, body) => ({ id, threadId: 't' + id, path: 'x.go', line: null, side: 'RIGHT', startLine: null, startSide: null, originalLine: null, subjectType: 'FILE', body });
    const t = L.tagOrigins({ id: 'r', body: '', comments: [f('f1', 'a'), f('f2', 'B')] }, { id: 'r', body: '', comments: [f('f1', 'a'), f('f2', 'b'), f('f3', 'c')] });
    assert.deepEqual(t.comments.map((x) => [x.id, x.origin, x.subjectType, x.line]), [['f1', 'agent', 'FILE', null], ['f2', 'liran-edited', 'FILE', null]]);
    assert.deepEqual(t.deleted.map((x) => x.id), ['f3']);
  }],
  ['a fresh block needs a brief; an older one keeps the last; the PR summary may be empty', () => {
    const val = (d, o) => L.validateDesired({ priority: 'P2', priorityWhy: 'w', comments: [], ...d }, L.tagOrigins(null, null), new Set(), new Map(), 'last sum', o);
    assert.match(val({}).errors.join(), /the review block needs "brief"/);
    assert.match(val({ brief: '  ' }).errors.join(), /the review block needs "brief"/);
    assert.match(val({ brief: 3 }).errors.join(), /"brief" must be a string/);
    const ok = val({ brief: 'b', body: '' });
    assert.deepEqual([ok.ok, ok.plan.brief, ok.plan.summary], [true, 'b', ''], 'an empty PR summary stays empty');
    const old = val({}, { saved: true, previousBrief: 'last brief' });
    assert.deepEqual([old.ok, old.plan.brief, old.plan.summary], [true, 'last brief', 'last sum'], 'a block given earlier without either keeps both');
    assert.match(val({ brief: 3 }, { saved: true }).errors.join(), /"brief" must be a string/, 'one it has must be a string');
  }],
  ['last json fence wins', () => {
    const text = 'x\n```go\nfunc main() {}\n```\n```json\n{"body":"old"}\n```\nmid\n```json\n{"body":"new"}\n```\nbye';
    assert.deepEqual(L.extractReviewBlock(text), { body: 'new' });
    assert.equal(L.extractReviewBlock('no fence here'), null);
  }],
  ['json block with a fence inside a body', () => {
    const text = 'intro\n```json\n{"body":"fix:\\n```suggestion\\nfoo\\n```\\ndone"}\n```\ntrailing';
    assert.equal(L.extractReviewBlock(text).body, 'fix:\n```suggestion\nfoo\n```\ndone');
  }],
  ['the agent\'s body is the summary, whatever the live body', () => {
    const r = L.validateDesired({ ...PRIO, body: 'hello', comments: [] }, L.tagOrigins(null, null), new Set(), new Map());
    for (const labels of ['bug', [1]]) assert.deepEqual(L.validateDesired({ ...PRIO, labels, comments: [] }, L.tagOrigins(null, null), new Set(), new Map()).errors, ['"labels" must be an array of label names']);
    assert.deepEqual(L.validateDesired({ ...PRIO, labels: ['bug'], comments: [] }, L.tagOrigins(null, null), new Set(), new Map()).ok, true);
    assert.equal(r.ok, true);
    assert.equal(r.plan.summary, 'hello');
    assert.ok(!('body' in r.plan) && !('bodyChange' in r.plan));
    const his = L.tagOrigins({ id: 'r', body: 'his body', comments: [] }, null);
    assert.equal(L.validateDesired({ ...PRIO, body: 'mine', comments: [] }, his, new Set(), new Map()).plan.summary, 'mine', 'no bodyReason needed');
    assert.equal(L.validateDesired({ ...PRIO, comments: [] }, his, new Set(), new Map()).plan.summary, '', 'his body is never copied in');
    assert.equal(L.validateDesired({ ...PRIO, comments: [] }, his, new Set(), new Map(), 'last run').plan.summary, 'last run',
      'a block with no body keeps the last summary');
    assert.equal(L.validateDesired({ ...PRIO, body: 'new', comments: [] }, his, new Set(), new Map(), 'last run').plan.summary, 'new');
  }],
  ['the block carries a priority, P0 to P3, and one sentence on why', () => {
    const v = (d, o) => L.validateDesired({ comments: [], brief: 'b', ...d }, L.tagOrigins(null, null), new Set(), new Map(), '', o);
    for (const priority of ['P0', 'P1', 'P2', 'P3']) assert.equal(v({ priority, priorityWhy: 'why' }).ok, true, priority);
    const errs = (d, o) => { const r = v(d, o); assert.equal(r.ok, false, JSON.stringify(d)); return r.errors.join('; '); };
    assert.match(errs({ priorityWhy: 'why' }), /needs "priority": one of "P0", "P1", "P2", "P3"/, 'missing');
    for (const priority of ['P4', 'p1', 'high', 1, '']) assert.match(errs({ priority, priorityWhy: 'why' }), /"priority"/, String(priority));
    assert.match(errs({ priority: 'P1' }), /needs "priorityWhy"/, 'no why');
    assert.match(errs({ priority: 'P1', priorityWhy: '  ' }), /needs "priorityWhy"/, 'a blank why');
    assert.equal(v({}, { saved: true }).ok, true, 'an older block may lack both');
    assert.match(errs({ priority: 'P9', priorityWhy: 'x' }, { saved: true }), /"priority"/, 'but one it has must be valid');
    assert.match(errs({ priority: 'P1' }, { saved: true }), /"priorityWhy"/);
  }],
  ['release of the old "update body" holds', () => {
    const s = L.releaseBodyBug({ repos: {}, prs: {
      a: { status: 'failed', needsRun: false, statusDetail: 'partial write — backup at /x; "update body" failed after 1 change(s) landed. Check the draft' },
      b: { status: 'failed', statusDetail: 'write failed, nothing written (retried on a later poll): update body failed after 0 successful mutation(s): gh: x' },
      c: { status: 'failed', statusDetail: 'partial write — backup at /x; "delete d1" failed after 1 change(s) landed.' },
      d: { status: 'failed', statusDetail: 'agent call failed (401)' },
    } });
    for (const k of ['a', 'b']) {
      assert.deepEqual([s.prs[k].status, s.prs[k].needsRun, s.prs[k].rebuildPosted], ['failed', true, true], k);
      assert.doesNotMatch(s.prs[k].statusDetail, /^partial write|update body"? failed/, k);
    }
    assert.match(s.prs.c.statusDetail, /^partial write/);
    assert.equal(s.prs.c.rebuildPosted, undefined);
    assert.equal(s.prs.d.rebuildPosted, undefined);
  }],
  ['diff anchors on odd diffs', () => {
    const patch = [
      'diff --git a/old.go b/new.go', 'similarity index 90%', 'rename from old.go', 'rename to new.go',
      'index 1..2 100644', '--- a/old.go', '+++ b/new.go', '@@ -1,3 +1,4 @@', ' package a', '-var x = 1', '+var x = 2', '+var y = 3', ' func f() {}',
      '\\ No newline at end of file',
      'diff --git a/gone.go b/gone.go', 'deleted file mode 100644', 'index 3..0', '--- a/gone.go', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-line one', '-line two',
      'diff --git a/img.png b/img.png', 'index 4..5 100644', 'Binary files a/img.png and b/img.png differ',
      'diff --git a/m.go b/m.go', '--- a/m.go', '+++ b/m.go', '@@ -10,2 +10,2 @@', '--- a dashed line', '+++ plus line', '',
    ].join('\n');
    const a = L.diffAnchors(patch);
    assert.deepEqual([...a.get('new.go').RIGHT.keys()], [1, 2, 3, 4]);
    assert.deepEqual([...a.get('new.go').LEFT.keys()], [1, 2, 3]);
    assert.ok(!a.has('old.go'));
    assert.deepEqual([...a.get('gone.go').LEFT.keys()], [1, 2]);
    assert.equal(a.get('gone.go').RIGHT.size, 0);
    assert.ok(!a.has('img.png'));
    assert.deepEqual([...a.get('m.go').RIGHT.keys()], [10]);
    assert.deepEqual([...a.get('m.go').LEFT.keys()], [10]);
  }],
  ['diff anchors carry their hunk', () => {
    const a = L.diffAnchors(['diff --git a/x.go b/x.go', '--- a/x.go', '+++ b/x.go', '@@ -1,2 +1,2 @@', ' a', '+b', '@@ -20,1 +20,1 @@', ' c'].join('\n')).get('x.go');
    assert.deepEqual([...a.RIGHT], [[1, 0], [2, 0], [20, 1]]);
  }],
  ...(() => {
    const c = (id, body, extra = {}) => ({ id, threadId: 't' + id, path: 'x.go', line: 5, side: 'RIGHT', startLine: null, startSide: null, originalLine: 5, body, ...extra });
    const tagged = (over = {}) => ({
      body: 'review', deleted: [],
      comments: [c('c1', 'mine', { origin: 'agent' }), c('c2', 'edited by L', { origin: 'liran-edited' }), c('c3', 'added by L', { origin: 'liran-added' }), c('c5', 'old', { origin: 'liran-added', line: null, originalLine: 12 })],
      ...over,
    });
    const ids = new Set(['tc1', 'tc2', 'tc3', 'tc5']);
    const anchors = new Map([['x.go', { RIGHT: new Map([[5, 0], [6, 0], [7, 0], [20, 1]]), LEFT: new Map([[5, 0]]) }]]);
    // A block that gives no audit agrees with each of Liran's comments it leaves as they are.
    const agreeAll = (d, t) => {
      const touched = new Set([...(Array.isArray(d.comments) ? d.comments : []).filter((x) => x?.body !== undefined && x.body !== t.comments.find((y) => y.id === x.id)?.body).map((x) => x.id),
        ...(Array.isArray(d.removed) ? d.removed : []).map((x) => x?.id)]);
      return { audit: t.comments.filter((x) => x.origin !== 'agent' && !touched.has(x.id)).map((x) => ({ id: x.id, verdict: 'agree' })), ...d };
    };
    const v = (desired, t = tagged()) => L.validateDesired(desired && typeof desired === 'object' ? agreeAll({ ...PRIO, ...desired }, t) : desired, t, ids, anchors);
    const keepAll = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { id: 'c5' }];
    return [
      ['the audit: one verdict for each of Liran\'s comments in a fresh block; a saved block may lack it', () => {
        const raw = (d, o = {}) => L.validateDesired({ ...PRIO, comments: [], ...d }, tagged(), ids, anchors, '', o);
        const errs = (d, o) => { const r = raw(d, o); assert.equal(r.ok, false, JSON.stringify(d)); return r.errors.join('\n'); };
        const all = [{ id: 'c2', verdict: 'agree' }, { id: 'c3', verdict: 'doubt', why: 'the code retries already' }, { id: 'c5', verdict: 'agree' }];
        const ok = raw({ audit: all });
        assert.equal(ok.ok, true);
        assert.deepEqual(ok.plan.audit, [{ id: 'c2', path: 'x.go', line: 5, verdict: 'agree', why: '' },
          { id: 'c3', path: 'x.go', line: 5, verdict: 'doubt', why: 'the code retries already' }, { id: 'c5', path: 'x.go', line: 12, verdict: 'agree', why: '' }], 'with path and line');
        assert.deepEqual([ok.plan.edits, ok.plan.liranChanges], [[], []], 'no context: nothing to write');
        assert.match(errs({ audit: all.slice(1) }), /^"audit" needs an entry for liran-edited comment c2 \(x\.go:5\): \{"id": "c2", "verdict": "agree" or "doubt", \.\.\.\}$/, 'a missing one');
        assert.match(errs({}), /"audit" needs an entry for liran-edited comment c2[\s\S]*liran-added comment c3[\s\S]*liran-added comment c5 \(x\.go\)/, 'no audit at all');
        const saved = raw({}, { saved: true });
        assert.deepEqual([saved.ok, saved.plan.audit], [true, null], 'a saved block without one: accepted, and nothing audited');
        assert.match(errs({ audit: [...all, { id: 'c2', verdict: 'agree' }] }), /audit\[3\]: comment c2 is audited more than once/);
        assert.match(errs({ audit: [...all, { id: 'c1', verdict: 'agree' }] }), /audit\[3\]: c1 is not one of Liran's comments/, 'an agent comment');
        assert.match(errs({ audit: [...all, { id: 'nope', verdict: 'agree' }] }), /audit\[3\]: nope is not one of Liran's comments/, 'an unknown id');
        assert.match(errs({ audit: [{ ...all[0], verdict: 'maybe' }, ...all.slice(1)] }), /audit\[0\]\.verdict must be "agree" or "doubt"/);
        assert.match(errs({ audit: [all[0], { id: 'c3', verdict: 'doubt' }, all[2]] }), /audit\[1\] is a doubt, so it needs "why"/);
        assert.match(errs({ audit: [all[0], { ...all[1], context: 'see y' }, all[2]] }), /audit\[1\]: "context" goes only on an agree/);
        assert.match(errs({ audit: 'all good' }), /"audit" must be an array/);
        assert.match(errs({ audit: ['c2'] }), /audit\[0\] must be an object with a string "id"/);
        assert.match(errs({ comments: [{ id: 'c3', body: 'sharper', reason: 'r' }], audit: all }), /comment c3 is both audited and edited or removed: to add context, keep his text and put it in the audit's "context"/);
        assert.match(errs({ removed: [{ id: 'c3', reason: 'r' }], audit: all }), /comment c3 is both audited and edited or removed/);
        const edited = raw({ comments: [{ id: 'c3', body: 'sharper', reason: 'r' }], audit: [all[0], all[2]] });
        assert.deepEqual([edited.ok, edited.plan.audit.map((x) => x.id)], [true, ['c2', 'c5']], 'one he edits takes no entry');
        // An agree's context is an edit of his comment, logged; his text stays as it is.
        const ctx = raw({ audit: [{ id: 'c2', verdict: 'agree', context: 'fails when n is 0: x.go:7' }, all[1], all[2]] });
        assert.deepEqual(ctx.plan.edits, [{ id: 'c2', body: 'edited by L\n\n<sub>🤖 AI-added context:</sub>\n\nfails when n is 0: x.go:7' }]);
        assert.deepEqual(ctx.plan.liranChanges.map((x) => [x.id, x.action, x.reason, x.before]), [['c2', 'edited', 'AI-added context', 'edited by L']]);
        // The same context again writes nothing; a doubt or an agree without one removes it.
        const had = tagged();
        had.withContext = { c2: ctx.plan.edits[0].body };
        const same = L.validateDesired({ ...PRIO, comments: [], audit: [{ id: 'c2', verdict: 'agree', context: 'fails when n is 0: x.go:7' }, all[1], all[2]] }, had, ids, anchors);
        assert.deepEqual(same.plan.edits, [], 'idempotent');
        for (const a of [{ id: 'c2', verdict: 'agree' }, { id: 'c2', verdict: 'doubt', why: 'n is never 0' }]) {
          const gone = L.validateDesired({ ...PRIO, comments: [], audit: [a, all[1], all[2]] }, had, ids, anchors);
          assert.deepEqual(gone.plan.edits, [{ id: 'c2', body: 'edited by L' }], `${a.verdict}: the old context goes`);
          assert.deepEqual(gone.plan.liranChanges.map((x) => [x.reason, x.after]), [['AI-added context removed', 'edited by L']]);
        }
        // A saved answer's verdict was on the text the agent saw: an audited comment changed since is stale.
        assert.deepEqual(L.staleEdits({ comments: [], audit: [{ id: 'c3', verdict: 'agree' }] }, { c3: 'added by L, before' }, tagged()), ['comment c3 changed since that answer']);
        assert.deepEqual(L.staleEdits({ comments: [], audit: [{ id: 'c3', verdict: 'agree' }] }, { c3: 'added by L' }, tagged()), []);
      }],
      ['omitted agent comment is deleted; omitted liran comment is kept', () => {
        const r = v({ comments: [] });
        assert.equal(r.ok, true);
        assert.deepEqual(r.plan.deletes, ['c1']);
        assert.deepEqual(r.plan.edits, []);
        assert.deepEqual(r.plan.liranChanges, []);
      }],
      ['liran edit needs a reason', () => {
        assert.equal(v({ comments: [{ id: 'c1' }, { id: 'c2', body: 'rewritten' }] }).ok, false);
        const r = v({ comments: [{ id: 'c1' }, { id: 'c2', body: 'rewritten', reason: 'typo' }] });
        assert.equal(r.ok, true);
        assert.deepEqual(r.plan.edits, [{ id: 'c2', body: 'rewritten' }]);
        const ch = r.plan.liranChanges[0];
        assert.equal(ch.action, 'edited');
        assert.equal(ch.before, 'edited by L');
        assert.equal(ch.after, 'rewritten');
        assert.equal(ch.reason, 'typo');
        assert.equal(ch.line, 5);
      }],
      ['removed needs a reason and a liran id', () => {
        assert.equal(v({ comments: keepAll, removed: [{ id: 'c1' }] }).ok, false);
        assert.equal(v({ comments: keepAll, removed: [{ id: 'c1', reason: 'r' }] }).ok, false);
        assert.equal(v({ comments: keepAll, removed: [{ id: 'c3' }] }).ok, false);
        const r = v({ comments: [{ id: 'c1' }], removed: [{ id: 'c3', reason: 'addressed in abc123' }] });
        assert.equal(r.ok, true);
        assert.ok(r.plan.deletes.includes('c3'));
        assert.deepEqual(r.plan.liranChanges.map((x) => [x.id, x.action, x.reason]), [['c3', 'removed', 'addressed in abc123']]);
      }],
      ['malformed blocks are errors, never throws', () => {
        const bad = (d) => { const r = v(d); assert.equal(r.ok, false, JSON.stringify(d)); assert.ok(r.errors.length); return r.errors.join('\n'); };
        bad(null);
        bad({});
        bad({ comments: {} });
        bad({ comments: ['c1'] });
        assert.match(bad({ comments: [{ ID: 'c1', body: 'x' }] }), /comments\[0\]/);
        bad({ comments: [{ replyTo: 'tc3' }] });
        bad({ comments: [{ path: 'x.go', line: 5 }] });
        bad({ comments: [{ path: 'x.go', line: '5', body: 'b' }] });
        bad({ comments: [{ id: 'c1', body: 3 }] });
        bad({ comments: [{ id: 'c2', body: 'new', reason: '' }] });
      }],
      ['duplicate or conflicting ids are errors', () => {
        const two = [{ id: 'c2', body: 'a', reason: 'r' }, { id: 'c2', body: 'b', reason: 'r' }];
        assert.equal(v({ comments: two }).ok, false);
        assert.equal(v({ comments: [{ id: 'c2', body: 'a', reason: 'r' }], removed: [{ id: 'c2', reason: 'r' }] }).ok, false);
        assert.equal(v({ comments: [], removed: [{ id: 'c3', reason: 'r' }, { id: 'c3', reason: 'r' }] }).ok, false);
        assert.equal(v({ comments: [{ replyTo: 'tc2', body: 'x' }, { replyTo: 'tc2', body: 'x' }] }).ok, true);
      }],
      ['unknown ids are errors', () => {
        assert.equal(v({ comments: [{ id: 'nope' }] }).ok, false);
        assert.equal(v({ comments: [{ replyTo: 'nope', body: 'x' }] }).ok, false);
        const r = v({ comments: [{ replyTo: 'tc2', body: 'thanks' }] });
        assert.deepEqual(r.plan.replies, [{ threadId: 'tc2', body: 'thanks' }]);
      }],
      ['outdated comment kept by id', () => {
        const r = v({ comments: [{ id: 'c5', body: 'old' }] });
        assert.equal(r.ok, true);
        assert.deepEqual(r.plan.threads, []);
        assert.ok(!r.plan.deletes.includes('c5'));
        assert.deepEqual(r.plan.edits, []);
        assert.deepEqual(r.plan.liranChanges, []);
      }],
      ['new thread: anchored, or on its file when its line is not in the diff, never in the summary', () => {
        const ok = v({ comments: [{ path: 'x.go', line: 7, start_line: 5, body: 'span' }] });
        assert.deepEqual(ok.plan.threads, [{ path: 'x.go', line: 7, side: 'RIGHT', startLine: 5, startSide: 'RIGHT', body: 'span' }]);
        const r = v({ comments: [{ path: 'x.go', line: 99, side: 'RIGHT', body: 'late' }] });
        assert.equal(r.ok, true);
        assert.deepEqual(r.plan.threads, [{ path: 'x.go', subjectType: 'FILE', body: '(line 99) late' }], 'a file-level comment that says which line');
        assert.equal(r.plan.summary, '', 'nothing is moved into the summary');
        assert.equal(v({ body: 'sum', comments: [{ path: 'x.go', line: 99, body: 'late' }] }).plan.summary, 'sum');
        assert.equal(v({ comments: [{ path: 'x.go', line: 99, start_line: 97, body: 'r' }] }).plan.threads[0].body, '(lines 97-99) r');
        assert.equal(v({ comments: [{ path: 'x.go', line: 98, side: 'LEFT', body: 'gone' }] }).plan.threads[0].body, '(old line 98) gone');
        const out = v({ comments: [{ id: 'c1' }, { path: 'y.go', line: 1, body: 's' }] });
        assert.equal(out.ok, false, 'a file outside the diff is an error, so the retry asks for the most relevant file');
        assert.match(out.errors.join('\n'), /^comments\[1\]: y\.go is not in diff\.patch; put it on the most relevant file in the diff, on a line or as a file-level comment/);
      }],
      ['a file-level comment: a path with no line, on a file in the diff', () => {
        const r = v({ comments: [{ path: 'x.go', body: 'general point' }, { path: 'x.go', line: null, body: 'n' }] });
        assert.equal(r.ok, true);
        assert.deepEqual(r.plan.threads, [{ path: 'x.go', subjectType: 'FILE', body: 'general point' }, { path: 'x.go', subjectType: 'FILE', body: 'n' }]);
        assert.match(v({ comments: [{ path: 'docs/a.md', body: 'x' }] }).errors.join(), /docs\/a\.md is not in diff\.patch/);
        for (const e of [{ path: 'x.go' }, { path: '', body: 'x' }, { path: 'x.go', line: 'top', body: 'x' }]) assert.equal(v({ comments: [e] }).ok, false, JSON.stringify(e));
      }],
      ['a file-level comment in the draft is kept, edited and deleted by id, and logged by its file', () => {
        const f = (origin) => c('c6', 'whole file', { origin, line: null, originalLine: null, subjectType: 'FILE' });
        const mine = tagged();
        mine.comments.push(f('agent'));
        const keep = v({ comments: [...keepAll, { id: 'c6' }] }, mine);
        assert.deepEqual([keep.ok, keep.plan.edits, keep.plan.deletes, keep.plan.threads], [true, [], [], []]);
        assert.deepEqual(v({ comments: [...keepAll, { id: 'c6', body: 'sharper' }] }, mine).plan.edits, [{ id: 'c6', body: 'sharper' }]);
        assert.deepEqual(v({ comments: keepAll }, mine).plan.deletes, ['c6'], 'an agent one left out is deleted');
        const his = tagged();
        his.comments.push(f('liran-edited'));
        const e = v({ comments: [...keepAll, { id: 'c6', body: 'x', reason: 'r' }] }, his);
        assert.equal(e.plan.liranChanges[0].line, null);
        assert.match(L.changeLogSection(e.plan, new Date(0), 'run'), /### x\.go \(file\) — edited/);
      }],
      ['a range GitHub would reject becomes a one-line comment', () => {
        const one = (c) => {
          const r = v({ comments: [{ path: 'x.go', body: 's', ...c }] });
          assert.equal(r.ok, true, JSON.stringify(c));
          assert.equal(r.plan.threads[0].subjectType, undefined, JSON.stringify(c));
          return r.plan.threads[0];
        };
        const single = (c) => assert.deepEqual([one(c).startLine, one(c).startSide], [null, null], JSON.stringify(c));
        single({ line: 7, start_line: 99 }); // start not in the diff
        single({ line: 7, start_line: 7 }); // start == line
        single({ line: 6, start_line: 7 }); // backwards
        single({ line: 20, start_line: 7 }); // across hunks
        single({ line: 7, start_line: 5, start_side: 'LEFT' }); // across sides
        assert.deepEqual([one({ line: 20, start_line: 7 }).line, one({ line: 20, start_line: 7 }).side], [20, 'RIGHT']);
        assert.deepEqual([one({ line: 7, start_line: 6, start_side: 'RIGHT' }).startLine, one({ line: 7, start_line: 6 }).startSide], [6, 'RIGHT']);
      }],
      ['change log', () => {
        const plan = {
          liranChanges: [
            { id: 'c2', path: 'x.go', line: 5, action: 'edited', reason: 'typo fix', before: 'a', after: 'b' },
            { id: 'c3', path: 'y.go', line: 9, action: 'removed', reason: 'addressed in abc', before: 'c', after: '' },
          ],
        };
        const s = L.changeLogSection(plan, new Date('2026-12-06T03:00:00Z'), 'run 2');
        assert.match(s, /^## 2026-12-06T03:00:00\.000Z — run 2/);
        assert.match(s, /### x\.go:5 — edited/);
        assert.match(s, /### y\.go:9 — removed/);
        assert.match(s, /Reason: typo fix/);
        assert.match(s, /Reason: addressed in abc/);
        assert.match(s, /Before:\n> a/);
        assert.equal(L.changeLogSection({ liranChanges: [] }, new Date(), 'x'), '');
      }],
    ];
  })(),
  ['secret scan', () => {
    const tok = 'ghp_' + 'a1B2c3D4'.repeat(4) + 'zz';
    assert.equal(L.findSecrets(`see ${tok} here`, [['gh token', tok]]), 'gh token');
    assert.equal(L.findSecrets('nothing', [['gh token', tok]]), null);
    const s = L.secretsToScan([['apiKey', 'k-123'], ['gh token', '']], [['DB_TYPE', 'postgresql'], ['API_TOKEN', 'postgresql'], ['MY_KEY', 'short'], ['N', 3]]);
    assert.deepEqual(s, [['apiKey', 'k-123'], ['API_TOKEN', 'postgresql']]); // always-scanned kept at any length; empty dropped
    assert.equal(L.findSecrets('uses postgresql', s), 'API_TOKEN');
    assert.equal(L.findSecrets('uses postgresql', L.secretsToScan([], [['DB_TYPE', 'postgresql']])), null);
  }],
];

// node pr-review/plugin/check.mjs --dom <jsdom package dir>: only the render test of the tab.
const domAt = process.argv.indexOf('--dom');
if (domAt >= 0) {
  const dir = process.argv[domAt + 1];
  assert.ok(dir && fs.existsSync(dir), 'pass the jsdom package directory');
  const { JSDOM } = createRequire(path.join(dir, 'package.json'))(dir);
  const dom = new JSDOM('<!doctype html><div id="c"></div>');
  globalThis.document = dom.window.document;
  const intervals = new Set();
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  let refreshNow; // the tab's refresh, as its timer calls it
  globalThis.setInterval = (...a) => { const t = realSet(...a); intervals.add(t); refreshNow = a[0]; return t; };
  globalThis.clearInterval = (t) => { intervals.delete(t); realClear(t); };
  const tab = await import('./index.js');
  const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const next = new Date().setHours(12, 0, 0, 0); // today, so the "today" branch holds at any hour
  const past = new Date(2020, 5, 15, 12).getTime(); // fixed local noon: timezone-independent
  const evil = '<img src=x onerror=alert(1)>';
  const mini = (number, status, over = {}) => ({ key: `Chaguar/committer#${number}`, repo: 'Chaguar/committer', number, title: status, author: 'bob',
    draft: false, approved: false, mode: 'auto', status, statusDetail: '', nextRunAt: null, lastRunAt: null, liranChanges: 0, sessionId: null,
    earlierSessionId: null, imported: false, prUrl: `https://github.com/Chaguar/committer/pull/${number}`, summary: '', ...over });
  const status = {
    config: { ok: false, problems: ['apiKey is empty: create one'], repos: ['Chaguar/committer', 'Chaguar/empty'] },
    lastPollAt: null, nextPollAt: null, running: null, pollErrors: ['Chaguar/committer: HTTP 502'], autoPatchMissing: true, sessionPatchMissing: true,
    prs: [
      mini(34, 'pending-review', { draft: true, approved: true }), mini(31, 'published-review', { published: true, priority: 'P3', priorityWhy: 'nits only', effort: 'easy', effortWhy: evil, summary: 'Please split it.', agentApproved: true, needsYou: true }),
      { key: 'Chaguar/committer#933', repo: 'Chaguar/committer', number: 933, title: evil, author: 'arner', draft: false, mode: 'default',
        status: 'waiting', statusDetail: '', nextRunAt: next, lastRunAt: null, liranChanges: 2, sessionId: 'sess-1', earlierSessionId: 'sess-0',
        imported: true, prUrl: 'https://github.com/Chaguar/committer/pull/933', summary: `Looks good.\n${evil}`, brief: `### What it does\n${evil}` },
      { key: 'Chaguar/committer#7', repo: 'Chaguar/committer', number: 7, title: 'Second', author: 'bob', draft: false, approved: true, mode: 'auto',
        status: 'failed', statusDetail: 'partial write — backup at /x', nextRunAt: null, lastRunAt: past, liranChanges: 0, sessionId: null,
        earlierSessionId: null, imported: false, prUrl: 'https://github.com/Chaguar/committer/pull/7', summary: '', priority: 'P1', priorityWhy: 'a race' },
      mini(30, 'pending-review', { priority: 'P3', priorityWhy: 'ready to approve', mergeState: 'DIRTY', publishable: true, mode: 'default', needsYou: true,
        pending: [{ path: 'a.go', line: 3, who: 'agent', text: 'Nit <b>x</b>' }, { path: 'b.go', line: null, who: 'you', text: 'mine' }],
        statusDetail: 'held: read-only review, press Publish', doubts: [{ path: 'a.go', line: 3, why: evil }, { path: 'b.go', line: null, why: 'unclear which caller' }] }),
      ...['running', 'slow (1h20m)', 'closed', 'skipped', 'queued', 'merged'].map((st, i) => ({ key: `Chaguar/committer#${20 + i}`, repo: 'Chaguar/committer',
        number: 20 + i, title: st, author: 'bob', draft: false, approved: st === 'slow (1h20m)' || st === 'merged', mode: 'auto', status: st, statusDetail: '', nextRunAt: null, lastRunAt: null,
        liranChanges: 0, sessionId: `sess-${20 + i}`, earlierSessionId: null, imported: false, prUrl: `https://github.com/Chaguar/committer/pull/${20 + i}`, summary: '',
        endedAt: /^(merged|closed)$/.test(st) ? Date.now() - (i + 1) * 3600000 : null, removeAt: /^(merged|closed)$/.test(st) ? Date.now() + 4.5 * 86400000 : null,
        ...[{ priority: 'P2', priorityWhy: 'normal', publishable: true }, { priority: 'P1', priorityWhy: 'a bug' }, {}, { priority: 'P0', priorityWhy: evil }, { publishable: true }, { priority: 'P0', priorityWhy: 'was urgent' }][i] })),
      { key: 'Chaguar/empty#40', repo: 'Chaguar/empty', number: 40, title: 'gone', author: 'carol', draft: false, mode: 'auto', status: 'closed',
        statusDetail: 'worktree kept: uncommitted changes', nextRunAt: null, lastRunAt: null, liranChanges: 0, sessionId: null, earlierSessionId: null,
        imported: false, prUrl: 'https://github.com/Chaguar/empty/pull/40', summary: '', endedAt: Date.now() - 60000, removeAt: Date.now() - 1000 },
      mini(35, 'waiting', { draft: true, priority: 'P2', priorityWhy: 'normal' }), mini(32, 'pending-review', { priority: 'P1', priorityWhy: 'a bug', brief: 'Start at a.go.' }),
      mini(36, 'waiting', { rankSoon: true }),
      mini(37, 'pending-review', { priority: 'P0', priorityWhy: 'urgent', dependsOn: [{ number: 32, commits: ['a'], open: true }] }),
      mini(38, 'published-review', { dependsOn: [{ number: 5, commits: ['c'], open: false }] }),
      mini(39, 'skipped', { author: 'syn', association: 'FIRST_TIME_CONTRIBUTOR', authorBlocked: true, mode: 'default', statusDetail: 'not a contributor' }),
      mini(50, 'reviewed', { author: 'liran-funaro', mine: true }),
      mini(52, 'reviewed', { author: 'liran-funaro', mine: true, fixer: { sessionId: 's-52', name: 'PR 52 work' }, fixState: 'fixing', statusDetail: 'fixing (round 2)' }),
      mini(51, 'reviewed', { author: 'liran-funaro', mine: true, fixer: { sessionId: 's-fix', name: 'PR 51 work' }, fixState: 'paused', statusDetail: 'fix loop paused after 5 rounds' }),
      mini(53, 'reviewed', { author: 'liran-funaro', mine: true, fixer: { sessionId: 's-53', name: 'PR 53 work' }, fixState: 'waiting-for-you', fixReplies: 2,
        statusDetail: 'waiting for you: 1 comment needs your call; 2 replies in your draft' }),
    ],
  };
  const calls = [];
  const posts = [];
  let post = async () => status; // what POST poll / run answer
  const host = { rpc: async (m, p, b) => {
    if (m === 'POST') { posts.push([p, b]); return post(p); }
    calls.push(p);
    if (p.startsWith('sessions?')) return { sessions: [{ sessionId: 's-fix', name: 'PR 50 work', folder: '/w/committer', updatedAt: '2026-12-06 01:00:00' }] };
    return p === 'status' ? status : p === 'settings' ? settingsData : { text: 'log line <b>1</b>' };
  } };
  const settingsData = { file: '/h/.config/cloudcli/pr-review.json', apiKeySet: true, repos: { 'Chaguar/committer': '/w/committer', 'Chaguar/common': '/w/common' },
    settings: { autoPublish: true, pollMinutes: 10, perPrMinMinutes: 60, trustedAssociations: ['OWNER', 'MEMBER'], allowAuthors: ['syn'], ignoreAuthors: ['coveralls'],
      skipLabels: ['go'], requiredSkills: ['pr-review', 'tests'], skillsFrom: { 'Chaguar/committer': 997 } } };
  const c = document.getElementById('c');
  await tab.mount(c, host);
  const shadow = c.firstChild.shadowRoot;
  const text = shadow.textContent;
  assert.match(shadow.querySelector('.banner').textContent, /apiKey is empty/, 'problem banner');
  assert.match(shadow.querySelector('.banner').textContent, /patch 28/, 'patch 28 banner');
  assert.match(shadow.querySelector('.banner').textContent, /patch 29 \(archive, move and remove sessions through the Agent API\) is missing: run the kit's install\.sh, then restart CloudCLI/, 'patch 29 banner');
  assert.match(shadow.querySelector('.banner').textContent, /HTTP 502/, 'poll error in the banner');
  assert.equal(shadow.querySelectorAll('section').length, 3, 'one section per repo, and one for merged and closed');
  const heads = [...shadow.querySelectorAll('h3')].map((h) => h.textContent);
  assert.deepEqual(heads, ['Chaguar/committer · 19 open · 4 pending · 2 published · 3 approved', 'Chaguar/empty · 0 open', 'Merged and closed · 3'],
    'merged and closed PRs go last, in one section for all repos; each header counts its rows');
  const tables = [...shadow.querySelectorAll('section')];
  const nums = (t) => [...t.querySelectorAll('.row .num')].map((n) => n.textContent);
  assert.deepEqual(nums(tables[0]), ['#23', '#20', '#933', '#39', '#36', '#24', '#32', '#30', '#31', '#53', '#52', '#51', '#50', '#21', '#7', '#37', '#35', '#38', '#34'],
    'open PRs stay grouped per repo: waiting, pending-review, published-review, approved, then drafts and PRs built on others, each by priority, none last, then the newest first');
  const dep = (n) => [...shadow.querySelectorAll('.row')].find((r) => r.querySelector('.num').textContent === `#${n}`).querySelector('a.pill');
  assert.deepEqual([dep(37).textContent, dep(37).getAttribute('href'), dep(37).className], ['depends on #32', 'https://github.com/Chaguar/committer/pull/32', 'pill tag draft'],
    'a PR built on an open one says so, linked to it, as greyed as a draft');
  assert.match(dep(37).title, /^Not ready: it carries the commits of #32, which is not merged\. The agent reviews only this PR's own commits; review it yourself once #32 merges and this PR is rebased\.$/);
  assert.deepEqual([dep(38).textContent, dep(38).title], ['rebase after #5', 'Not ready: #5 is no longer open, but this PR still carries its commits. Review it yourself once it is rebased.']);
  assert.equal(tables[1].querySelector('.empty').textContent, 'no open PRs', "a repo whose only PR ended has no open PRs");
  assert.deepEqual(nums(tables[2]), ['#40', '#22', '#25'], 'the newest end first');
  const endRows = [...tables[2].querySelectorAll('.row')];
  assert.match(endRows[0].textContent, /Chaguar\/empty · by carol · removed on the next poll/, 'an ended row shows its repo, and when it is removed');
  assert.match(endRows[1].textContent, /Chaguar\/committer · by bob · removed in 5 days/);
  assert.match(endRows[0].textContent, /worktree kept: uncommitted changes/, 'and why its worktree is kept');
  assert.doesNotMatch(tables[0].textContent, /removed in|Chaguar\/committer · by/, 'open rows show neither');
  assert.equal(shadow.querySelectorAll('img').length, 0, 'server strings are not parsed as HTML');
  assert.ok(text.includes(evil), 'the title is shown as text');
  const hrefs = [...shadow.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  assert.ok(hrefs.includes('https://github.com/Chaguar/committer/pull/933') && hrefs.includes('https://github.com/Chaguar/committer/pull/7'), 'PR links');
  const open = [...shadow.querySelectorAll('.row')].find((r) => r.querySelector('.num').textContent === '#933').querySelector('a[aria-label="Open session"]');
  assert.equal(open.getAttribute('href'), '/session/sess-1');
  // Opened in the app, as CloudCLI's notifications do: its message switches to the chat tab and routes there, no reload.
  {
    const sw = new EventTarget();
    const got = [];
    sw.addEventListener('message', (m) => { got.push(m.data); fakeLoc.pathname = `/session/${m.data.sessionId}`; });
    const fakeLoc = { pathname: '/', assigned: [], assign(u) { this.assigned.push(u); } };
    Object.defineProperty(globalThis.navigator, 'serviceWorker', { value: sw, configurable: true });
    globalThis.location = fakeLoc;
    const click = (o = {}) => { const ev = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, ...o }); open.dispatchEvent(ev); return ev.defaultPrevented; };
    assert.equal(click(), true, 'no page load');
    assert.deepEqual(got, [{ type: 'notification:navigate', sessionId: 'sess-1' }], 'the app is told which session');
    assert.equal(click({ ctrlKey: true }), false, 'a modified click keeps the browser\'s new tab');
    assert.equal(got.length, 1);
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(fakeLoc.assigned, [], 'it got there: nothing more');
    // A CloudCLI that no longer takes the message: the page loads, as before.
    const deaf = new EventTarget();
    Object.defineProperty(globalThis.navigator, 'serviceWorker', { value: deaf, configurable: true });
    fakeLoc.pathname = '/';
    assert.equal(click(), true);
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(fakeLoc.assigned, ['/session/sess-1'], 'it falls back to loading the page');
    // No service worker (plain http on a hostname): routed through the history API, which the app's router follows,
    // and the tab bar's first tab, Chat, is clicked.
    Object.defineProperty(globalThis.navigator, 'serviceWorker', { value: undefined, configurable: true });
    const bar = document.createElement('div');
    bar.setAttribute('role', 'tablist');
    const clicked = [];
    for (const name of ['Chat', 'Shell', 'PR Reviews, 2 pending']) {
      const t = document.createElement('button');
      Object.assign(t, { onclick: () => clicked.push(name) });
      t.setAttribute('role', 'tab'); t.setAttribute('aria-label', name);
      bar.append(t);
    }
    document.body.append(bar);
    const pushed = [], popped = [];
    globalThis.history = { state: { usr: null, key: 'k', idx: 3 }, pushState(st, _, url) { pushed.push([st.idx, url]); this.state = st; } };
    globalThis.PopStateEvent = dom.window.PopStateEvent;
    globalThis.dispatchEvent = (e) => popped.push(e.type);
    fakeLoc.assigned.length = 0;
    assert.equal(click(), true, 'no page load');
    assert.deepEqual([pushed, popped, clicked], [[[4, '/session/sess-1']], ['popstate'], ['Chat']], 'routed in the app, then the Chat tab');
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(fakeLoc.assigned, [], 'and no load after');
    bar.remove();
    for (const k of ['location', 'history', 'PopStateEvent', 'dispatchEvent']) delete globalThis[k];
  }
  assert.ok(text.includes(`next run after ${hhmm(next)}`), 'next run time');
  assert.ok(text.includes('partial write — backup at /x'), 'failed detail');
  assert.ok(text.includes('read-only'), 'read-only marker');
  const rows = [...shadow.querySelectorAll('.row')];
  const rowOf = (n) => rows.find((r) => r.querySelector('.num').textContent === `#${n}`);
  const tagsOf = (r) => [...r.querySelectorAll('.tag')].map((t) => t.textContent);
  assert.deepEqual(tagsOf(rowOf(933)), ['read-only', 'imported'], 'mode default + imported on the first PR');
  assert.deepEqual(tagsOf(rowOf(7)), ['auto'], 'mode auto, not imported on the second');
  assert.equal(rowOf(7).querySelector('.pill.approved').textContent, 'Approved', 'an approved PR has the Approved pill');
  assert.equal(rowOf(933).querySelector('.pill.approved'), null, 'and only an approved one');
  const pills = (n) => [...rowOf(n).querySelectorAll('.head .pill')].map((x) => x.textContent);
  const css0 = () => shadow.querySelector('style').textContent;
  const merge = rowOf(30).querySelector('.pill.merge');
  assert.deepEqual([merge.textContent, merge.className, merge.title], ['needs rebase', 'pill merge conflict', 'Conflicts with the base branch: the author needs to rebase'],
    'a PR with conflicts says it needs a rebase');
  assert.equal(rowOf(7).querySelector('.pill.merge'), null, 'a PR with no known merge state shows nothing');
  assert.match(shadow.querySelector('style').textContent, /\.pill\.conflict \{ color: #ff7b72; \}/);
  assert.deepEqual(pills(7), ['P1', 'Approved', 'auto', 'failed'], 'the priority pill comes first, right after the title');
  for (const [n, cls, why] of [[23, 'p0', evil], [7, 'p1', 'a race'], [20, 'p2', 'normal'], [31, 'p3', 'nits only'], [25, 'p0', 'was urgent']]) {
    const pill = rowOf(n).querySelector('.pill.prio');
    assert.deepEqual([pill.className, pill.textContent, pill.getAttribute('title'), pill.getAttribute('aria-label')],
      [`pill prio ${cls}`, cls.toUpperCase(), why, `${cls.toUpperCase()}: ${why}`], `#${n} has its priority pill, its reason as tooltip and label`);
  }
  for (const [n, when] of [[933, 'on its next review'], [36, 'shortly'], [24, 'on its next review']]) {
    const pill = rowOf(n).querySelector('.pill.prio');
    const why = `Not ranked yet: the agent ranks it ${when}`;
    assert.deepEqual([pill.className, pill.textContent, pill.getAttribute('title'), pill.getAttribute('aria-label')],
      ['pill prio unranked', 'P?', why, `P?: ${why}`], `#${n}, not ranked yet, shows P?`);
  }
  assert.deepEqual(pills(933)[0], 'P?', 'in the priority pill\'s place');
  const eff = rowOf(31).querySelector('.pill.effort');
  assert.deepEqual([pills(31).slice(0, 2), eff.className, eff.title, eff.getAttribute('aria-label')], [['P3', 'easy'], 'pill effort easy', `Review effort: easy. ${evil}`, `Review effort: easy. ${evil}`],
    'the effort pill follows the priority, its reason as tooltip and label');
  assert.equal(eff.children.length, 0, 'the reason is text, never markup');
  assert.equal(rowOf(7).querySelector('.pill.effort'), null, 'no effort judged yet: no pill');
  assert.match(css0(), /\.pill\.effort\.easy \{ color: #3fb950; \}[^]*\.pill\.effort\.hard \{ color: #d2a8ff; \}/);
  assert.equal(rowOf(22).querySelector('.pill.prio'), null, 'an ended PR without a priority shows none');
  assert.match(css0(), /\.pill\.unranked \{ font-weight: 500; border-style: dashed; \}/, 'P? is muted and dashed');
  const icon = (n) => rowOf(n).querySelector('svg.state');
  assert.deepEqual([icon(25).getAttribute('data-state'), icon(25).getAttribute('color')], ['merged', '#ab7df8'], 'a merged row has the merged icon, in purple');
  assert.deepEqual([icon(40).getAttribute('data-state'), icon(933).getAttribute('data-state'), icon(933).getAttribute('color')], ['closed', 'open', '#3fb950']);
  assert.equal(rowOf(7).querySelector('.pill.run').className, 'pill run failed', 'a failed run is a red pill');
  assert.equal(rowOf(24).querySelector('.pill.run').className, 'pill run busy', 'queued is in the accent colour');
  assert.deepEqual([20, 21].map((n) => rowOf(n).querySelector('.pill.run').className), ['pill run running', 'pill run running'], 'running and slow');
  assert.match(css0(), /\.pill\.running \{ color: #0d1117; background: #39c5cf;/, 'a running review stands out: cyan');
  assert.equal(rowOf(25).querySelector('.pill.run').className, 'pill run merged');
  for (const [n, cls, txt] of [[30, 'pending', 'pending-review'], [34, 'pending', 'pending-review'], [31, 'published', 'published-review']]) {
    const pill = rowOf(n).querySelector('.pill.run');
    assert.deepEqual([pill.className, pill.textContent], [`pill run ${cls}`, txt], `#${n} has the ${txt} pill`);
  }
  const css = shadow.querySelector('style').textContent;
  assert.match(css, /\.pill\.pending \{ color: #d29922; \}/, 'pending-review in Primer attention yellow');
  assert.match(css, /\.pill\.published \{ color: #4493f8; \}/, 'published-review in Primer accent blue');
  assert.match(css, /\.pill\.p0, \.pill\.p1 \{ color: #fff; border-color: transparent; \}/, 'P0 and P1 are filled, in white');
  assert.match(css, /\.pill\.p0 \{ background: #da3633; \}/, 'P0 in Primer danger red');
  assert.match(css, /\.pill\.p1 \{ background: #bd561d; \}/, 'P1 in Primer severe orange');
  assert.match(css, /\.pill\.p2 \{ color: #d29922; \}/, 'P2 outlined, in attention yellow');
  assert.doesNotMatch(css, /\.pill\.p3/, 'P3 is the plain muted pill');
  assert.deepEqual(css.match(/var\(--(?!c-)[a-z-]+/g).filter((v, i, all) => !css.includes(`hsl(${v}`)), [], 'the app\'s colours are HSL channels: each is read only inside hsl()');
  assert.match(css, /--c-popover: hsl\(var\(--popover, 0 0% 12%\)\)/, 'so the ⋯ menu is opaque');
  assert.equal(rowOf(7).querySelector('.title').getAttribute('href'), 'https://github.com/Chaguar/committer/pull/7', 'the title links to the PR');
  assert.equal(rowOf(7).querySelectorAll('.sub').length, 1, 'the status detail is a second line');
  assert.equal(rowOf(20).querySelectorAll('.sub').length, 0, 'only when there is one');
  assert.deepEqual([...shadow.querySelectorAll('.dot')].map((d) => d.closest('.row').querySelector('.num').textContent).sort(), ['#30', '#31'], 'the dot marks what the badge counts, and only that');
  assert.deepEqual([...shadow.querySelectorAll('.pill.agentok')].map((x) => [x.closest('.row').querySelector('.num').textContent, x.textContent]), [['#31', 'agent-approved']], 'the agent\'s verdict is a pill');
  assert.match(rowOf(31).querySelector('.pill.agentok').getAttribute('title'), /the plugin never approves/);
  assert.deepEqual([rowOf(30).querySelector('.head').firstChild.className, rowOf(30).querySelector('.dot').getAttribute('aria-label')], ['dot', 'Needs you'], 'before the title, with a label');
  for (const b of shadow.querySelectorAll('.act')) assert.ok(b.getAttribute('title') && b.getAttribute('title') === b.getAttribute('aria-label'), 'each action has a tooltip and a label');
  const earlier = shadow.querySelector('a[aria-label="Earlier session"]');
  assert.equal(earlier.getAttribute('href'), '/session/sess-0', 'Earlier session link');
  assert.ok(new RegExp('last run Jun 15 12:00').test(text), 'not today: date prefix');
  assert.ok(!text.includes(`next run after Dec`) && !/next run after [A-Z][a-z]{2} /.test(text), 'today: no date prefix');
  const btn = shadow.querySelector('button[aria-label="2 of your comments changed"]');
  assert.ok(btn, '2 of your comments changed');
  btn.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(shadow.querySelector('pre.log').textContent, 'log line <b>1</b>', 'log opens in a pre panel');
  assert.ok(calls.includes('log?key=Chaguar%2Fcommitter%23933'));
  const buttons = (r, t) => [...r.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? b.textContent) === t);
  // The summary opens from the chevron left of the row, one at a time; the tab re-renders, so rows are looked up again.
  const cur = (n) => [...shadow.querySelectorAll('.row')].find((r) => r.querySelector('.num').textContent === `#${n}`);
  const chev = (n) => cur(n).querySelector('button.exp');
  assert.deepEqual([chev(7), cur(7).querySelector('span.exp') !== null], [null, true], 'no chevron without a summary or a brief, but its column stays');
  assert.deepEqual([chev(933).getAttribute('aria-label'), chev(933).getAttribute('aria-expanded'), chev(933).getAttribute('title')], ['Show summary', 'false', 'Show summary']);
  assert.equal(shadow.querySelectorAll('button[aria-label="Summary"]').length, 0, 'no Summary button any more');
  chev(933).click();
  assert.deepEqual([chev(933).getAttribute('aria-label'), chev(933).getAttribute('aria-expanded')], ['Hide summary', 'true']);
  const panel = cur(933).querySelector('.summary');
  const box = panel.querySelector('textarea.body');
  assert.deepEqual([...panel.querySelectorAll('.part')].map((x) => x.textContent), ['For you', 'For the PR'], 'two parts: the brief, then the PR summary');
  assert.equal(panel.querySelector('textarea.brief').value, `### What it does\n${evil}`, 'the brief is shown as text');
  assert.ok(panel.querySelector('textarea.brief').hasAttribute('readonly'), 'read-only');
  assert.equal(box.value, `Looks good.\n${evil}`, 'the summary is shown as text');
  assert.equal(shadow.querySelectorAll('img').length, 0, 'the summary is not parsed as HTML');
  assert.match(panel.textContent, /Posted as the review body, under the AI disclosure line, when the review is published\./, 'the panel says where it goes');
  assert.equal(panel.querySelectorAll('button').length, 1, 'one Copy, for the PR summary');
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const copied = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (t) => { copied.push(t); } } } });
  buttons(panel, 'Copy')[0].click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(copied, [`Looks good.\n${evil}`], 'Copy writes the PR summary, and only it, to the clipboard');
  assert.equal(panel.querySelector('button').textContent, 'Copied');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} }); // no clipboard: the text is selected instead
  panel.querySelector('button').click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([box.selectionStart, box.selectionEnd], [0, box.value.length], 'without a clipboard the summary is selected');
  assert.match(panel.querySelector('button').textContent, /by hand/);
  if (nav) Object.defineProperty(globalThis, 'navigator', nav);
  chev(32).click(); // a brief, and no PR summary
  assert.equal(cur(933).querySelector('.summary'), null, 'opening another summary closes the first: one at a time');
  assert.equal(shadow.querySelectorAll('.summary').length, 1);
  assert.ok(cur(933).querySelector('pre.log'), 'the log panel stays open');
  chev(933).click();
  chev(933).click();
  assert.deepEqual([cur(933).querySelector('.summary'), chev(933).getAttribute('aria-expanded'), shadow.querySelectorAll('.summary').length], [null, 'false', 0], 'the chevron toggles it closed');
  chev(32).click();
  const only = cur(32).querySelector('.summary');
  assert.equal(only.querySelector('textarea.brief').value, 'Start at a.go.');
  assert.match(only.textContent, /No PR summary needed: the comments say it all/, 'an empty PR summary says so');
  assert.deepEqual([only.querySelector('textarea.body'), only.querySelectorAll('button').length], [null, 0], 'with nothing to copy');
  chev(32).click();
  assert.deepEqual([cur(32).querySelector('.summary'), /No PR summary/.test(cur(32).textContent)], [null, false], 'and closes whole');
  assert.equal(chev(30)?.getAttribute('aria-label'), 'Show summary', 'doubts alone bring the chevron');
  chev(30).click(); // doubts on his comments, and no brief or PR summary
  const doubts = cur(30).querySelector('.summary');
  assert.deepEqual([...doubts.querySelectorAll('.part')].map((x) => x.textContent), ['Doubts on your comments', 'In your pending review', 'For you', 'For the PR'], 'the doubts come first, then what waits in the draft');
  assert.deepEqual([...doubts.querySelectorAll('ul.doubts li')].map((x) => x.textContent), [`a.go:3: ${evil}`, 'b.go: unclear which caller'], 'each as path:line: why, as text');
  assert.equal(shadow.querySelectorAll('img').length, 0, 'not parsed as HTML');
  chev(30).click();
  assert.equal(cur(30).querySelector('.summary'), null);
  chev(31).click(); // reviewed before the brief existed
  assert.match(cur(31).querySelector('.summary').textContent, /No brief yet: the next review writes one\..*For the PR/);
  assert.equal(cur(31).querySelector('textarea.body').value, 'Please split it.');
  chev(31).click();
  chev(30).click();
  assert.deepEqual([...cur(30).querySelectorAll('.summary ul.pending li')].map((x) => x.textContent), ["a.go:3 · the agent's: Nit <b>x</b>", 'b.go · yours: mine'],
    'what waits in the draft, as text, before the rest');
  chev(30).click();
  // The actions sit in a ⋯ menu: one open at a time, closed by an outside click or Esc.
  const menuOf = (n) => cur(n).querySelector('details.menu');
  assert.equal(menuOf(933).querySelector('summary').getAttribute('aria-label'), 'Actions for #933');
  assert.deepEqual([...menuOf(933).querySelectorAll('.items .act')].map((b) => b.getAttribute('aria-label')),
    ['Open session', 'Earlier session', '2 of your comments changed', 'Apply from session', 'Review now'], 'the row\'s actions are in its menu');
  assert.equal(shadow.querySelectorAll('.row > .act, .acts').length, 0, 'none of them on the row itself');
  menuOf(933).open = true;
  menuOf(933).dispatchEvent(new dom.window.Event('toggle'));
  menuOf(7).open = true;
  menuOf(7).dispatchEvent(new dom.window.Event('toggle'));
  assert.deepEqual([menuOf(933).open, menuOf(7).open], [false, true], 'opening a menu closes the other');
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(menuOf(7).open, false, 'Esc closes it');
  menuOf(7).open = true;
  menuOf(7).dispatchEvent(new dom.window.Event('toggle'));
  menuOf(7).querySelector('summary').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, composed: true }));
  menuOf(7).open = true; // the click inside toggles it as a browser would; reopen it
  document.body.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, composed: true }));
  assert.equal(menuOf(7).open, false, 'a click outside closes it');
  // Review now and Refresh. From here the tab re-renders, so rows are looked up again.
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const liveRow = (n) => [...shadow.querySelectorAll('.row')].find((r) => r.querySelector('.num').textContent === `#${n}`);
  const statusOf = (n) => liveRow(n).querySelector('.pill.run').textContent;
  const reviewNow = (n) => buttons(liveRow(n), 'Review now')[0];
  assert.equal(statusOf(25), 'merged', 'a merged PR says merged');
  for (const n of [20, 21, 22, 24, 25]) assert.equal(reviewNow(n).disabled, true, `Review now is off for ${statusOf(n)}`);
  assert.equal(reviewNow(23), undefined, 'a skipped PR has no Review now');
  const anyway = () => buttons(liveRow(23), 'Review anyway')[0];
  assert.equal(anyway().disabled, false, 'but Review anyway');
  let asked = '';
  globalThis.confirm = (m) => { asked = m; return false; };
  anyway().click();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(asked, /changes Claude's own files/, 'it asks first');
  assert.equal(posts.length, 0, 'and a no posts nothing');
  globalThis.confirm = () => true;
  anyway().click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(posts.splice(0), [['run', { key: 'Chaguar/committer#23', allowClaude: true }]], 'a yes posts run with allowClaude');
  const allow = () => buttons(liveRow(39), 'Allow syn and review')[0];
  assert.deepEqual([!!allow(), reviewNow(39), buttons(liveRow(39), 'Review anyway')[0]], [true, undefined, undefined], 'a blocked author\'s PR has Allow only');
  globalThis.confirm = (m) => { asked = m; return false; };
  allow().click();
  await tick();
  assert.match(asked, /syn is FIRST_TIME_CONTRIBUTOR in Chaguar\/committer.*their other PRs are reviewed from now on/s, 'it asks first, naming what it allows');
  assert.equal(posts.length, 0);
  globalThis.confirm = () => true;
  allow().click();
  await tick();
  assert.deepEqual(posts.splice(0), [['run', { key: 'Chaguar/committer#39' }]], 'a yes posts run');
  // The fix loop, on his own PRs only.
  const fixAct = (n, label) => buttons(liveRow(n), label)[0];
  assert.deepEqual([!!fixAct(50, 'Assign fixer…'), fixAct(50, 'Unassign fixer'), fixAct(39, 'Assign fixer…')], [true, undefined, undefined], 'Assign on his own PRs only');
  fixAct(50, 'Assign fixer…').click();
  await tick();
  await tick();
  assert.ok(calls.includes('sessions?key=Chaguar%2Fcommitter%2350'), 'it asks for his sessions');
  const pick = fixAct(50, 'Assign PR 50 work');
  assert.ok(pick, 'each session is a choice');
  assert.match(liveRow(50).textContent, /PR 50 work.*\/w\/committer/s, 'with its folder');
  pick.click();
  await tick();
  assert.deepEqual(posts.splice(0), [['fixer', { key: 'Chaguar/committer#50', sessionId: 's-fix' }]], 'a choice assigns it');
  assert.equal(fixAct(50, 'Assign PR 50 work'), undefined, 'and the list closes');
  assert.match(liveRow(51).querySelector(".info").textContent, /fixer: PR 51 work/);
  for (const l of ['Change fixer…', 'Unassign fixer', 'Continue fix loop']) assert.ok(fixAct(51, l), l);
  assert.deepEqual([fixAct(50, 'Continue fix loop'), fixAct(52, 'Continue fix loop'), !!fixAct(52, 'Unassign fixer')], [undefined, undefined, true], 'Continue only when paused');
  const publishReplies = (n) => liveRow(n).querySelector('[aria-label="Publish replies to external reviewers"]');
  assert.deepEqual([50, 51, 52].map((n) => publishReplies(n)), [null, null, null], 'only a resting loop with replies');
  assert.match(publishReplies(53).textContent, /Publish replies \(2\)/);
  publishReplies(53).click();
  await tick();
  assert.deepEqual(posts.splice(0), [['publish-replies', { key: 'Chaguar/committer#53' }]]);
  fixAct(51, 'Continue fix loop').click();
  await tick();
  assert.deepEqual(posts.splice(0), [['fix-continue', { key: 'Chaguar/committer#51' }]]);
  globalThis.confirm = () => false;
  fixAct(51, 'Unassign fixer').click();
  await tick();
  assert.equal(posts.length, 0, 'Unassign asks first');
  globalThis.confirm = () => true;
  fixAct(51, 'Unassign fixer').click();
  await tick();
  assert.deepEqual(posts.splice(0), [['fixer', { key: 'Chaguar/committer#51', sessionId: null }]]);
  assert.equal(reviewNow(7).disabled, false, 'a failed PR can be reviewed now');
  const statusReads = calls.filter((p) => p === 'status').length;
  reviewNow(933).click();
  await tick();
  assert.deepEqual(posts, [['run', { key: 'Chaguar/committer#933' }]], 'Review now posts run with the key');
  assert.equal(calls.filter((p) => p === 'status').length, statusReads + 1, 'and the tab re-renders');
  post = async () => ({ error: 'Chaguar/committer#933 is running <b>' });
  reviewNow(933).click();
  await tick();
  assert.equal(shadow.querySelector('p.err').textContent, 'Chaguar/committer#933 is running <b>', 'a refusal shows inline, as text');
  let done;
  post = () => new Promise((r) => { done = () => r(status); });
  const refresh = () => [...shadow.querySelectorAll('.meta button')][0];
  refresh().click();
  assert.deepEqual([refresh().textContent, refresh().disabled], ['polling…', true], 'Refresh says polling… while it runs');
  assert.deepEqual(posts.at(-1), ['poll', undefined]);
  done();
  await tick();
  assert.deepEqual([refresh().textContent, refresh().disabled], ['Refresh', false], 'and re-renders when it returns');
  assert.equal(shadow.querySelector('p.err'), null, 'a click clears the last error');
  post = async () => { throw new Error('RPC error 502'); };
  refresh().click();
  await tick();
  assert.match(shadow.querySelector('p.err').textContent, /could not poll: RPC error 502/);
  status.polling = true;
  post = async () => status;
  reviewNow(933).click();
  await tick();
  assert.deepEqual([refresh().textContent, refresh().disabled], ['polling…', true], 'a poll in progress elsewhere shows as polling…');
  delete status.polling;
  // Apply from session: on open rows with a session, off while busy, and its result or error inline, as text.
  const applyBtn = (n) => buttons(liveRow(n), 'Apply from session')[0];
  assert.equal(applyBtn(7), undefined, 'no Apply from session without a session');
  assert.equal(applyBtn(25), undefined, 'nor on a merged row');
  for (const n of [20, 21, 23, 24]) assert.equal(applyBtn(n).disabled, true, `Apply from session is off for ${statusOf(n)}`);
  post = async (p) => (p === 'apply' ? { result: 'applied: 2 new comments, 1 edit, summary updated' } : status);
  const ab = applyBtn(933);
  ab.click();
  assert.deepEqual([ab.textContent, ab.disabled], ['Applying…', true], 'it says Applying… while it runs');
  await tick();
  assert.deepEqual(posts.at(-1), ['apply', { key: 'Chaguar/committer#933' }], 'Apply from session posts apply with the key');
  assert.equal(liveRow(933).querySelector('.applied').textContent, 'applied: 2 new comments, 1 edit, summary updated', 'the result shows in the row');
  assert.equal(applyBtn(933).disabled, false);
  post = async () => ({ error: 'comment c2 changed since that answer <img src=x onerror=alert(1)>' });
  applyBtn(933).click();
  await tick();
  assert.equal(liveRow(933).querySelector('.applied.err').textContent, 'comment c2 changed since that answer <img src=x onerror=alert(1)>', 'an error shows in the row, as text');
  assert.equal(shadow.querySelectorAll('img').length, 0);
  // Publish: on a row with an open draft, off while it runs or is queued, after a confirmation naming the PR.
  const publishBtn = (n) => buttons(liveRow(n), 'Publish to GitHub')[0];
  assert.equal(liveRow(30).querySelector('.sub').textContent, 'held: read-only review, press Publish', 'a held review says so, and how to publish it');
  for (const n of [31, 32, 34, 7, 23, 25]) assert.equal(publishBtn(n), undefined, `no Publish on #${n} (${statusOf(n)}): no draft to publish`);
  for (const n of [20, 24]) assert.equal(publishBtn(n).disabled, true, `Publish is off while ${statusOf(n)}`);
  assert.equal(publishBtn(30).disabled, false);
  post = async (p) => (p === 'publish' ? { result: 'published' } : status);
  asked = '';
  globalThis.confirm = (m) => { asked = m; return false; };
  const sentBefore = posts.length;
  publishBtn(30).click();
  await tick();
  assert.equal(asked, 'Chaguar/committer#30: pending-review\n\nPublish this review to GitHub from your account, with the bot marks?', 'it asks first, naming the PR');
  assert.equal(posts.length, sentBefore, 'a no posts nothing');
  globalThis.confirm = () => true;
  const pb = publishBtn(30);
  pb.click();
  assert.deepEqual([pb.textContent, pb.disabled], ['Publishing…', true], 'it says Publishing… while it runs');
  await tick();
  assert.deepEqual(posts.at(-1), ['publish', { key: 'Chaguar/committer#30' }], 'a yes posts publish with the key');
  post = async () => ({ error: 'publish failed: gh: HTTP 502 <b>' });
  publishBtn(30).click();
  await tick();
  assert.equal(shadow.querySelector('p.err').textContent, 'publish failed: gh: HTTP 502 <b>', 'a failure shows inline, as text');
  post = async () => status;
  // Settings: the panel replaces the list, shows what the file holds, and saves what he changed.
  const gear = () => [...shadow.querySelectorAll('.meta button')].find((b) => b.textContent === 'Settings');
  gear().click();
  await tick();
  const form = shadow.querySelector('form.settings');
  assert.ok(form && !shadow.querySelector('section'), 'the panel in place of the list');
  const radio = (repo, v) => form.querySelector(`input[name="skills-${repo}"][value="${v}"]`);
  const prNum = (repo) => form.querySelector(`input[aria-label="${repo}: PR number"]`);
  assert.deepEqual([radio('Chaguar/committer', 'pr').checked, prNum('Chaguar/committer').value, radio('Chaguar/common', 'base').checked, prNum('Chaguar/common').value],
    [true, '997', true, ''], 'each repo\'s skills source');
  const boxes = [...form.querySelectorAll('input[type="checkbox"]')];
  const checkbox = (t) => boxes.find((b) => b.parentElement.textContent.trim() === t);
  assert.deepEqual([checkbox('publish a review when it ends').checked, checkbox('OWNER').checked, checkbox('COLLABORATOR').checked], [true, true, false]);
  const texts = [...form.querySelectorAll('input[type="text"]')].map((i) => i.value);
  assert.deepEqual(texts, ['syn', 'coveralls', 'go', 'pr-review, tests']);
  assert.match(form.textContent, /Chaguar\/committer → \/w\/committer.*API key: set\..*These are changed in \/h\/\.config\/cloudcli\/pr-review\.json/s, 'the repos and the key are shown, not edited');
  radio('Chaguar/committer', 'base').checked = true;
  prNum('Chaguar/common').value = '12';
  prNum('Chaguar/common').dispatchEvent(new dom.window.Event('input'));
  checkbox('COLLABORATOR').checked = true;
  form.querySelectorAll('input[type="text"]')[0].value = 'syn, eve';
  form.querySelectorAll('input[type="text"]')[3].value = 'pr-review  development,tests';
  form.querySelectorAll('input[type="number"]')[2].value = '5'; // the two PR numbers come first
  const statusCalls = calls.length;
  await refreshNow();
  assert.deepEqual([shadow.querySelector('form.settings'), calls.length], [form, statusCalls], 'a refresh tick neither fetches nor redraws over the open panel');
  post = async (p) => (p === 'settings' ? { error: 'pollMinutes must be a whole number of minutes, 1 or more <b>' } : status);
  form.querySelector('button[type="submit"]').click();
  await tick();
  assert.deepEqual(posts.at(-1), ['settings', { settings: { skillsFrom: { 'Chaguar/committer': 'base', 'Chaguar/common': 12 }, autoPublish: true, pollMinutes: 5, perPrMinMinutes: 60,
    trustedAssociations: ['OWNER', 'MEMBER', 'COLLABORATOR'], allowAuthors: ['syn', 'eve'], ignoreAuthors: ['coveralls'], skipLabels: ['go'], requiredSkills: ['pr-review', 'development', 'tests'] } }], 'every setting, as he set it');
  const again = shadow.querySelector('form.settings');
  assert.equal(again.querySelector('p.err').textContent, 'pollMinutes must be a whole number of minutes, 1 or more <b>', 'a refusal shows in the panel, as text');
  assert.deepEqual([again.querySelectorAll('input[type="number"]')[2].value, again.querySelector('input[name="skills-Chaguar/common"][value="pr"]').checked], ['5', true], 'and what he typed stays');
  post = async (p) => (p === 'settings' ? settingsData : status);
  again.querySelector('button[type="submit"]').click();
  await tick();
  assert.ok(!shadow.querySelector('form.settings') && shadow.querySelector('section'), 'saved: the list is back');
  assert.ok([...shadow.querySelectorAll('p.meta')].some((x) => x.textContent === 'Settings saved.'));
  gear().click();
  await tick();
  shadow.querySelector('form.settings button[type="button"]').click();
  await tick();
  assert.ok(!shadow.querySelector('form.settings') && shadow.querySelector('section'), 'Cancel closes it');
  post = async () => status;
  assert.equal(intervals.size, 1, 'one refresh timer while mounted');
  tab.unmount(c);
  assert.equal(intervals.size, 0, 'refresh timer cleared in unmount');
  assert.equal(c.childNodes.length, 0);
  await tab.mount(c, host);
  await tab.mount(c, host);
  assert.equal(intervals.size, 1, 'a second mount does not leak the first timer');
  tab.unmount(c);
  const bad = { rpc: async () => { throw new Error('boom'); } };
  await tab.mount(c, bad);
  assert.match(c.firstChild.shadowRoot.querySelector('.err').textContent, /boom/, 'a failing rpc shows an inline error');
  tab.unmount(c);
  console.log('ok tab render');
  process.exit(0);
}

let failures = 0;
for (const [name, fn] of tests) {
  try {
    await fn(); // the hand-off CLI test is async
    console.log('ok', name);
  } catch (e) {
    failures++;
    console.log('not ok', name, '—', e.message);
  }
}

// Offline, on a temp repo.
{
  const io = await import('./io.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-check-'));
  try {
    const c = path.join(tmp, 'c');
    await io.run('git', ['init', '-q', c]);
    const g = (...a) => io.run('git', ['-C', c, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
    fs.writeFileSync(path.join(c, 'f'), '1');
    await g('add', 'f');
    await g('commit', '-qm', 'a');
    const sha = (await g('rev-parse', 'HEAD')).trim();
    fs.writeFileSync(path.join(c, 'f'), '2');
    await g('commit', '-qam', 'b');
    const w = await io.ensureWorktree(c, 7, sha);
    assert.equal(w.path, `${c}.pr-review.7`);
    assert.deepEqual([w.moved, w.dirty], [true, false]);
    assert.equal((await io.run('git', ['-C', w.path, 'rev-parse', 'HEAD'])).trim(), sha);
    const head = (await g('rev-parse', 'HEAD')).trim();
    fs.writeFileSync(path.join(w.path, 'f'), 'dirty');
    const d = await io.ensureWorktree(c, 7, head);
    assert.deepEqual([d.moved, d.dirty], [false, true]);
    assert.equal((await io.run('git', ['-C', w.path, 'rev-parse', 'HEAD'])).trim(), sha);
    fs.mkdirSync(`${c}.pr-review.8`);
    await assert.rejects(io.ensureWorktree(c, 8, sha), /not a worktree/);
    // A listed worktree whose directory was deleted doesn't break the others.
    fs.rmSync((await io.ensureWorktree(c, 9, sha)).path, { recursive: true, force: true });
    assert.deepEqual((await io.ensureWorktree(c, 7, head)).dirty, true);
    // Rule 2 reads the commit checked out in the worktree: a `.claude` symlink and a nested .mcp.json count.
    fs.symlinkSync('/tmp', path.join(c, '.claude'));
    fs.mkdirSync(path.join(c, 'x'));
    fs.writeFileSync(path.join(c, 'x', '.mcp.json'), '{}');
    await g('add', '.claude', 'x/.mcp.json');
    await g('commit', '-qm', 'hooks');
    const hooked = (await g('rev-parse', 'HEAD')).trim();
    const p = await io.ensureWorktree(c, 10, hooked);
    assert.deepEqual((await io.changedFiles(p.path, head)).sort(), ['.claude', 'x/.mcp.json']);
    assert.deepEqual(L.touchesClaudeConfig(await io.changedFiles(p.path, head)).sort(), ['.claude', 'x/.mcp.json']);
    assert.deepEqual(await io.changedFiles(w.path, head), []); // worktree 7 is still at the first commit
    // A file's state is its mode and blob: the same content at another commit is the same state.
    const st = await io.fileStates(p.path, ['.claude', 'x/.mcp.json', 'gone*']);
    assert.deepEqual([st['.claude'].split(' ')[0], st['x/.mcp.json'].split(' ')[0], st['gone*']], ['120000', '100644', 'deleted'], 'a symlink has its own mode; a missing path is deleted');
    fs.writeFileSync(path.join(c, 'f'), '3');
    await g('commit', '-qam', 'unrelated');
    const later = await io.ensureWorktree(c, 13, (await g('rev-parse', 'HEAD')).trim());
    assert.deepEqual(await io.fileStates(later.path, ['.claude', 'x/.mcp.json']), { '.claude': st['.claude'], 'x/.mcp.json': st['x/.mcp.json'] }, 'unchanged by a later commit');
    fs.writeFileSync(path.join(c, 'x', '.mcp.json'), '{"mcpServers":{}}');
    await g('commit', '-qam', 'mcp');
    const edited = await io.ensureWorktree(c, 14, (await g('rev-parse', 'HEAD')).trim());
    assert.notEqual((await io.fileStates(edited.path, ['x/.mcp.json']))['x/.mcp.json'], st['x/.mcp.json'], 'an edit is a new state');
    assert.deepEqual(await io.fileStates(edited.path, []), {});
    assert.deepEqual(await io.fileStates(edited.path, ['x/.mcp.json'], hooked), { 'x/.mcp.json': st['x/.mcp.json'] }, 'at another commit');
    assert.throws(() => { fs.writeFileSync(path.join(tmp, 'bad.json'), '{'); io.readJson(path.join(tmp, 'bad.json'), null); });
    // The review skills: a ref's copy replaces the PR's, and goes back as the commit has it.
    {
      const sk = path.join(tmp, 'sk');
      await io.run('git', ['init', '-q', sk]);
      const sg = (...a) => io.run('git', ['-C', sk, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
      const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(sk, f)), { recursive: true }); fs.writeFileSync(path.join(sk, f), t); };
      put('.claude/skills/pr-review/SKILL.md', 'old');
      put('.claude/skills/pr-review/gone.md', 'only in the PR');
      put('.claude/skills/tests/SKILL.md', 'tests');
      put('src.go', 'code');
      await sg('add', '-A');
      await sg('commit', '-qm', 'pr');
      const prSha = (await sg('rev-parse', 'HEAD')).trim();
      await sg('rm', '-rq', '.claude/skills/pr-review/gone.md', '.claude/skills/tests');
      put('.claude/skills/pr-review/SKILL.md', 'new');
      put('.claude/skills/pr-review/references/m.md', 'more');
      put('.claude/skills/development/SKILL.md', 'dev');
      await sg('add', '-A');
      await sg('commit', '-qm', 'skills');
      await sg('update-ref', 'refs/pr-review/skills', 'HEAD');
      const want = (await sg('rev-parse', 'HEAD:.claude/skills/pr-review')).trim();
      const wt = await io.ensureWorktree(sk, 1, prSha);
      const read = (f) => fs.readFileSync(path.join(wt.path, f), 'utf8');
      const got = await io.skillTrees(wt.path, 'refs/pr-review/skills');
      assert.deepEqual(got.map((x) => x.dir), ['.claude/skills/development', '.claude/skills/pr-review'], 'every skill the ref has; tests is not there, so the PR\'s stays');
      await io.overlaySkills(wt.path, 'refs/pr-review/skills', got);
      assert.equal(got.find((x) => x.dir === '.claude/skills/pr-review').tree, want, 'with its tree id');
      assert.deepEqual([read('.claude/skills/pr-review/SKILL.md'), read('.claude/skills/pr-review/references/m.md'), read('.claude/skills/development/SKILL.md'), read('.claude/skills/tests/SKILL.md')],
        ['new', 'more', 'dev', 'tests']);
      assert.ok(!fs.existsSync(path.join(wt.path, '.claude/skills/pr-review/gone.md')), 'the directory is the ref\'s, whole');
      assert.notEqual((await io.run('git', ['-C', wt.path, 'status', '--porcelain'])).trim(), '', 'git status shows it');
      await io.restoreSkills(wt.path, got.map((x) => x.dir));
      assert.equal((await io.run('git', ['-C', wt.path, 'status', '--porcelain', '--untracked-files=all'])).trim(), '', 'put back: clean, nothing left over');
      assert.deepEqual([read('.claude/skills/pr-review/SKILL.md'), read('.claude/skills/pr-review/gone.md'), fs.existsSync(path.join(wt.path, '.claude/skills/development'))], ['old', 'only in the PR', false]);
      assert.deepEqual((await io.ensureWorktree(sk, 1, prSha)).dirty, false, 'so the next run can move it');
      await io.restoreSkills(wt.path, []);
      fs.rmSync(path.join(wt.path, '.claude'), { recursive: true });
      fs.symlinkSync(tmp, path.join(wt.path, '.claude'));
      await assert.rejects(io.overlaySkills(wt.path, 'refs/pr-review/skills', got), /\.claude is a symlink/, 'never through a symlink');
      // An older branch links .claude/skills to .bob/skills: the link goes for the run and comes back after it.
      await sg('rm', '-rq', '.claude/skills');
      put('.bob/skills/pr-review/SKILL.md', 'bob');
      fs.mkdirSync(path.join(sk, '.claude'), { recursive: true });
      fs.symlinkSync('../.bob/skills', path.join(sk, '.claude/skills'));
      await sg('add', '-A');
      await sg('commit', '-qm', 'linked');
      const lw = (await io.ensureWorktree(sk, 2, (await sg('rev-parse', 'HEAD')).trim())).path;
      const lread = (f) => fs.readFileSync(path.join(lw, f), 'utf8');
      await io.overlaySkills(lw, 'refs/pr-review/skills', got);
      assert.deepEqual([fs.lstatSync(path.join(lw, '.claude/skills')).isDirectory(), lread('.claude/skills/pr-review/SKILL.md'), lread('.bob/skills/pr-review/SKILL.md')], [true, 'new', 'bob'], 'the chosen skills in place of the link; its target untouched');
      await io.restoreSkills(lw, got.map((x) => x.dir));
      assert.deepEqual([fs.lstatSync(path.join(lw, '.claude/skills')).isSymbolicLink(), lread('.claude/skills/pr-review/SKILL.md'), (await io.run('git', ['-C', lw, 'status', '--porcelain', '--untracked-files=all'])).trim()], [true, 'bob', ''], 'the link is back, nothing left over');
      fs.rmSync(path.join(lw, '.claude/skills'));
      await io.run('git', ['-C', lw, 'rm', '-q', '--cached', '.claude/skills']);
      fs.symlinkSync(tmp, path.join(lw, '.claude/skills'));
      await assert.rejects(io.overlaySkills(lw, 'refs/pr-review/skills', got), /\.claude\/skills is a symlink/, 'a link the commit does not hold is still refused');
    }
    // Put away: only the plugin's own worktree goes, and only without uncommitted work.
    const r = await io.ensureWorktree(c, 11, sha);
    for (const ref of ['refs/pr-review/11', 'refs/pr-review/11-base', 'refs/pr-review/12']) await g('update-ref', ref, sha);
    fs.mkdirSync(path.join(r.path, '.pr-review', 'context'), { recursive: true });
    fs.writeFileSync(path.join(r.path, '.pr-review', 'context', 'pr.md'), 'x');
    fs.mkdirSync(path.join(r.path, '.claude'));
    fs.writeFileSync(path.join(r.path, '.claude', 'settings.local.json'), '{}');
    assert.equal(await io.removeWorktree(c, 11), 'removed', "the plugin's own untracked files don't count");
    assert.ok(!fs.existsSync(r.path) && !(await g('worktree', 'list')).includes(r.path), 'the worktree is gone, from disk and from git');
    await io.deleteRefs(c, 11);
    const refs = (await g('for-each-ref', '--format=%(refname)', 'refs/pr-review/')).trim().split('\n');
    assert.deepEqual(refs, ['refs/pr-review/12'], 'both of its refs are deleted, and no other');
    await io.deleteRefs(c, 11); // missing refs are no error
    assert.equal(await io.removeWorktree(c, 11), 'gone');
    assert.equal(await io.removeWorktree(c, 7), 'kept', 'a tracked change keeps it');
    assert.ok(fs.existsSync(`${c}.pr-review.7`));
    const u = await io.ensureWorktree(c, 12, sha);
    fs.writeFileSync(path.join(u.path, 'notes.txt'), 'mine');
    assert.equal(await io.removeWorktree(c, 12), 'kept', 'an untracked file of anyone else keeps it');
    await assert.rejects(io.removeWorktree(c, 8), /not a worktree/, 'a directory that is not its worktree is never touched');
    assert.ok(fs.existsSync(`${c}.pr-review.8`));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('ok ensureWorktree, removeWorktree and deleteRefs on a temp repo');
}

// The backend's poll and run, against a fake io (same function names as io.mjs) and temp dirs.
{
  const S = await import('./server.mjs');
  const realIo = await import('./io.mjs');
  const REPO = 'O/r';
  const T = Date.parse('2026-12-06T02:00:00Z');
  const fence = (o) => 'Here is my review.\n```json\n' + JSON.stringify(o) + '\n```';
  const block = (o) => fence({ ...PRIO, ...o });
  const agree = (...ids) => ids.map((id) => ({ id, verdict: 'agree' })); // the audit of Liran's comments
  const mkPr = (number, over = {}) => ({
    repo: REPO, number, nodeId: 'PR_' + number, title: 't' + number, author: 'arner', authorType: 'User', association: 'MEMBER',
    draft: false, headSha: 'h' + number, baseRef: 'main', baseSha: 'b', body: 'Fixes #12', labels: ['perf'], ...over,
  });
  const entry = (over = {}) => ({ [`${REPO}#1`]: { key: `${REPO}#1`, repo: REPO, number: 1, status: 'waiting', needsRun: true, reasons: ['commits'], ...over } });

  // A world: temp clone/config/state paths, scripted agent replies, and a log of io calls.
  const world = ({ prs = { [REPO]: [mkPr(1)] }, entries = entry(), repos = { [REPO]: { importedAt: 1 } }, replies = [block({ body: 'review', comments: [] })], io: over = {} } = {}) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-server-'));
    tmps.push(tmp);
    const clone = path.join(tmp, 'clone');
    fs.mkdirSync(clone);
    const paths = { config: path.join(tmp, 'config.json'), state: path.join(tmp, 'state.json'), claudeSettings: path.join(tmp, 'settings.json'), refs: path.join(tmp, 'refs') };
    fs.writeFileSync(paths.claudeSettings, JSON.stringify({ env: { SOME_TOKEN: 'env-secret-value-1' } }));
    fs.writeFileSync(paths.state, JSON.stringify({ repos, prs: entries }));
    const calls = {};
    const log = (name, arg) => (calls[name] ??= []).push(arg);
    let n = 0;
    const io = {
      readJson: realIo.readJson, readText: realIo.readText,
      writeJsonAtomic: (p, o, mode) => { log('writeJsonAtomic', p); realIo.writeJsonAtomic(p, o, mode); },
      me: async () => 'liran-funaro',
      ghToken: async () => 'gho_faketoken_123456',
      listOpenPRs: async (repo) => { const v = prs[repo]; if (v instanceof Error) throw v; return v ?? []; },
      listEvents: async () => [],
      changedFiles: async () => ['src/a.go'],
      fetchHead: async (c, repo, num) => 'h' + num,
      ensureWorktree: async (c, num) => { const p = `${c}.pr-review.${num}`; fs.mkdirSync(p, { recursive: true }); return { path: p, moved: true, dirty: false }; },
      ensureExclude: async (c, lines) => log('ensureExclude', lines),
      mergeBase: async () => 'b',
      fileStates: async (wt, paths) => Object.fromEntries(paths.map((p) => [p, `100644 ${p}`])),
      skillTrees: async () => [],
      overlaySkills: async (wt, rev, trees) => { log('overlaySkills', [rev, trees]); },
      restoreSkills: async (wt, dirs) => { log('restoreSkills', dirs); },
      diff: async (c, from, to) => { log('diff', [from, to]); return `diff ${from}..${to}\n`; },
      reachable: async () => true,
      latestSubmittedReviewSha: async () => null,
      discussion: async () => '# Discussion\n',
      reviewThreads: async () => [],
      orgRepos: async () => [],
      refCopy: async (dir, repo) => { log('refCopy', [dir, repo]); return 'c0ffee1234'; },
      pendingReview: async () => null,
      sessionRows: async () => [],
      runAgent: async (a) => { log('runAgent', a); const r = replies[n++]; return typeof r === 'string' ? { status: 200, sessionId: a.sessionId ?? 's-new', text: r } : r; },
      applyPlan: async (a) => { log('applyPlan', a); return 'R1'; },
      publishReview: async (a) => { log('publishReview', a); return a.reviewId; },
      repoLabels: async () => [{ name: 'bug', description: "Something isn't working" }, { name: 'vc', description: '' }, { name: 'go', description: 'Pull requests that update go code' }, { name: 'P1', description: 'High' }],
      labelPR: async (repo, num, p, labels) => { log('labelPR', [num, p, labels]); return { added: [p, ...labels].filter(Boolean), kept: null }; },
      prMerged: async (repo, num) => { log('prMerged', num); return false; },
      archiveSession: async (a) => { log('archiveSession', [a.sessionId, a.archived]); log('order', 'archive'); return { status: 200 }; },
      moveSession: async (a) => { log('moveSession', [a.sessionId, a.folder]); log('order', 'move'); return { status: 200 }; },
      removeSession: async (a) => { log('removeSession', a.sessionId); log('order', 'remove'); return { status: 200 }; },
      removeWorktree: async (c, num) => { log('removeWorktree', num); log('order', 'worktree'); return 'removed'; },
      deleteRefs: async (c, num) => { log('deleteRefs', num); log('order', 'refs'); },
      ...over,
    };
    const deps = { io, now: () => T, config: { repos: { [REPO]: clone }, apiKey: 'cloudcli-key-123456', cloudcliUrl: 'http://x', secretFiles: [] }, paths };
    const wt = `${clone}.pr-review.1`;
    return {
      tmp, clone, paths, io, deps, calls, wt, ctx: path.join(wt, '.pr-review', 'context'), record: path.join(tmp, 'prs', 'O__r', '1'),
      state: () => JSON.parse(fs.readFileSync(paths.state, 'utf8')),
      pr1: () => JSON.parse(fs.readFileSync(paths.state, 'utf8')).prs[`${REPO}#1`],
      stateWrites: () => (calls.writeJsonAtomic ?? []).filter((p) => p === paths.state).length,
    };
  };
  const K = `${REPO}#1`;
  const AUTO_SETTINGS = '{"permissions":{"deny":["Read(~/.ssh/**)","Read(~/.config/**)","Read(~/.claude/**)","Read(~/.claude-code-ui/**)","Read(~/.cloudcli/**)","AskUserQuestion","ExitPlanMode","Bash(gh:*)",'
    + '"Read(~/.local/share/cloudcli-pr-review/**)","Edit(~/.local/share/cloudcli-pr-review/**)","Write(~/.local/share/cloudcli-pr-review/**)",'
    + '"Edit(~/.cache/cloudcli-pr-review/**)","Write(~/.cache/cloudcli-pr-review/**)","Bash(node *handoff.mjs*)"]}}';
  // An imported PR whose matching session lives in its own folder, `<clone>.sdlr`.
  const setup = (folderSettings, replies) => {
    const w = world({ entries: entry({ importable: true, status: 'new', reasons: ['new'] }), replies });
    const folder = w.clone + '.sdlr';
    fs.mkdirSync(path.join(folder, '.claude'), { recursive: true });
    if (folderSettings) fs.writeFileSync(path.join(folder, '.claude', 'settings.json'), JSON.stringify(folderSettings));
    w.io.sessionRows = async () => [{ session_id: 's-imp', custom_name: 'PR 1 audit', project_path: folder, updated_at: '2026-12-05 10:00:00' }];
    return { w, folder };
  };
  const tmps = [];

  const serverTests = [
    ['poll survives gh failure', async () => {
      const w = world({ prs: { 'O/a': new Error('gh: HTTP 502'), 'O/b': [mkPr(2, { repo: 'O/b' })] }, repos: {},
        entries: { 'O/a#1': { key: 'O/a#1', repo: 'O/a', number: 1, status: 'reviewed', lastReviewedSha: 'x' } } });
      w.deps.config.repos = { 'O/a': w.clone, 'O/b': w.clone };
      const r = await S.pollOnce(w.deps);
      const s = w.state();
      assert.equal(s.prs['O/a#1'].status, 'reviewed');
      assert.equal(s.prs['O/b#2'].needsRun, true);
      assert.equal(w.stateWrites(), 1);
      assert.match(r.errors.join(), /502/);
      assert.equal(s.repos['O/a'], undefined);
    }],
    ['poll queues new PRs on first watch and records importedAt', async () => {
      const open = [mkPr(1), mkPr(2), mkPr(3, { author: 'liran-funaro' }), mkPr(4, { author: 'dependabot[bot]', authorType: 'Bot' }), mkPr(6, { author: 'coveralls' })];
      const w = world({ prs: { [REPO]: open }, repos: {}, entries: {} });
      w.deps.config.ignoreAuthors = ['coveralls'];
      await S.pollOnce(w.deps);
      let s = w.state();
      assert.equal(s.repos[REPO].importedAt, T);
      assert.deepEqual(Object.keys(s.prs).sort(), [`${REPO}#1`, `${REPO}#2`, `${REPO}#3`]);
      for (const e of Object.values(s.prs)) assert.deepEqual([e.status, e.needsRun, e.importable, e.imported, e.mode], ['new', true, e.number !== 3, undefined, 'auto'],
        'his own #3 too, but never importing his sessions on it');
      open.push(mkPr(5, { association: 'FIRST_TIME_CONTRIBUTOR' }));
      w.deps.now = () => T + 10 * min;
      await S.pollOnce(w.deps);
      s = w.state();
      assert.equal(s.repos[REPO].importedAt, T);
      assert.deepEqual([s.prs[`${REPO}#5`].importable, s.prs[`${REPO}#5`].mode], [false, 'default']);
    }],
    ['poll stores approved, /status shows it, and runs ignore it', async () => {
      const open = [mkPr(1, { approved: true }), mkPr(2)];
      const w = world({ prs: { [REPO]: open }, entries: {} });
      await S.pollOnce(w.deps);
      const s = w.state();
      assert.deepEqual([s.prs[`${REPO}#1`].approved, s.prs[`${REPO}#2`].approved], [true, false], 'stored from the poll');
      assert.deepEqual([s.prs[`${REPO}#1`].needsRun, s.prs[`${REPO}#2`].needsRun], [true, true], 'an approved PR is still queued');
      const status = await S.handle(w.deps, 'GET', '/status');
      assert.deepEqual(status.prs.map((p) => [p.number, p.approved]).sort(), [[1, true], [2, false]], '/status exposes it');
      open[0] = mkPr(1);
      await S.pollOnce(w.deps);
      assert.equal(w.pr1().approved, false, 'a dismissed approval clears on the next poll');
      open[0] = mkPr(1, { mergeState: 'DIRTY' });
      await S.pollOnce(w.deps);
      assert.equal((await S.handle(w.deps, 'GET', '/status')).prs.find((p) => p.number === 1).mergeState, 'DIRTY', 'the merge state is stored and shown');
      open[0] = mkPr(1, { mergeState: 'UNKNOWN' });
      await S.pollOnce(w.deps);
      assert.equal(w.pr1().mergeState, 'DIRTY', 'UNKNOWN (not computed yet) keeps the last known state');
      open[0] = mkPr(1, { mergeState: 'CLEAN' });
      await S.pollOnce(w.deps);
      assert.equal(w.pr1().mergeState, 'CLEAN', 'a rebase clears it');
    }],
    ['a reviewed PR is pending-review while his draft is open or he never submitted; the stored status and runs ignore it', async () => {
      const open = [mkPr(1, { headSha: 'h1' })];
      const mine = [{ kind: 'review', author: 'liran-funaro', authorType: 'User', at: T - 30 * min }]; // his own submit: not a reason to run
      const w = world({ prs: { [REPO]: open }, io: { listEvents: async () => mine },
        entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, lastRunAt: T - 10 * min }) });
      const see = async (over) => {
        open[0] = mkPr(1, { headSha: 'h1', ...over });
        await S.pollOnce(w.deps);
        const p = (await S.handle(w.deps, 'GET', '/status')).prs[0];
        return [w.pr1().status, w.pr1().needsRun, w.pr1().published, p.status, p.published];
      };
      assert.deepEqual(await see({ myPending: false, mySubmittedAt: null }), ['reviewed', false, false, 'reviewed', false], 'no comment and no summary: nothing is pending (#998)');
      assert.deepEqual([(await S.handle(w.deps, 'GET', '/status')).prs[0].statusDetail, (await S.handle(w.deps, 'GET', '/badge')).count], ['nothing to publish: the review left no comments', 0]);
      fs.mkdirSync(w.record, { recursive: true });
      fs.writeFileSync(path.join(w.record, 'summary.md'), 'Please split it.');
      assert.deepEqual(await see({ myPending: false, mySubmittedAt: null }), ['reviewed', false, false, 'pending-review', false], 'summary only: nothing submitted yet');
      assert.deepEqual(await S.handle(w.deps, 'GET', '/badge'), { count: 1 }, 'the tab badge counts it');
      assert.equal((await S.handle(w.deps, 'GET', '/status')).prs[0].needsYou, true, 'and its row says so, for the dot');
      await see({ myPending: false, mySubmittedAt: null, draft: true });
      assert.deepEqual(await S.handle(w.deps, 'GET', '/badge'), { count: 0 }, 'but not a draft PR');
      assert.equal((await S.handle(w.deps, 'GET', '/status')).prs[0].needsYou, false);
      assert.deepEqual(await see({ myPending: true, mySubmittedAt: T - 30 * min }), ['reviewed', false, false, 'pending-review', false], 'an open draft keeps it pending');
      assert.deepEqual(await see({ myPending: false, mySubmittedAt: T - 30 * min }), ['reviewed', false, true, 'published-review', true], 'submitted, no draft open');
      assert.deepEqual(await S.handle(w.deps, 'GET', '/badge'), { count: 0 }, 'nor a published one');
      // The agent would approve it: it needs Liran again, until he approves that commit himself.
      w.deps.state.prs[K].agentApproved = true;
      w.deps.state.prs[K].agentApprovedSha = 'h1';
      let row = (await S.handle(w.deps, 'GET', '/status')).prs[0];
      assert.deepEqual([row.status, row.agentApproved, row.needsYou, (await S.handle(w.deps, 'GET', '/badge')).count], ['published-review', true, true, 1], 'agent-approved counts');
      await see({ myPending: false, mySubmittedAt: T - 30 * min, myApprovedSha: 'h1' });
      row = (await S.handle(w.deps, 'GET', '/status')).prs[0];
      assert.deepEqual([row.agentApproved, row.needsYou, (await S.handle(w.deps, 'GET', '/badge')).count], [false, false, 0], 'until he approves that commit');
      await see({ myPending: false, mySubmittedAt: T - 30 * min, myApprovedSha: null });
      assert.deepEqual(await see({ myPending: false, mySubmittedAt: T - 90 * min }), ['reviewed', false, true, 'published-review', true],
        'a re-run after his submit that added no comments (as #933 after its approval) is still published');
      assert.equal(L.needsRun(w.pr1(), open[0], mine, { me: 'liran-funaro' }).needed, false, 'needsRun ignores his own review');
      // New commits: waiting; the run that follows is pending-review until the poll sees no open draft.
      assert.deepEqual(await see({ headSha: 'h2', myPending: false, mySubmittedAt: T - 30 * min }), ['waiting', true, true, 'waiting', true],
        'waiting, though what GitHub says stands: a run with nothing to publish leaves it published (#991)');
      assert.equal((await S.handle(w.deps, 'GET', '/status')).prs[0].statusDetail, 'new commits since the last review', 'a waiting PR says why');
      w.deps.now = () => T + 70 * min; // past the hourly limit
      w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h1', myPending: true, mySubmittedAt: T - 30 * min })];
      await S.runOne(K, w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().published], ['reviewed', true], 'a run that left nothing in the draft to publish keeps it published (#991)');
      w.io.listOpenPRs = async (r) => open;
      assert.deepEqual(await see({ myPending: true, mySubmittedAt: T - 30 * min }), ['reviewed', false, false, 'pending-review', false], 'the run opened a draft');
      assert.deepEqual(await see({ myPending: false, mySubmittedAt: T + 80 * min }), ['reviewed', false, true, 'published-review', true], 'published again');
    }],
    ['poll marks closed PRs', async () => {
      const w = world({ prs: { [REPO]: [] }, entries: entry({ status: 'reviewed', needsRun: false }) });
      await S.pollOnce(w.deps);
      assert.equal(w.pr1().status, 'closed');
    }],
    ['poll tells merged from closed, once, and checks an older closed entry', async () => {
      const w = world({ prs: { [REPO]: [] }, io: { prMerged: async (r, num) => { (w.calls.prMerged ??= []).push(num); return num === 1; } },
        entries: { ...entry({ status: 'reviewed', needsRun: false }), [`${REPO}#2`]: { key: `${REPO}#2`, repo: REPO, number: 2, status: 'closed', needsRun: false } } });
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().status, w.state().prs[`${REPO}#2`].status], ['merged', 'closed'], 'merged when GitHub says merged, else closed');
      assert.deepEqual(w.calls.prMerged.sort(), [1, 2], 'a closed entry from before the lookup is checked too');
      await S.pollOnce(w.deps);
      assert.equal(w.calls.prMerged.length, 2, 'each is looked up once');
      const f = world({ prs: { [REPO]: [] }, entries: entry({ status: 'reviewed', needsRun: false }), io: { prMerged: async () => { throw new Error('gh: HTTP 502'); } } });
      assert.match((await S.pollOnce(f.deps)).errors.join(), /502/);
      assert.deepEqual([f.pr1().status, f.pr1().mergeChecked], ['closed', false], 'a failed lookup is closed for now and asked again');
      const reopened = world({ entries: entry({ status: 'merged', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0 }) });
      await S.pollOnce(reopened.deps);
      assert.equal(reopened.pr1().status, 'reviewed', 'a merged entry back in the open list is watched again');
      assert.match((await S.handle(world({ entries: entry({ status: 'merged' }) }).deps, 'POST', '/run', { key: K })).error, /merged/, 'Review now refuses a merged PR');
    }],
    ['end: a merged PR is put away in order, once: sessions to the clone, worktree and refs, archive', async () => {
      const w = world({ prs: { [REPO]: [] }, io: { prMerged: async () => true } });
      const sdlr = w.clone + '.sdlr';
      w.deps.state = { repos: {}, prs: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0,
        sessionId: 's1', sessionFolder: w.wt, earlierSessionId: 's-imp', earlierSessionFolder: sdlr, archived: true }) };
      await S.pollOnce(w.deps);
      assert.deepEqual(w.calls.order, ['move', 'move', 'worktree', 'refs', 'archive', 'archive'], 'move, then the worktree and its refs, then archive');
      assert.deepEqual(w.calls.moveSession, [['s1', w.clone], ['s-imp', w.clone]], "both sessions, its own and the imported one, move to the repo's clone");
      assert.deepEqual(w.calls.archiveSession, [['s1', true], ['s-imp', true]]);
      const e = w.pr1();
      assert.deepEqual([e.status, e.endedAt, e.statusDetail, e.archived], ['merged', T, '', undefined], 'endedAt is when the plugin first saw it end');
      assert.deepEqual(e.ended, { moved: { s1: w.wt, 's-imp': sdlr }, worktree: 'removed', archived: true }, 'each step is recorded, with where each session was');
      w.deps.now = () => T + 10 * min;
      await S.pollOnce(w.deps);
      assert.deepEqual([w.calls.order.length, w.pr1().endedAt], [6, T], 'done once, and the clock is not reset');
      const row = S.statusJson(w.deps).prs[0];
      assert.deepEqual([row.endedAt, row.removeAt], [T, T + 7 * 24 * 60 * min], '/status says when it will be removed');
      w.deps.config.pruneDays = 2;
      assert.equal(S.statusJson(w.deps).prs[0].removeAt, T + 2 * 24 * 60 * min, 'after pruneDays');

      const dirty = world({ prs: { [REPO]: [] }, entries: entry({ status: 'reviewed', needsRun: false, sessionId: 's1' }),
        io: { removeWorktree: async () => { (dirty.calls.order ??= []).push('worktree'); return 'kept'; } } });
      await S.pollOnce(dirty.deps);
      assert.deepEqual(dirty.calls.order, ['move', 'worktree', 'archive'], 'a dirty worktree keeps its refs, and the session is still archived');
      assert.deepEqual([dirty.pr1().status, dirty.pr1().statusDetail, dirty.pr1().ended.worktree], ['closed', 'worktree kept: uncommitted changes', 'kept']);
      const none = world({ prs: { [REPO]: [] }, entries: entry({ status: 'reviewed', needsRun: false }) });
      await S.pollOnce(none.deps);
      assert.deepEqual([none.calls.order, none.pr1().ended], [['worktree', 'refs'], { moved: {}, worktree: 'removed', archived: true }], 'no session: only the worktree, and done');
    }],
    ['end: a failed step is retried on a later poll from where it stopped', async () => {
      let fail = 's-imp';
      const w = world({ prs: { [REPO]: [] }, entries: entry({ status: 'reviewed', needsRun: false, sessionId: 's1', earlierSessionId: 's-imp' }),
        io: { moveSession: async (a) => { (w.calls.moveSession ??= []).push(a.sessionId); return a.sessionId === fail ? { status: 500, error: 'db locked' } : { status: 200 }; } } });
      assert.match((await S.pollOnce(w.deps)).errors.join(), /O\/r#1: moving session s-imp failed \(500\): db locked/);
      assert.deepEqual([w.pr1().ended, w.calls.removeWorktree], [{ moved: { s1: null } }, undefined], 'the worktree stays while a session may still be in it');
      fail = null;
      w.io.removeWorktree = async () => { throw new Error('git worktree remove failed: locked'); };
      assert.match((await S.pollOnce(w.deps)).errors.join(), /locked/);
      assert.deepEqual(w.calls.moveSession, ['s1', 's-imp', 's-imp'], 'only the session that had not moved is moved again');
      assert.deepEqual([w.pr1().ended.worktree, w.calls.archiveSession], [undefined, undefined], 'nothing is archived before the worktree step');
      w.io.removeWorktree = async () => 'removed';
      w.io.archiveSession = async (a) => ({ status: 500, error: 'db locked' });
      assert.match((await S.pollOnce(w.deps)).errors.join(), /archiving session s1 failed \(500\): db locked/);
      assert.deepEqual([w.pr1().ended.worktree, w.pr1().ended.archived, w.calls.deleteRefs], ['removed', undefined, [1]]);
      w.io.archiveSession = async () => ({ status: 200 });
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().ended, w.calls.moveSession.length], [{ moved: { s1: null, 's-imp': null }, worktree: 'removed', archived: true }, 3]);
    }],
    ['reopen: the worktree comes back, the sessions move back and are restored, and the clock is cleared', async () => {
      const w = world({ prs: { [REPO]: [] }, io: { prMerged: async () => true } });
      const sdlr = w.clone + '.sdlr';
      fs.mkdirSync(sdlr);
      w.deps.state = { repos: {}, prs: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0,
        sessionId: 's1', sessionFolder: w.wt, earlierSessionId: 's-imp', earlierSessionFolder: sdlr, worktree: w.wt }) };
      await S.pollOnce(w.deps);
      fs.rmSync(sdlr, { recursive: true });
      w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h1' })];
      let restore = { status: 500, error: 'db locked' };
      w.io.archiveSession = async (a) => { (w.calls.archiveSession ??= []).push([a.sessionId, a.archived]); return a.archived ? { status: 200 } : restore; };
      w.io.fetchHead = async (c, repo, num, baseRef) => { (w.calls.fetchHead ??= []).push([num, baseRef]); return 'h1'; };
      await S.pollOnce(w.deps);
      assert.deepEqual(w.calls.fetchHead, [[1, undefined]], 'the head is fetched again');
      assert.ok(fs.existsSync(w.wt), 'and the worktree recreated');
      assert.deepEqual(w.calls.moveSession.slice(2), [['s1', w.wt], ['s-imp', w.wt]], 'each session moves back where it was, or into the worktree when that folder is gone');
      assert.deepEqual([w.pr1().status, w.pr1().endedAt, w.pr1().ended], ['reviewed', undefined, { moved: {}, archived: true }], 'a failed restore is retried, with the clock cleared');
      assert.equal(L.isEligible({ ...w.pr1(), needsRun: true }, T, 60), false, 'and nothing runs until it is back');
      assert.equal((await S.runOne(K, w.deps)).statusDetail, 'reopened: its sessions are not back in place yet; retried on a later poll', '--once neither');
      restore = { status: 200 };
      await S.pollOnce(w.deps);
      assert.deepEqual(w.calls.archiveSession.slice(-2), [['s1', false], ['s-imp', false]], 'the sessions are restored');
      assert.equal(w.pr1().ended, undefined, 'and the entry is open again');
      assert.equal(w.calls.fetchHead.length, 1, 'the worktree was recreated once');
    }],
    ['prune: after pruneDays the sessions, worktree, refs, record and entry go; never before', async () => {
      const ended = { moved: { s1: null, 's-imp': null }, worktree: 'removed', archived: true };
      const w = world({ prs: { [REPO]: [] }, entries: entry({ status: 'merged', needsRun: false, sessionId: 's1', earlierSessionId: 's-imp', endedAt: T - 7 * 24 * 60 * min + min, ended }) });
      fs.mkdirSync(path.join(w.record, 'backup'), { recursive: true });
      fs.writeFileSync(path.join(w.record, 'summary.md'), 'x');
      await S.pollOnce(w.deps);
      assert.deepEqual([w.calls.order, Object.keys(w.state().prs)], [undefined, [K]], 'a minute before pruneDays nothing goes');
      w.deps.now = () => T + min;
      await S.pollOnce(w.deps);
      assert.deepEqual(w.calls.order, ['remove', 'remove', 'worktree', 'refs'], 'the sessions are removed first, then the worktree (unless dirty) and its refs');
      assert.deepEqual(w.calls.removeSession, ['s1', 's-imp'], 'both sessions');
      assert.deepEqual([fs.existsSync(w.record), w.state().prs], [false, {}], 'its record dir and its entry are gone');
      w.io.listOpenPRs = async () => [mkPr(1)];
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().needsRun, w.pr1().ended], ['new', true, undefined], 'seen again, it is a new PR');
      const open = world({ entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, endedAt: T - 30 * 24 * 60 * min }) });
      await S.pollOnce(open.deps);
      assert.deepEqual([open.calls.removeSession, open.pr1().status], [undefined, 'reviewed'], 'an open PR is never pruned');
      const later = world({ prs: { [REPO]: [] }, entries: entry({ status: 'closed', mergeChecked: true, endedAt: T - 3 * 24 * 60 * min, ended }) });
      later.deps.config.pruneDays = 3;
      await S.pollOnce(later.deps);
      assert.deepEqual(later.state().prs, {}, 'pruneDays is read from the config');
    }],
    ['patch 29 missing: each step waits for a later poll, a missing session does not', async () => {
      let reply = { status: 404, error: 'Cannot POST /api/agent/sessions/s1/cwd' };
      const w = world({ prs: { [REPO]: [] }, io: { moveSession: async () => reply }, entries: entry({ status: 'reviewed', needsRun: false, sessionId: 's1' }) });
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().ended, w.calls.order, w.state().sessionPatchMissing], ['closed', { moved: {} }, undefined, true], 'nothing after the move is done');
      assert.equal(S.statusJson(w.deps).sessionPatchMissing, true, 'the tab is told');
      reply = { status: 501, error: 'kit-agents.js is not installed' };
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().ended, w.state().sessionPatchMissing], [{ moved: {} }, true], 'a 501 (no kit-agents.js) is the route missing too');
      reply = { status: 404, code: 'SESSION_NOT_FOUND', error: 'Session "s1" was not found' };
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().ended, w.state().sessionPatchMissing], [{ moved: { s1: null }, worktree: 'removed', archived: true }, false], 'a session CloudCLI no longer has is done, and a route that answers clears the banner');
      const p = world({ prs: { [REPO]: [] }, io: { removeSession: async () => ({ status: 404, error: 'Cannot DELETE' }) },
        entries: entry({ status: 'merged', needsRun: false, sessionId: 's1', endedAt: 1, ended: { moved: {}, worktree: 'removed', archived: true } }) });
      await S.pollOnce(p.deps);
      assert.deepEqual([Object.keys(p.state().prs), p.state().sessionPatchMissing, p.calls.removeWorktree], [[K], true, undefined], 'a prune waits for the route too');
    }],
    ['poll re-queues a reviewed PR on a new head', async () => {
      const w = world({ entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'old', lastEventAt: 0 }) });
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().needsRun, w.pr1().reasons], ['waiting', true, ['commits']]);
    }],
    ['run: a good review is written and recorded, and Liran keeps his comments', async () => {
      const his = { id: 'c1', threadId: 't1', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, originalLine: 3, body: 'his point' };
      const w = world({ replies: [block({ body: 'review', comments: [], audit: agree('c1') })], io: { pendingReview: async () => ({ id: 'R', body: '', comments: [his] }) } });
      w.deps.config.autoPublish = false; // posted.json is what this checks: a publish would drop it
      await S.runOne(K, w.deps);
      const e = w.pr1();
      assert.deepEqual([e.status, e.lastReviewedSha, e.lastRunAt, e.needsRun, e.sessionId, e.sessionFolder], ['reviewed', 'h1', T, false, 's-new', w.wt]);
      assert.equal(w.calls.applyPlan.length, 1);
      assert.equal(w.calls.applyPlan[0].reviewId, 'R');
      assert.deepEqual(w.calls.applyPlan[0].plan.deletes, []);
      const a = w.calls.runAgent[0];
      assert.deepEqual([a.projectPath, a.sessionId, a.mode, a.model], [w.wt, undefined, 'auto', 'opus']);
      assert.ok(a.message.includes(w.ctx) && !a.message.includes('{{') && a.message.includes('GitHub login `liran-funaro`'));
      assert.ok(!fs.existsSync(path.join(w.wt, '.pr-review', 'posted.json')));
      const posted = JSON.parse(fs.readFileSync(path.join(w.record, 'posted.json'), 'utf8'));
      assert.equal(posted.comments[0].liran, true);
      assert.ok(!('bodyLiran' in posted));
      assert.equal(fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), 'review', 'the summary is in the record dir');
      assert.equal(S.statusJson(w.deps).prs[0].summary, 'review', '/status carries it');
      assert.equal(fs.readFileSync(path.join(w.record, 'brief.md'), 'utf8'), PRIO.brief, 'the brief is beside it');
      assert.equal(S.statusJson(w.deps).prs[0].brief, PRIO.brief, '/status carries the brief too');
      assert.deepEqual([e.priority, e.priorityWhy], [PRIO.priority, PRIO.priorityWhy], 'the priority is on the entry');
      assert.deepEqual([e.effort, e.effortWhy], [PRIO.effort, PRIO.effortWhy], 'and its effort');
      assert.deepEqual([S.statusJson(w.deps).prs[0].priority, S.statusJson(w.deps).prs[0].priorityWhy], [PRIO.priority, PRIO.priorityWhy], 'and in /status');
      assert.equal(fs.readFileSync(path.join(w.wt, '.claude', 'settings.local.json'), 'utf8').trim(), AUTO_SETTINGS);
      assert.deepEqual(w.calls.ensureExclude, [['.pr-review*/', '.claude/settings.local.json']]);
      const prMd = fs.readFileSync(path.join(w.ctx, 'pr.md'), 'utf8');
      assert.match(prMd, /This run may build and run tests: yes/);
      assert.match(prMd, /#12/);
      const pending = JSON.parse(fs.readFileSync(path.join(w.ctx, 'pending-review.json'), 'utf8'));
      assert.equal(pending.comments[0].origin, 'liran-added');
      for (const f of ['diff.patch', 'discussion.md']) assert.ok(fs.existsSync(path.join(w.ctx, f)), f);
    }],
    ['run: a fresh answer without a priority is asked once more, and the corrected one replaces the last', async () => {
      const w = world({ entries: entry({ priority: 'P3', priorityWhy: 'old' }),
        replies: [fence({ body: 'x', comments: [] }), block({ priority: 'P0', priorityWhy: 'breaks main', body: 'x', comments: [] })] });
      await S.runOne(K, w.deps);
      assert.match(w.calls.runAgent[1].message, /^Your reply had no valid review block \(errors: the review block needs "priority": one of "P0", "P1", "P2", "P3"; the review block needs "priorityWhy"/);
      assert.deepEqual([w.pr1().status, w.pr1().priority, w.pr1().priorityWhy, w.calls.applyPlan.length], ['reviewed', 'P0', 'breaks main', 1]);
    }],
    ['run: 409 keeps the PR waiting and doesn\'t count a run', async () => {
      const w = world({ entries: entry({ lastRunAt: T - 120 * min, sessionId: 's-old', briefed: true, promptId: PROMPT_ID }), replies: [{ status: 409, error: 'busy' }] });
      await S.runOne(K, w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().lastRunAt, w.pr1().needsRun], ['waiting', T - 120 * min, true]);
      assert.match(w.calls.runAgent[0].message, /^PR O\/r#1 changed: new commits\. Context refreshed in /);
      assert.match(w.calls.runAgent[0].message, /Every finding is a comment, on its line or at the top of the most relevant file\. Its `brief` \(for Liran.*\) covers the whole review as it now stands\. Its `body` \(the review body for the author\) covers only what is new since the last published review, `""` when there is nothing new for the author\. Include both every time, and `agentApproved`, judged again at this head, and `audit`, a verdict on each of Liran's pending comments\. Never write the 🤖 mark yourself/,
        'the short update asks for both summaries, the body only for what is new since the last publish, and no mark');
    }],
    ['run: a session briefed with an older prompt gets the new one in full, then the short update', async () => {
      const w = world({ entries: entry({ lastRunAt: T - 120 * min, sessionId: 's-old', briefed: true, promptId: 'old' }),
        replies: [block({ body: 'x', comments: [] })] });
      w.deps.config.requiredSkills = [];
      await S.runOne(K, w.deps);
      assert.match(w.calls.runAgent[0].message, /^The review instructions changed\. These replace the ones you were given before:\n\nYou are reviewing pull request O\/r#1/);
      assert.equal(w.pr1().promptId, PROMPT_ID, 'the session is now briefed with this prompt');
      assert.equal(w.pr1().status, 'reviewed');
    }],
    ['run: claude-config PR is skipped', async () => {
      const w = world({ io: { changedFiles: async (wt, base) => { w.calls.changedFiles = [wt, base]; return ['src/a.go', '.claude/settings.json']; } } });
      await S.runOne(K, w.deps);
      const e = w.pr1();
      assert.equal(e.status, 'skipped');
      assert.match(e.statusDetail, /\.claude\/settings\.json/);
      assert.equal(e.lastReviewedSha, 'h1');
      assert.equal(w.calls.runAgent, undefined);
      assert.deepEqual(w.calls.changedFiles, [w.wt, 'refs/pr-review/1-base']);
      assert.ok(!fs.existsSync(path.join(w.wt, '.claude', 'settings.local.json')), 'nothing written into a skipped worktree');
    }],
    ['run: Review anyway allows a skipped PR\'s Claude files as they are, at that commit and any later one that keeps them', async () => {
      let head = 'h1', dirty = false, files = ['.claude/skills/pr-review/SKILL.md'];
      const blob = { '.claude/skills/pr-review/SKILL.md': 'v1', '.mcp.json': 'm1' };
      const w = world({ replies: ['x', 'y', 'z', 'w', 'v', 'u', 't', 's'].map((body) => block({ body, comments: [] })), io: {
        fetchHead: async () => head,
        ensureWorktree: async (c, num) => { const p = `${c}.pr-review.${num}`; fs.mkdirSync(p, { recursive: true }); return { path: p, moved: true, dirty }; },
        changedFiles: async () => files,
        fileStates: async (wt, paths) => Object.fromEntries(paths.map((p) => [p, `100644 ${blob[p]}`])) } });
      w.deps.config.requiredSkills = [];
      const again = async () => { Object.assign(w.deps.state.prs[K], { needsRun: true, manual: true }); await S.runOne(K, w.deps); };
      await S.runOne(K, w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().claudeHeld], ['skipped', { '.claude/skills/pr-review/SKILL.md': '100644 v1' }], 'the skip records the files as they are');
      assert.match((await S.handle(w.deps, 'POST', '/run', { key: K, allowClaude: 'yes' })).error, /is skipped/, 'only a literal true allows');
      assert.equal(w.pr1().claudeAllowed, undefined);
      assert.equal((await S.handle(w.deps, 'POST', '/run', { key: K, allowClaude: true })).error, undefined);
      assert.deepEqual(w.pr1().claudeAllowed, { '.claude/skills/pr-review/SKILL.md': '100644 v1' }, 'allowed as they were when skipped');
      await S.settled();
      assert.equal(w.pr1().status, 'reviewed', `reviewed with its Claude files: ${w.pr1().statusDetail}`);
      assert.match(w.pr1().statusDetail, /Claude settings files are as Liran allowed them: \.claude\/skills\/pr-review\/SKILL\.md/);
      assert.match((await S.handle(w.deps, 'POST', '/run', { key: K, allowClaude: true })).error, /not skipped/, 'Review anyway is for a skipped PR');
      head = 'h2'; // a new push that leaves the file alone
      await again();
      assert.equal(w.pr1().status, 'reviewed', 'runs as any PR does');
      head = 'h3'; blob['.claude/skills/pr-review/SKILL.md'] = 'v2'; files = ['.claude/skills/pr-review/SKILL.md', '.mcp.json'];
      await again();
      assert.deepEqual([w.pr1().status, w.pr1().statusDetail], ['skipped', 'PR changes Claude settings: .claude/skills/pr-review/SKILL.md, .mcp.json'], 'an edited or a new file is skipped again, and named');
      await S.handle(w.deps, 'POST', '/run', { key: K, allowClaude: true });
      await S.settled();
      assert.equal(w.pr1().status, 'reviewed');
      head = 'h4'; blob['.claude/skills/pr-review/SKILL.md'] = 'v1';
      await again();
      assert.deepEqual([w.pr1().status, w.pr1().statusDetail], ['skipped', 'PR changes Claude settings: .claude/skills/pr-review/SKILL.md'], 'only the changed one is named');
      blob['.claude/skills/pr-review/SKILL.md'] = 'v2'; dirty = true; // as allowed, but the worktree may be pinned behind by uncommitted changes
      await again();
      assert.deepEqual([w.pr1().status, w.pr1().statusDetail], ['skipped', 'PR changes Claude settings: .claude/skills/pr-review/SKILL.md, .mcp.json'], 'a dirty worktree does not count, and names them all');
      assert.equal(w.calls.runAgent.length, 3, 'the agent ran at h1, h2 and h3');
      // The older OK, of one commit, from before the states were kept: that commit runs once, and its states are kept.
      dirty = false; head = 'h5';
      Object.assign(w.deps.state.prs[K], { claudeAllowed: undefined, claudeHeld: undefined, claudeAllowedSha: 'h5' });
      await again();
      assert.deepEqual([w.pr1().status, w.pr1().claudeAllowedSha, w.pr1().claudeAllowed],
        ['reviewed', undefined, { '.claude/skills/pr-review/SKILL.md': '100644 v2', '.mcp.json': '100644 m1' }]);
      Object.assign(w.deps.state.prs[K], { status: 'skipped', claudeHeld: undefined, claudeAllowed: undefined });
      await S.handle(w.deps, 'POST', '/run', { key: K, allowClaude: true });
      await S.settled();
      assert.deepEqual([w.pr1().status, w.pr1().statusDetail.split(':')[0]], ['reviewed', 'its Claude settings files are as Liran allowed them'], 'a skip with no states recorded allows its commit');
      // Allowed at h5 the old way, then a push that keeps the files: their states at h5 are what he allowed.
      const at = {};
      w.io.fileStates = async (wt, paths, rev = 'HEAD') => { at[rev] = true; return Object.fromEntries(paths.map((p) => [p, `100644 ${rev === 'HEAD' ? blob[p] : 'old-' + p}`])); };
      Object.assign(w.deps.state.prs[K], { claudeAllowed: undefined, claudeAllowedSha: 'h5' });
      head = 'h6';
      await again();
      assert.deepEqual([w.pr1().status, at.h5], ['skipped', true], 'read at h5: changed since, so skipped');
      w.io.fileStates = async (wt, paths) => Object.fromEntries(paths.map((p) => [p, `100644 ${blob[p]}`]));
      Object.assign(w.deps.state.prs[K], { claudeAllowed: undefined, claudeAllowedSha: 'h5' });
      head = 'h7';
      await again();
      assert.deepEqual([w.pr1().status, w.pr1().claudeAllowedSha], ['reviewed', undefined], 'the same at h5: a new push runs, and the old OK is replaced by the states');
    }],
    ['run: rule 2 holds against the dirty-worktree swap (A tracks hooks, B reverts them)', async () => {
      // A fake git: commits and the files each changes; the worktree is dirty when the plugin's settings.local.json
      // overwrote a tracked one, and a dirty worktree is not moved (as io.ensureWorktree does).
      const files = { A: ['.claude/settings.json', '.claude/settings.local.json'], B: ['src/a.go'] };
      let fetched = 'A', at = null;
      const w = world({ replies: [block({ comments: [] })], io: {
        fetchHead: async () => fetched,
        ensureWorktree: async (c, num, sha) => {
          const p = `${c}.pr-review.${num}`;
          fs.mkdirSync(p, { recursive: true });
          const dirty = at !== null && files[at].includes('.claude/settings.local.json') && fs.existsSync(path.join(p, '.claude', 'settings.local.json'));
          if (!dirty) at = sha;
          return { path: p, moved: !dirty, dirty };
        },
        changedFiles: async () => files[at],
      } });
      await S.runOne(K, w.deps);
      assert.equal(w.pr1().status, 'skipped');
      assert.ok(!fs.existsSync(path.join(w.wt, '.claude', 'settings.local.json')), 'A\'s tracked settings.local.json was not overwritten');
      fetched = 'B';
      w.deps.state.prs[K].needsRun = true;
      await S.runOne(K, w.deps);
      assert.deepEqual([at, w.pr1().status, w.calls.runAgent.length], ['B', 'reviewed', 1], 'clean worktree moved to B, which is reviewed');
      // The same swap where a worktree was already left dirty at A (by an older plugin, or by hand): checked as is.
      const d = world({ io: { fetchHead: async () => 'B', ensureWorktree: async (c, num) => {
        const p = `${c}.pr-review.${num}`; fs.mkdirSync(p, { recursive: true }); return { path: p, moved: false, dirty: true };
      }, changedFiles: async () => files.A } });
      await S.runOne(K, d.deps);
      assert.deepEqual([d.pr1().status, d.calls.runAgent], ['skipped', undefined]);
    }],
    ['run: bad output writes nothing', async () => {
      const w = world({ replies: ['no fence here', 'still none'] });
      await S.runOne(K, w.deps);
      assert.equal(w.calls.applyPlan, undefined);
      assert.equal(w.pr1().status, 'failed');
      assert.match(w.pr1().statusDetail, /^bad output/);
      assert.equal(w.calls.runAgent.length, 2);
      assert.match(w.calls.runAgent[1].message, /^Your reply had no valid review block \(errors: .+\)\. Reply with only the block\.$/);
      assert.equal(w.calls.runAgent[1].sessionId, 's-new');
      assert.equal(w.pr1().lastRunAt, T);
    }],
    ...(() => {
      // The skill check: the worktree has the repo skills `have`, and each agent call leaves the transcript `after[i]`.
      const skill = (...names) => JSON.stringify({ type: 'assistant', message: { content: names.map((n) => ({ type: 'tool_use', name: 'Skill', input: { skill: n } })) } });
      const ALL = ['pr-review', 'development', 'tests', 'ponytail:ponytail-review'];
      const mk = (after, { have = ['pr-review', 'development', 'tests'], transcript = true, ...over } = {}) => {
        const w = world({ replies: [block({ body: 'first', comments: [] }), block({ body: 'second', comments: [] })], ...over });
        for (const s of have) {
          fs.mkdirSync(path.join(w.wt, '.claude', 'skills', s), { recursive: true });
          fs.writeFileSync(path.join(w.wt, '.claude', 'skills', s, 'SKILL.md'), '');
        }
        const jsonl = path.join(w.tmp, 't.jsonl');
        const agent = w.io.runAgent;
        let i = 0;
        w.io.runAgent = async (a) => { fs.writeFileSync(jsonl, after[Math.min(i++, after.length - 1)].join('\n')); return agent(a); };
        w.io.sessionRows = async () => (transcript ? [{ session_id: 's-new', project_path: w.wt, jsonl_path: jsonl, created_at: '2026-12-06 01:59:00' }] : []);
        return w;
      };
      const summary = (w) => fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8');
      return [
        ['run: a review that used every required skill is not asked again', async () => {
          const w = mk([[skill('pr-review', 'development'), skill('tests'), skill('ponytail:ponytail-review')]]);
          await S.runOne(K, w.deps);
          assert.deepEqual([w.pr1().status, w.pr1().statusDetail, w.calls.runAgent.length, summary(w)], ['reviewed', '', 1, 'first']);
        }],
        ['run: missing skills get one follow-up, and its block is the review', async () => {
          const w = mk([[skill('pr-review'), skill('tests')], [skill('pr-review'), skill('tests'), skill('development', 'ponytail:ponytail-review')]]);
          await S.runOne(K, w.deps);
          assert.equal(w.calls.runAgent.length, 2);
          assert.equal(w.calls.runAgent[1].message, 'You did not invoke these skills: development, ponytail:ponytail-review. '
            + 'Invoke them now with the Skill tool, apply them to this review, and reply with the revised block.');
          assert.equal(w.calls.runAgent[1].sessionId, 's-new');
          assert.deepEqual([w.pr1().status, w.pr1().statusDetail, summary(w)], ['reviewed', '', 'second']);
        }],
        ['run: skills still missing after the follow-up: the review is accepted, and the row says so', async () => {
          const w = mk([[skill('pr-review')], [skill('pr-review', 'development', 'ponytail:ponytail-review')]]);
          await S.runOne(K, w.deps);
          assert.deepEqual([w.pr1().status, w.pr1().statusDetail, w.calls.runAgent.length, w.calls.applyPlan.length, summary(w)],
            ['reviewed', 'skills not used: tests', 2, 1, 'second']);
        }],
        ['run: the follow-up is separate from the bad-output retry, each sent once', async () => {
          const w = mk([[skill('pr-review')]], { replies: ['no block', block({ body: 'fixed', comments: [] }), 'no block again', block({ body: 'x', comments: [] })] });
          await S.runOne(K, w.deps);
          assert.match(w.calls.runAgent[1].message, /^Your reply had no valid review block/);
          assert.match(w.calls.runAgent[2].message, /^You did not invoke these skills: development, tests, ponytail:ponytail-review\./);
          assert.deepEqual([w.calls.runAgent.length, w.pr1().status], [3, 'failed'], 'a bad block after the follow-up fails as usual, the retry being spent');
          assert.match(w.pr1().statusDetail, /^bad output/);
        }],
        ['run: a compaction drops the skills invoked before it, unless it carried them over whole', async () => {
          const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted' });
          const carried = (name, content) => JSON.stringify({ type: 'attachment', attachment: { type: 'invoked_skills', skills: [{ name, path: 'x', content }] } });
          const used = L.skillsUsed([skill(...ALL), 'not json', boundary, carried('tests', 'whole'),
            carried('pr-review', 'Base … [… truncated for compaction; use Read on the skill path if you need the full text]'),
            JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'development' } }] } }),
            skill('ponytail:ponytail-review')].join('\n'));
          assert.deepEqual([...used].sort(), ['ponytail:ponytail-review', 'tests']);
          assert.deepEqual([...L.skillsUsed(skill(...ALL))].sort(), [...ALL].sort());
          const w = mk([[skill(...ALL), boundary, skill('pr-review')]]);
          await S.runOne(K, w.deps);
          assert.match(w.calls.runAgent[1].message, /^You did not invoke these skills: development, tests, ponytail:ponytail-review\./);
        }],
        ['run: requiredSkills [] turns the check off, a repo skill the worktree lacks is not required, and no transcript skips it', async () => {
          const off = mk([[]], { transcript: false });
          off.deps.config.requiredSkills = [];
          await S.runOne(K, off.deps);
          assert.deepEqual([off.calls.runAgent.length, off.pr1().statusDetail], [1, '']);
          const lacks = mk([[skill('pr-review', 'ponytail:ponytail-review')]], { have: ['pr-review'] });
          await S.runOne(K, lacks.deps);
          assert.deepEqual([lacks.calls.runAgent.length, lacks.pr1().statusDetail], [1, '']);
          assert.match(fs.readFileSync(path.join(lacks.ctx, 'pr.md'), 'utf8'), /This repo has no `development`, `tests` skills: skip them .*review it as one/, 'and the agent is told so (Chaguar/rfcs)');
          assert.doesNotMatch(fs.readFileSync(path.join(lacks.ctx, 'pr.md'), 'utf8'), /no `pr-review`/, 'not the one it has');
          const plugin = mk([[skill('pr-review')]], { have: ['pr-review'] });
          await S.runOne(K, plugin.deps);
          assert.match(plugin.calls.runAgent[1].message, /^You did not invoke these skills: ponytail:ponytail-review\./, 'a plugin skill is always required');
          const none = mk([[]], { transcript: false });
          await S.runOne(K, none.deps);
          assert.deepEqual([none.calls.runAgent.length, none.pr1().status, none.pr1().statusDetail], [1, 'reviewed', 'skill check skipped: no transcript']);
        }],
        ['run: a saved answer applied without the agent is not skill-checked', async () => {
          const w = mk([[]], { entries: entry({ answeredSha: 'h1', answeredEventAt: 0, lastReviewedSha: 'h0' }) });
          fs.mkdirSync(w.record, { recursive: true });
          fs.writeFileSync(path.join(w.record, 'answer.json'), JSON.stringify({ block: { body: 'saved', comments: [] }, headSha: 'h1', lastEventAt: 0, seen: {}, at: T - min }));
          w.io.sessionRows = async () => assert.fail('no transcript read');
          await S.runOne(K, w.deps);
          assert.deepEqual([w.calls.runAgent, w.pr1().status, w.pr1().statusDetail, summary(w)], [undefined, 'reviewed', 'applied the answer the agent gave before', 'saved']);
        }],
      ];
    })(),
    ['run: secret blocks the write', async () => {
      for (const [secret, name] of [['cloudcli-key-123456', 'apiKey'], ['gho_faketoken_123456', 'gh token'], ['env-secret-value-1', 'SOME_TOKEN']]) {
        const w = world({ replies: [block({ body: `see ${secret}`, comments: [] })] });
        await S.runOne(K, w.deps);
        assert.equal(w.calls.applyPlan, undefined, secret);
        assert.deepEqual([w.pr1().status, w.pr1().statusDetail], ['failed', `secret in review (value of ${name})`]);
        assert.ok(!JSON.stringify(w.state()).includes(secret), 'the value is not stored');
        assert.ok(!fs.existsSync(path.join(w.record, 'summary.md')), 'a summary with a secret is not saved');
      }
      const b = world({ replies: [block({ brief: 'see cloudcli-key-123456', comments: [] })] });
      await S.runOne(K, b.deps);
      assert.deepEqual([b.calls.applyPlan, b.pr1().statusDetail], [undefined, 'secret in review (value of apiKey)'], 'the brief is scanned too');
      assert.ok(!fs.existsSync(path.join(b.record, 'brief.md')));
    }],
    ['run: a plain word under a non-secret env key is not a secret', async () => {
      const w = world({ replies: [block({ body: 'the postgresql backend', comments: [] })] });
      fs.writeFileSync(w.paths.claudeSettings, JSON.stringify({ env: { DB_TYPE: 'postgresql' } }));
      await S.runOne(K, w.deps);
      assert.deepEqual([w.pr1().status, w.calls.applyPlan.length], ['reviewed', 1]);
      const t = world({ replies: [block({ body: 'the postgresql backend', comments: [] })] });
      fs.writeFileSync(t.paths.claudeSettings, JSON.stringify({ env: { API_TOKEN: 'postgresql' } }));
      await S.runOne(K, t.deps);
      assert.deepEqual([t.pr1().status, t.pr1().statusDetail, t.calls.applyPlan], ['failed', 'secret in review (value of API_TOKEN)', undefined]);
    }],
    ['run: draft changed during run → one retry, then fail', async () => {
      // The answer edits c1, which Liran changes under it: the second pass can't reuse it, so it asks.
      let i = 0;
      const edit = block({ comments: [{ id: 'c1', body: 'sharper', reason: 'r' }] });
      const w = world({ replies: [edit, edit],
        io: { pendingReview: async () => ({ id: 'R', body: '', comments: [{ id: 'c1', threadId: 't1', path: 'a.go', line: 3, body: 'v' + i++ }] }) } });
      await S.runOne(K, w.deps);
      assert.equal(w.calls.applyPlan, undefined);
      assert.equal(w.calls.runAgent.length, 2);
      assert.match(w.calls.runAgent[1].message, /changed: Liran edited the pending draft during your run and your last answer no longer fits the draft \(comment c1 changed since that answer\)\./);
      assert.deepEqual([w.pr1().status, w.pr1().statusDetail], ['failed', 'draft changed during run']);
    }],
    ['run: when only Liran\'s draft changed mid-run, the second pass applies the same answer to it', async () => {
      let i = 0;
      const his = (body) => ({ id: 'c1', threadId: 't1', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, originalLine: 3, body });
      const w = world({ replies: [block({ body: 'sum', comments: [], audit: agree('c1') })],
        io: { pendingReview: async () => ({ id: 'R', body: '', comments: [his('his'), ...(i++ ? [{ ...his('his new'), id: 'c2' }] : [])] }) } });
      await S.runOne(K, w.deps);
      assert.deepEqual([w.pr1().status, w.calls.runAgent.length, w.calls.applyPlan.length], ['reviewed', 1, 1]);
      assert.match(w.pr1().statusDetail, /applied the answer the agent gave before; held: 1 of your comments were not audited$/, 'the comment he added meanwhile holds it');
      assert.ok(!fs.existsSync(path.join(w.record, 'answer.json')), 'the answer is dropped once it lands');
      // His edit of a comment the answer audited: the verdict was on the old text, so the agent is asked again.
      let j = 0;
      const e = world({ replies: [block({ body: 'sum', comments: [], audit: agree('c1') }), block({ body: 'sum', comments: [], audit: agree('c1') })],
        io: { pendingReview: async () => ({ id: 'R', body: '', comments: [his(j++ ? 'his, edited' : 'his')] }) } });
      await S.runOne(K, e.deps);
      assert.equal(e.calls.runAgent.length, 2);
      assert.match(e.calls.runAgent[1].message, /your last answer no longer fits the draft \(comment c1 changed since that answer\)/);
    }],
    ['run: a change to the review body alone is not a draft change', async () => {
      let i = 0;
      const w = world({ io: { pendingReview: async () => ({ id: 'R', body: 'his v' + i++, comments: [] }) } });
      await S.runOne(K, w.deps);
      assert.deepEqual([w.pr1().status, w.calls.runAgent.length], ['reviewed', 1]);
    }],
    ['run: a read-only PR\'s worktree denies the tools that would ask, and an auto one gets the auto list back', async () => {
      let association = 'CONTRIBUTOR';
      const w = world({ replies: [block({ comments: [] }), block({ comments: [] })], io: { listOpenPRs: async () => [mkPr(1, { association })] } });
      const file = path.join(w.wt, '.claude', 'settings.local.json');
      await S.runOne(K, w.deps);
      assert.equal(w.calls.runAgent[0].mode, 'default');
      const deny = JSON.parse(fs.readFileSync(file, 'utf8')).permissions.deny;
      assert.deepEqual(deny, [...JSON.parse(AUTO_SETTINGS).permissions.deny, 'Bash', 'WebFetch', 'WebSearch', 'Edit', 'Write', 'NotebookEdit']);
      assert.ok(!deny.some((r) => /^(Read|Grep|Glob)$/.test(r)), 'Read, Grep and Glob stay');
      association = 'MEMBER';
      w.deps.state.prs[K].needsRun = true;
      await S.runOne(K, w.deps);
      assert.equal(w.calls.runAgent[1].mode, 'auto');
      assert.equal(fs.readFileSync(file, 'utf8').trim(), AUTO_SETTINGS, 'rewritten when the mode changes');
    }],
    ['poll and run: a non-contributor\'s PR starts no agent work; Allow adds them to allowAuthors and reviews all their PRs', async () => {
      const first = { author: 'syn', association: 'FIRST_TIME_CONTRIBUTOR' };
      const open = [mkPr(1, first), mkPr(2, first), mkPr(3, { author: 'other', association: 'NONE' }), mkPr(4, { author: 'old', association: 'NONE' })];
      const w = world({ prs: { [REPO]: open }, replies: [block({ body: 'review', comments: [] }), block({ body: 'review', comments: [] })], entries: { [`${REPO}#4`]: { key: `${REPO}#4`, repo: REPO, number: 4, status: 'reviewed', needsRun: false, lastReviewedSha: 'gone', sessionId: 's4' } },
        io: { fetchHead: async () => { throw new Error('a blocked PR must not be fetched'); } } });
      fs.writeFileSync(w.paths.config, JSON.stringify(w.deps.config));
      await S.pollOnce(w.deps);
      const pr = (n) => w.state().prs[`${REPO}#${n}`];
      for (const n of [1, 2, 3]) assert.deepEqual([pr(n).status, pr(n).needsRun, pr(n).authorBlocked], ['skipped', false, true], `#${n} waits for Liran`);
      assert.match(pr(1).statusDetail, /^not a contributor: syn is FIRST_TIME_CONTRIBUTOR here/);
      assert.deepEqual([pr(4).status, pr(4).needsRun, pr(4).authorBlocked], ['reviewed', false, true], 'one reviewed before keeps its review, and a new head runs nothing');
      assert.equal(L.needsRank(pr(4), T, null), false, 'nor a rank turn');
      assert.equal(S.statusJson(w.deps).prs.find((p) => p.number === 1).authorBlocked, true, '/status carries it');
      w.deps.state.prs[`${REPO}#1`].needsRun = true; // a --once, or a queue from before the gate
      await S.runOne(`${REPO}#1`, w.deps);
      assert.deepEqual([pr(1).status, w.calls.runAgent], ['skipped', undefined], 'the run checks it too, before any fetch');
      w.io.fetchHead = async (c, repo, num) => 'h' + num;
      const r = await S.handle(w.deps, 'POST', '/run', { key: `${REPO}#1` });
      assert.equal(r.error, undefined);
      assert.deepEqual(JSON.parse(fs.readFileSync(w.paths.config, 'utf8')).allowAuthors, ['syn'], 'syn is in the config\'s allow list');
      assert.equal((fs.statSync(w.paths.config).mode & 0o777).toString(8), '600');
      await S.settled();
      assert.deepEqual([pr(1).status, pr(1).mode, w.calls.runAgent[0].mode], ['reviewed', 'default', 'default'], '#1 is reviewed, read-only');
      assert.deepEqual([pr(2).authorBlocked, pr(2).status], [undefined, 'reviewed'], 'and syn\'s #2 is reviewed too');
      assert.equal(pr(3).authorBlocked, true, 'another non-contributor still waits');
      await S.pollOnce(w.deps);
      assert.deepEqual([pr(2).authorBlocked, pr(3).status], [undefined, 'skipped'], 'a poll keeps syn allowed');
    }],
    ...(() => {
      // The fix loop on Liran's own #1: his draft has c1, the fixer is s-fix in the clone.
      const ME = 'liran-funaro';
      const draft = { id: 'R', body: '', comments: [{ id: 'c1', threadId: 't1', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, originalLine: 3, body: 'nil check' }] };
      // Loop mode (his own PR, with a fixer) needs "external" in every answer.
      const reply = (loop = true) => block({ body: 'review', comments: [], audit: agree('c1'), ...(loop ? { external: [] } : {}) });
      // The default fixer is busy (409): its round stays open, as a real fixer's does until it hands off.
      const mkFix = ({ author = ME, entries = entry({ author }), fixer = async () => ({ status: 409 }), replies = [reply(author === ME), reply(author === ME), reply(author === ME)] } = {}) => {
        const w = world({ prs: { [REPO]: [mkPr(1, { author, headRef: 'feat' })] }, entries, replies });
        w.draft = structuredClone(draft); // the draft GitHub has, as each read sees it
        w.io.pendingReview = async () => structuredClone(w.draft);
        w.io.diff = async () => 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,1 +1,5 @@\n a\n+b\n+c\n+d\n+e\n'; // a.go:1-5 in the diff
        w.external = []; // what io.externalComments finds
        w.io.externalComments = async () => structuredClone(w.external);
        // Deletes leave the draft, as they would on GitHub.
        const apply = w.io.applyPlan;
        let gid = 0;
        w.io.applyPlan = async (a) => {
          const r = await apply(a);
          const gone = new Set(a.plan.deletes);
          w.draft.comments = w.draft.comments.filter((x) => !gone.has(x.id));
          // New threads and replies land in the draft with an id, as io.applyPlan records it.
          for (const t of [...a.plan.threads, ...a.plan.replies]) {
            t.createdId = `g${++gid}`;
            w.draft.comments.push({ id: t.createdId, threadId: t.threadId ?? `T-${t.createdId}`, path: t.path ?? 'a.go', line: t.line ?? null, side: t.side ?? 'RIGHT',
              startLine: t.startLine ?? null, startSide: t.startSide ?? null, originalLine: t.line ?? null, subjectType: t.subjectType ?? 'LINE', body: t.body });
          }
          return r;
        };
        w.posted = () => JSON.parse(fs.readFileSync(path.join(w.record, 'posted.json'), 'utf8'));
        w.writes = () => (w.calls.applyPlan ?? []).filter((x) => x.plan.threads.length || x.plan.replies.length).map((x) => x.plan);
        w.loop = () => JSON.parse(fs.readFileSync(path.join(w.record, 'loop-draft.json'), 'utf8'));
        w.setLoop = (l) => { fs.mkdirSync(w.record, { recursive: true }); fs.writeFileSync(path.join(w.record, 'loop-draft.json'), JSON.stringify({ ...LP.emptyLoop(), ...l })); };
        w.setPosted = (comments) => { fs.mkdirSync(w.record, { recursive: true }); fs.writeFileSync(path.join(w.record, 'posted.json'), JSON.stringify({ id: 'R', body: '', marked: true, comments })); };
        w.io.prHead = async (repo, num) => (await w.io.listOpenPRs(repo)).find((x) => x.number === num)?.headSha;
        w.io.sessionRows = async () => [
          { session_id: 's-other', custom_name: 'other work', project_path: '/elsewhere', updated_at: '2026-12-06 03:00:00' },
          { session_id: 's-rev', custom_name: 'PR 1 review', project_path: `${w.clone}.pr-review.1`, updated_at: '2026-12-06 04:00:00' },
          { session_id: 's-fix', custom_name: 'PR 1 work', project_path: w.clone, updated_at: '2026-12-06 01:00:00' }];
        const review = w.io.runAgent;
        w.fixer = fixer;
        // `w.gate`, when set, holds the review agent's answer until the test opens it.
        w.io.runAgent = (a) => (a.sessionId === 's-fix' ? ((w.calls.fixer ??= []).push(a), w.fixer(a)) : (w.gate ?? Promise.resolve()).then(() => review(a)));
        // A hand-off as handoff.mjs leaves it in the inbox.
        w.drop = (h, at = Date.now()) => {
          fs.mkdirSync(path.join(w.tmp, 'inbox'), { recursive: true });
          fs.writeFileSync(path.join(w.tmp, 'inbox', `O__r__1-${at}.json`), typeof h === 'string' ? h : JSON.stringify({ key: K, at, head: 'h1', fixed: [], disputed: [], waiting: [], note: '', ...h }));
        };
        w.inbox = () => (fs.existsSync(path.join(w.tmp, 'inbox')) ? fs.readdirSync(path.join(w.tmp, 'inbox')).filter((f) => f.endsWith('.json')) : []);
        w.round = async () => { await w.assign(); await S.runOne(K, w.deps); await S.fixSettled(); }; // round 1 open
        w.assign = (sessionId = 's-fix') => S.handle(w.deps, 'POST', '/fixer', { key: K, sessionId });
        return w;
      };
      return [
        ['fix loop: assigning a fixer lists Liran\'s sessions, refuses another\'s PR, and unassign clears it', async () => {
          const w = mkFix();
          const list = (await S.handle(w.deps, 'GET', `/sessions?key=${encodeURIComponent(K)}`)).sessions;
          assert.deepEqual(list.map((x) => x.sessionId), ['s-fix', 's-other'], 'the clone\'s first, then the newest; never a review session');
          assert.deepEqual(list[0], { sessionId: 's-fix', name: 'PR 1 work', folder: w.clone, updatedAt: '2026-12-06 01:00:00' });
          assert.match((await w.assign('s-nope')).error, /not one of your sessions/);
          assert.equal((await w.assign()).error, undefined);
          const e = w.pr1();
          assert.deepEqual([e.fixerSessionId, e.fixerFolder, e.fixerName, e.fixRound, e.fixWaiting, e.fixDisputes], ['s-fix', w.clone, 'PR 1 work', 0, [], {}]);
          assert.equal(w.calls.fixer, undefined, 'no review yet: nothing to ask');
          assert.deepEqual(S.statusJson(w.deps).prs[0].fixer, { sessionId: 's-fix', name: 'PR 1 work' });
          await S.handle(w.deps, 'POST', '/fixer', { key: K, sessionId: null });
          assert.deepEqual(Object.keys(w.pr1()).filter((k) => k.startsWith('fix')), [], 'unassign clears the loop');
          const other = mkFix({ author: 'arner' });
          assert.match((await other.assign()).error, /only for your own PRs/);
          const forged = mkFix({ author: 'arner', entries: entry({ author: 'arner', fixerSessionId: 's-fix', fixerFolder: '/x' }) });
          await S.runOne(K, forged.deps);
          assert.equal(forged.calls.fixer, undefined, 'a review of someone else\'s PR asks no fixer');
        }],
        ['fix loop: an own PR\'s review sends the fixer one request in auto mode and never waits for it', async () => {
          let release;
          const w = mkFix({ fixer: () => new Promise((r) => { release = r; }) });
          await w.assign();
          await S.runOne(K, w.deps); // resolves while the fixer's turn is still going
          assert.equal(w.calls.fixer.length, 1);
          const a = w.calls.fixer[0];
          assert.deepEqual([a.mode, a.model, a.projectPath, a.sessionId], ['auto', undefined, w.clone, 's-fix']);
          for (const t of ['- c1 a.go:3', '> nil check', '`feat`', 'handoff.mjs O/r#1 <file>']) assert.ok(a.message.includes(t), t);
          const e = w.pr1();
          assert.deepEqual([e.status, e.fixState, e.fixRound, e.fixOpen, e.fixRequestHead], ['reviewed', 'fixing', 1, true, 'h1']);
          const req = JSON.parse(fs.readFileSync(path.join(w.record, 'fix-request.json'), 'utf8'));
          assert.deepEqual([req.key, req.round, req.head, req.comments], [K, 1, 'h1', [{ id: 'c1', path: 'a.go', line: 3, body: 'nil check', waiting: false }]]);
          const row = S.statusJson(w.deps).prs[0];
          assert.deepEqual([row.statusDetail, row.fixState, row.needsYou], ['fixing (round 1)', 'fixing', false], 'nothing for Liran while it fixes');
          release({ status: 200, text: 'done' });
          await S.fixSettled();
          assert.equal(w.pr1().fixUndelivered, false);
        }],
        ['fix loop: a 409 is sent again on the next poll without a new round; a 404 stops with fixer session not found', async () => {
          const w = mkFix({ fixer: async () => ({ status: 409, error: 'busy' }) });
          await w.assign();
          await S.runOne(K, w.deps);
          await S.fixSettled();
          assert.equal(w.pr1().fixUndelivered, true);
          w.io.listOpenPRs = async () => [mkPr(1, { author: ME, headRef: 'feat' })];
          await S.pollOnce(w.deps);
          await S.fixSettled();
          assert.deepEqual([w.calls.fixer.length, w.pr1().fixRound], [2, 1], 'sent again, same round');
          w.fixer = async () => ({ status: 404, error: 'gone' });
          await S.pollOnce(w.deps);
          await S.fixSettled();
          const e = w.pr1();
          assert.deepEqual([e.fixState, e.fixOpen, S.statusJson(w.deps).prs[0].statusDetail, S.statusJson(w.deps).prs[0].needsYou], ['error', false, 'fixer session not found', true]);
        }],
        ['fix loop: while a round is open, a push starts no review', async () => {
          const w = mkFix();
          await w.assign();
          await S.runOne(K, w.deps);
          await S.fixSettled();
          w.io.listOpenPRs = async () => [mkPr(1, { author: ME, headRef: 'feat', headSha: 'h2' })];
          await S.pollOnce(w.deps);
          assert.deepEqual([w.pr1().fixOpen, w.pr1().needsRun], [true, false], 'the hand-off starts the next review, not the push');
        }],
        ['fix loop: a hand-off queues a manual run whose context has handoff.md, and the review removes what was fixed', async () => {
          const w = mkFix({ replies: [reply(), block({ body: 'review', comments: [], removed: [{ id: 'c1', reason: 'the fixer guarded it in abc' }], external: [] })] });
          await w.round();
          w.drop({ fixed: [{ id: 'c1', note: 'guarded in abc' }], note: 'pushed' });
          w.draftAfter = () => { w.draft.comments = []; }; // the write removed it
          const apply = w.io.applyPlan;
          w.io.applyPlan = async (a) => { const r = await apply(a); if (a.plan.deletes.includes('c1')) w.draftAfter(); return r; };
          assert.equal(await S.sweepInbox(w.deps), 1);
          await S.settled();
          assert.deepEqual(w.inbox(), [], 'taken from the inbox');
          assert.equal(fs.readdirSync(w.record).filter((f) => /^handoff-\d+\.json$/.test(f)).length, 1, 'kept in the record');
          assert.equal(w.calls.runAgent.length, 2, 'the next review ran at once, past the hourly limit');
          assert.ok(w.calls.applyPlan[1].plan.deletes.includes('c1'), 'the resolved comment is gone');
          assert.match(fs.readFileSync(path.join(w.ctx, 'handoff.md'), 'utf8'), /guarded in abc[\s\S]*pushed/);
          assert.match(fs.readFileSync(path.join(w.ctx, 'pr.md'), 'utf8'), /answered your comments: handoff\.md/);
          assert.match(w.calls.runAgent[1].message, /the fixer handed off/);
          const e = w.pr1();
          assert.deepEqual([e.fixHandoffs, e.fixState, e.fixOpen, S.statusJson(w.deps).prs[0].statusDetail], [undefined, 'done', false, 'fix loop done'], 'nothing left: the loop is done');
          assert.equal(S.statusJson(w.deps).prs[0].needsYou, false, 'a finished loop waits for the external reviewer, not for Liran');
          const open = await w.io.listOpenPRs(REPO);
          w.io.listOpenPRs = async () => open.map((p) => ({ ...p, approved: true })); // GitHub's reviewDecision: an external reviewer approved
          await S.pollOnce(w.deps);
          assert.equal(S.statusJson(w.deps).prs[0].needsYou, true, 'approved: his to merge, it counts in the badge');
        }],
        ['fix loop: unknown ids are dropped, a bad file and one for a PR with no fixer go to rejected/ with the error', async () => {
          const w = mkFix({ replies: [reply(), reply()] });
          await w.round();
          w.drop('{ not json', 1000);
          w.drop({ key: 'O/r#9' }, 2000);
          w.drop({ fixed: [{ id: 'c1', note: 'x' }, { id: 'c9', note: 'y' }] }, 3000);
          assert.equal(await S.sweepInbox(w.deps), 1);
          await S.settled();
          const rej = fs.readdirSync(path.join(w.tmp, 'inbox', 'rejected')).sort();
          assert.deepEqual(rej, ['O__r__1-1000.json', 'O__r__1-1000.json.error', 'O__r__1-2000.json', 'O__r__1-2000.json.error']);
          assert.match(fs.readFileSync(path.join(w.tmp, 'inbox', 'rejected', 'O__r__1-2000.json.error'), 'utf8'), /no fixer/);
          const kept = JSON.parse(fs.readFileSync(path.join(w.record, fs.readdirSync(w.record).find((f) => f.startsWith('handoff-'))), 'utf8'));
          assert.deepEqual(kept.fixed.map((x) => x.id), ['c1'], 'c9 is not in the request');
        }],
        ['fix loop: two hand-offs before the run make one run, applied in order', async () => {
          const w = mkFix();
          await w.round();
          w.drop({ fixed: [{ id: 'c1', note: 'first try' }] }, 1000);
          w.drop({ waiting: [{ id: 'c1', question: 'which way?' }] }, 2000);
          await S.sweepInbox(w.deps);
          await S.settled();
          assert.equal(w.calls.runAgent.length, 2, 'one more run, not two');
          const md = fs.readFileSync(path.join(w.ctx, 'handoff.md'), 'utf8');
          assert.ok(md.indexOf('first try') < md.indexOf('which way?'), 'oldest first');
          assert.deepEqual([w.pr1().fixWaiting, w.pr1().fixState], [['c1'], 'waiting-for-you'], 'the later one stands');
          const row = S.statusJson(w.deps).prs[0];
          assert.deepEqual([row.statusDetail, row.needsYou], ['waiting for you: 1 comment needs your call', true]);
        }],
        ['fix loop: a hand-off during that PR\'s run waits for it to end', async () => {
          const w = mkFix();
          await w.assign();
          let open;
          w.gate = new Promise((r) => { open = r; });
          fs.writeFileSync(w.paths.config, JSON.stringify(w.deps.config));
          await S.handle(w.deps, 'POST', '/run', { key: K });
          assert.equal(w.pr1().status, 'running');
          w.drop({ note: 'during' });
          assert.equal(await S.sweepInbox(w.deps), 0, 'left in the inbox while it runs');
          open();
          await S.settled();
          await S.fixSettled();
          assert.deepEqual([w.calls.runAgent.length, w.inbox()], [2, []], 'taken when the run ended, and reviewed once more');
        }],
        ['fix loop: a hand-off at an unpushed head waits as not-pushed until the PR head moves', async () => {
          const w = mkFix();
          await w.round();
          w.drop({ head: 'h9', fixed: [{ id: 'c1', note: 'x' }] });
          await S.sweepInbox(w.deps);
          await S.settled();
          let e = w.pr1();
          assert.deepEqual([e.fixState, e.fixHead, e.needsRun, w.calls.runAgent.length], ['not-pushed', 'h9', false, 1]);
          assert.deepEqual([S.statusJson(w.deps).prs[0].statusDetail, S.statusJson(w.deps).prs[0].needsYou], ['not pushed: h9', true]);
          w.io.listOpenPRs = async () => [mkPr(1, { author: ME, headRef: 'feat', headSha: 'h9' })];
          await S.pollOnce(w.deps);
          e = w.pr1();
          assert.deepEqual([e.fixState, e.needsRun, e.manual], ['fixing', true, true], 'pushed: reviewed next');
        }],
        ['fix loop: it pauses after 5 rounds, Continue resumes it, and a comment disputed twice goes to Liran', async () => {
          const w = mkFix({ replies: [reply(), reply(), reply(), reply()] });
          await w.round();
          w.deps.state.prs[K].fixRound = 5;
          w.drop({ fixed: [{ id: 'c1', note: 'tried' }] });
          await S.sweepInbox(w.deps);
          await S.settled();
          assert.deepEqual([w.pr1().fixState, S.statusJson(w.deps).prs[0].statusDetail, S.statusJson(w.deps).prs[0].needsYou], ['paused', 'fix loop paused after 5 rounds', true]);
          assert.equal(w.calls.fixer.length, 1, 'no request while paused');
          assert.equal((await S.handle(w.deps, 'POST', '/fix-continue', { key: K })).error, undefined);
          await S.fixSettled();
          assert.deepEqual([w.pr1().fixState, w.pr1().fixRound, w.calls.fixer.length], ['fixing', 1, 2]);
          w.deps.state.prs[K].fixDisputes = { c1: 1 };
          w.drop({ disputed: [{ id: 'c1', why: 'there is one caller' }] });
          await S.sweepInbox(w.deps);
          await S.settled();
          assert.deepEqual([w.pr1().fixWaiting, w.pr1().fixState], [['c1'], 'waiting-for-you'], 'disputed twice and kept: Liran decides');
        }],
        ['fix loop: a hand-off that resolves a comment waiting for Liran starts the round count again', async () => {
          const w = mkFix();
          await w.round();
          Object.assign(w.deps.state.prs[K], { fixRound: 4, fixWaiting: ['c1'] });
          w.drop({ fixed: [{ id: 'c1', note: 'as Liran chose' }] });
          await S.sweepInbox(w.deps);
          await S.settled();
          await S.fixSettled();
          assert.deepEqual([w.pr1().fixWaiting, w.pr1().fixRound, w.pr1().fixState], [[], 1, 'fixing'], 'he answered: round 1 again, not 5 (paused)');
        }],
        ['fix loop: a fixer turn that ends without a hand-off stops the loop with an error, and a later hand-off picks it up', async () => {
          const w = mkFix({ fixer: async () => ({ status: 200 }) });
          await w.round(); // its turn ends at once, with no hand-off
          let e = w.deps.state.prs[K];
          assert.deepEqual([e.fixState, e.fixOpen, e.fixError], ['error', false, 'the fixer ended its turn without a hand-off']);
          assert.deepEqual([S.statusJson(w.deps).prs[0].statusDetail, S.statusJson(w.deps).prs[0].needsYou], ['the fixer ended its turn without a hand-off', true]);
          w.io.listOpenPRs = async () => [mkPr(1, { author: ME, headRef: 'feat', headSha: 'h2' })];
          await S.pollOnce(w.deps);
          assert.equal(w.deps.state.prs[K].needsRun, true, 'the PR\'s reviews go on');
          const late = mkFix({ fixer: async () => ({ status: 200, aborted: true }) });
          await late.round();
          assert.equal(late.deps.state.prs[K].fixState, 'error', 'a turn Liran stopped counts the same');
          const handed = mkFix();
          handed.fixer = async () => { handed.drop({ note: 'done' }); return { status: 200 }; }; // hands off, then its turn ends
          await handed.round();
          assert.equal(handed.deps.state.prs[K].fixState, 'fixing', 'a hand-off in the inbox is not an error');
        }],
        ['fix loop: an older request\'s answer never touches a newer round', async () => {
          let release;
          const w = mkFix({ fixer: () => new Promise((r) => { release = r; }) });
          await w.assign();
          await S.runOne(K, w.deps); // round 1, its turn still going
          const first = release;
          w.drop({ note: 'r1' });
          w.fixer = async () => ({ status: 409 });
          await S.sweepInbox(w.deps);
          await S.settled();
          await new Promise((r) => setTimeout(r, 0));
          const e = w.deps.state.prs[K];
          assert.deepEqual([e.fixRound, e.fixUndelivered], [2, true], 'round 2 got a 409');
          first({ status: 200 });
          await S.fixSettled();
          assert.deepEqual([e.fixRound, e.fixUndelivered, e.fixState], [2, true, 'fixing'], 'round 1\'s late answer changes nothing');
        }],
        ['fix loop: a hand-off waiting in the inbox when a run ends gets no stale request, nor does a resend', async () => {
          const held = [];
          const w = mkFix({ fixer: () => new Promise((r) => held.push(r)), replies: [reply(), reply(), reply()] });
          await w.assign();
          await S.runOne(K, w.deps);
          let open;
          w.gate = new Promise((r) => { open = r; });
          w.drop({ note: 'first' }, 1000);
          await S.sweepInbox(w.deps); // the second review starts, held at the gate
          w.drop({ note: 'second, after Liran answered' }, 2000);
          open();
          await S.settled();
          assert.deepEqual([w.calls.runAgent.length, w.calls.fixer.length, w.deps.state.prs[K].fixRound], [3, 2, 2],
            'the run that ended with a hand-off waiting sent nothing; the one after it asked round 2');
          for (const r of held) r({ status: 200 });
          await S.fixSettled();
          const r = mkFix({ entries: entry({ author: ME, status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, fixerSessionId: 's-fix', fixerFolder: '/w', fixerName: 'PR 1 work',
            fixRound: 1, fixState: 'fixing', fixOpen: true, fixUndelivered: true, fixWaiting: [], fixDisputes: {}, fixRequestHead: 'h1' }) });
          fs.mkdirSync(r.record, { recursive: true });
          fs.writeFileSync(path.join(r.record, 'fix-request.json'), JSON.stringify({ key: K, round: 1, head: 'h1', comments: [{ id: 'c1', path: 'a.go', line: 3, body: 'nil check', waiting: false }] }));
          fs.writeFileSync(r.paths.config, JSON.stringify(r.deps.config));
          r.drop({ fixed: [{ id: 'c1', note: 'x' }] });
          await S.handle(r.deps, 'POST', '/poll');
          await S.settled();
          await S.fixSettled();
          assert.deepEqual([r.calls.fixer?.length, r.deps.state.prs[K].fixRound], [1, 2], 'no resend of round 1, which the fixer already answered: only round 2\'s request');
          assert.deepEqual(r.inbox(), [], 'the hand-off was taken');
        }],
        ['fix loop: assigning a session that is not his leaves the current fixer', async () => {
          const w = mkFix();
          await w.assign();
          assert.match((await w.assign('s-nope')).error, /not one of your sessions/);
          assert.equal(w.deps.state.prs[K].fixerSessionId, 's-fix');
        }],
        ['fix loop: a loop that finished starts its round count again on the next review', async () => {
          const w = mkFix({ entries: entry({ author: ME, fixerSessionId: 's-fix', fixerFolder: '/w', fixerName: 'PR 1 work', fixRound: 5, fixState: 'done', fixWaiting: [], fixDisputes: {} }) });
          await S.runOne(K, w.deps);
          assert.deepEqual([w.deps.state.prs[K].fixState, w.deps.state.prs[K].fixRound, w.calls.fixer?.length], ['fixing', 1, 1], 'asked as round 1, not paused');
        }],
        ['fix loop: the inbox is swept by every poll', async () => {
          const w = mkFix();
          await w.round();
          fs.writeFileSync(w.paths.config, JSON.stringify(w.deps.config));
          w.drop({ note: 'while the plugin was off' });
          await S.handle(w.deps, 'POST', '/poll');
          await S.settled();
          assert.deepEqual([w.inbox(), w.calls.runAgent.length], [[], 2]);
        }],
        ['fix loop: after a restart, an undelivered request is sent on the first poll', async () => {
          const w = mkFix({ fixer: async () => ({ status: 200 }), entries: entry({ author: ME, status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, fixerSessionId: 's-fix', fixerFolder: '/w', fixerName: 'PR 1 work',
            fixRound: 1, fixState: 'fixing', fixOpen: true, fixUndelivered: true, fixWaiting: [], fixDisputes: {}, fixRequestHead: 'h1' }) });
          fs.mkdirSync(w.record, { recursive: true });
          fs.writeFileSync(path.join(w.record, 'fix-request.json'), JSON.stringify({ key: K, round: 1, head: 'h1', comments: [{ id: 'c1', path: 'a.go', line: 3, body: 'nil check', waiting: false }] }));
          await S.pollOnce(w.deps);
          await S.fixSettled();
          assert.deepEqual([w.calls.fixer?.length, w.calls.fixer?.[0].projectPath, w.pr1().fixUndelivered, w.pr1().fixRound], [1, '/w', false, 1]);
        }],
        ['loop mode: a review\'s findings stay off GitHub and go to the fixer', async () => {
          const w = mkFix({ replies: [block({ body: 'review', comments: [{ path: 'a.go', line: 3, body: 'off by one' }], audit: agree('c1'), external: [] })] });
          await w.round();
          assert.deepEqual((w.calls.applyPlan ?? []).filter((a) => a.plan.threads.length || a.plan.replies.length), [], 'nothing new on GitHub');
          assert.deepEqual(w.loop().comments.map((x) => [x.id, x.body]), [['L1', 'off by one']]);
          assert.match(w.calls.fixer[0].message, /- L1 a\.go:3\n> off by one/);
          assert.match(w.calls.fixer[0].message, /- c1 a\.go:3\n> nil check/, 'his own pending comment still goes to the fixer');
        }],
        ['loop mode: assigning a fixer moves the agent\'s draft comments into the loop', async () => {
          const w = mkFix({ replies: [block({ body: 'review', comments: [{ id: 'L1' }], audit: [], external: [] })] });
          w.setPosted(draft.comments.map((x) => ({ ...x, liran: false }))); // c1 is the agent's, from a run without a fixer
          await w.round();
          assert.deepEqual(w.calls.applyPlan[0].plan.deletes, ['c1']);
          assert.deepEqual(w.loop().comments.map((x) => [x.id, x.body]), [['L1', 'nil check']]);
          assert.match(w.calls.fixer[0].message, /- L1 a\.go:3\n> nil check/);
        }],
        ['loop mode: an external comment starts a manual run and reaches the fixer verbatim', async () => {
          const w = mkFix({ replies: [block({ body: 'review', comments: [], audit: agree('c1'), external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] })] });
          w.external = [{ id: 'PRRT_e', kind: 'thread', author: 'ext', path: 'a.go', line: 5, quote: '**ext**: please rename', at: T }];
          await w.assign();
          Object.assign(w.pr1(), { status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: T - 1000, lastRunAt: T - 60 * 1000 });
          w.io.listEvents = async () => [{ kind: 'review_comment', author: 'ext', authorType: 'User', at: T }];
          await S.pollOnce(w.deps);
          assert.deepEqual([w.pr1().needsRun, w.pr1().manual], [true, true], 'past the per-PR limit');
          await S.runOne(K, w.deps);
          await S.fixSettled();
          const r = JSON.parse(fs.readFileSync(path.join(w.record, 'fix-request.json'), 'utf8'));
          assert.deepEqual([r.external[0].id, r.external[0].quote, r.external[0].take, r.external[0].note], ['PRRT_e', '**ext**: please rename', 'change', 'rename it']);
          assert.match(w.calls.fixer.at(-1).message, /- PRRT_e by ext, a\.go:5\n> \*\*ext\*\*: please rename\nThe reviewer's take: change needed — rename it/);
        }],
        ['loop mode: the fixer\'s reply is stored, not posted', async () => {
          const w = mkFix({ replies: [block({ body: 'review', comments: [], audit: agree('c1'), external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] }), reply()] });
          w.external = [{ id: 'PRRT_e', kind: 'thread', author: 'ext', path: 'a.go', line: 5, quote: '**ext**: please rename', at: T }];
          await w.round();
          w.drop({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] });
          await S.sweepInbox(w.deps);
          assert.deepEqual(w.loop().replies.PRRT_e, { body: 'Renamed, thanks', fromLiran: false, kind: 'thread', author: 'ext', quote: '**ext**: please rename' });
          assert.ok(!(w.calls.applyPlan ?? []).some((a) => a.plan.replies.length), 'no reply is posted');
        }],
        ['loop mode: Liran\'s own pending reply on an external thread is his answer', async () => {
          const his = { id: 'c2', threadId: 'PRRT_e', path: 'a.go', line: 5, side: 'RIGHT', startLine: null, startSide: null, originalLine: 5, body: 'Will do' };
          const w = mkFix({ replies: [block({ body: 'review', comments: [], audit: agree('c1', 'c2'), external: [{ id: 'PRRT_e', take: 'change', note: 'x' }] }),
            block({ body: 'review', comments: [], audit: agree('c1', 'c2'), external: [] })] });
          w.draft.comments.push(his);
          w.external = [{ id: 'PRRT_e', kind: 'thread', author: 'ext', path: 'a.go', line: 5, quote: '**ext**: please rename', at: T }];
          await w.round();
          assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.ctx, 'pending-review.json'), 'utf8')).comments.map((x) => x.id), ['c1', 'c2']);
          assert.ok(w.calls.runAgent.some((a) => /PRRT_e is not an external comment/.test(a.message)), 'its take is refused');
          assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.record, 'fix-request.json'), 'utf8')).comments.map((x) => x.id), ['c1'], 'not an item for the fixer');
        }],
        ['loop mode: an external comment on a paused loop leaves it paused', async () => {
          const w = mkFix({ entries: entry({ author: ME, fixerSessionId: 's-fix', fixerFolder: '/x', fixerName: 'PR 1 work', fixState: 'paused', fixRound: 5, fixWaiting: [], fixDisputes: {} }),
            replies: [block({ body: 'review', comments: [], audit: agree('c1'), external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] })] });
          w.external = [{ id: 'PRRT_e', kind: 'thread', author: 'ext', path: 'a.go', line: 5, quote: '**ext**: please rename', at: T }];
          await S.runOne(K, w.deps);
          await S.fixSettled();
          assert.equal(w.pr1().status, 'reviewed', w.pr1().statusDetail);
          assert.deepEqual([w.pr1().fixState, w.pr1().fixRound, w.calls.fixer], ['paused', 5, undefined]);
        }],
        ['loop mode: an item Liran edited at a rest stays his', async () => {
          const item = { id: 'L1', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, subjectType: 'LINE', body: 'off by one' };
          const mine = { id: 'g1', threadId: 't9', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, originalLine: 3 };
          const w = mkFix({ replies: [block({ body: 'review', comments: [], audit: agree('c1', 'g1'), external: [] })] });
          w.setLoop({ next: 2, written: { L1: { githubId: 'g1', kind: 'comment', ...item } } });
          w.setPosted([{ ...draft.comments[0], liran: true }, { ...mine, body: '<sub>🤖 AI-generated</sub>\n\noff by one', liran: false }]);
          w.draft.comments.push({ ...mine, body: '<sub>🤖 AI-generated</sub>\n\noff by one, really' });
          await w.round();
          assert.ok(!(w.calls.applyPlan ?? []).some((a) => a.plan.deletes.includes('g1')), 'his edit is not deleted');
          assert.deepEqual([w.loop().comments, w.loop().written], [[], {}]);
        }],
        ['loop mode: replies he already published are not written again', async () => {
          const w = mkFix();
          w.setLoop({ written: { PRRT_a: { githubId: 'g3', kind: 'reply', body: 'thanks', fromLiran: false, author: 'ext', quote: 'q' } } });
          await w.round();
          assert.deepEqual([w.loop().replies.PRRT_a, w.loop().written], [undefined, {}]);
        }],
        ...(() => {
          // A loop on #1 with no pending comment of his: L1 at a.go:3, and an external reviewer's thread.
          const EXT = { id: 'PRRT_e', kind: 'thread', author: 'ext', path: 'a.go', line: 5, quote: '**ext**: please rename', at: T };
          const rv = (o = {}) => block({ body: 'review', comments: [], audit: [], external: [], ...o });
          const first = rv({ comments: [{ path: 'a.go', line: 3, body: 'off by one' }], external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] });
          const rest = (replies, o = {}) => {
            const w = mkFix({ replies, ...o });
            w.draft.comments = [];
            w.external = [EXT];
            w.next = async (h) => { w.drop(h); await S.sweepInbox(w.deps); await S.settled(); await S.fixSettled(); }; // the sweep starts the run
            return w;
          };
          return [
            ['rest: the loop writes its items and resolved replies to the draft once', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }] })]);
              await w.round();
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }], fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] });
              assert.equal(w.pr1().fixState, 'waiting-for-you');
              const writes = w.writes();
              assert.equal(writes.length, 1, 'one write, at the rest');
              assert.match(writes[0].threads[0].body, /^<sub>🤖 AI-generated<\/sub>\n\noff by one\n\n\*\*The fixer asks:\*\* why\?$/);
              assert.deepEqual([writes[0].replies[0].threadId, writes[0].replies[0].body], ['PRRT_e', '<sub>🤖 AI-generated</sub>\n\nRenamed, thanks']);
              const l = w.loop();
              assert.deepEqual([Object.keys(l.written).sort(), l.active, l.comments], [['L1', 'PRRT_e'], false, []]);
              assert.deepEqual(w.posted().comments.map((x) => [x.id, x.liran]), [['g1', false], ['g2', false]]);
              assert.match(w.pr1().statusDetail, /1 reply in your draft/);
            }],
            ['rest: a waiting external comment gets no reply', async () => {
              const keep = rv({ external: [{ id: 'PRRT_e', take: 'change', note: 'the reply misses the point' }] });
              const w = rest([rv({ external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] }), keep, keep]);
              await w.round();
              await w.next({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Done' }] });
              await w.next({ waiting: [{ id: 'PRRT_e', question: 'rename to what?' }] });
              assert.equal(w.pr1().fixState, 'waiting-for-you');
              assert.deepEqual(w.writes().flatMap((x) => x.replies), [], 'no reply while it waits for Liran');
            }],
            ['rest: a fromLiran reply is written unmarked and recorded as his', async () => {
              const w = rest([rv({ external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] }), rv()]);
              await w.round();
              await w.next({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, as you asked', fromLiran: true }] });
              assert.equal(w.pr1().fixState, 'done');
              assert.equal(w.writes()[0].replies[0].body, 'Renamed, as you asked');
              assert.deepEqual(w.posted().comments.map((x) => [x.id, x.liran]), [['g1', true]]);
            }],
            ['rest: a finished loop with replies in his draft counts in the badge', async () => {
              const w = rest([rv({ external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] }), rv()]);
              await w.round();
              await w.next({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] });
              const row = S.statusJson(w.deps).prs[0];
              assert.deepEqual([w.pr1().fixState, row.fixReplies, row.needsYou], ['done', 1, true], 'the external reviewer waits on his Publish replies');
            }],
            ['rest: an issue comment\'s reply goes to the summary', async () => {
              const w = rest([rv({ external: [{ id: 'IC_1', take: 'no-change', note: 'docs are in the PR' }] }), rv({ body: 'the summary' })]);
              w.external = [{ id: 'IC_1', kind: 'issue', author: 'ext', quote: 'and the docs?', at: T }];
              await w.round();
              await w.next({ disputed: [{ id: 'IC_1', why: 'they are in', reply: 'The docs are in docs/x.md' }] });
              assert.deepEqual(w.writes(), [], 'nothing on a thread');
              const summary = fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8');
              assert.match(summary, /^the summary\n\n> @ext: and the docs\?\n\n<sub>🤖 AI-generated<\/sub>\n\nThe docs are in docs\/x\.md$/);
            }],
            ['rest: a fixer error after the head moved writes line items on their file', async () => {
              const w = rest([first], { fixer: async () => ({ status: 200, text: 'done' }) });
              await w.round();
              assert.equal(w.pr1().fixState, 'error');
              w.io.prHead = async () => 'h2';
              await S.pollOnce(w.deps);
              const t = w.writes()[0]?.threads[0];
              assert.deepEqual([t?.subjectType, t?.path], ['FILE', 'a.go']);
              assert.match(t.body, /\n\n\(line 3\) off by one$/);
              assert.equal(w.pr1().fixRestDue, undefined);
            }],
            ['rest: a secret in a reply writes nothing', async () => {
              const w = rest([rv({ external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }] }), rv()]);
              await w.round();
              await w.next({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'use cloudcli-key-123456' }] });
              assert.deepEqual(w.writes(), []);
              assert.deepEqual([w.pr1().fixState, w.pr1().fixError], ['error', 'secret in the loop\'s draft (value of apiKey): PRRT_e held back']);
            }],
            ['rest: unassign writes the draft before it clears the loop', async () => {
              const w = rest([first]);
              await w.round();
              await w.assign(null);
              assert.match(w.writes()[0]?.threads[0]?.body ?? '', /off by one/);
              assert.deepEqual(Object.keys(w.pr1()).filter((k) => k.startsWith('fix')), []);
            }],
            ['publish replies: the waiting items step aside, the replies go out, the items come back', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }], audit: [] })]);
              await w.round();
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }], fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] });
              w.draft.comments.push({ id: 'g5', threadId: 'T-g5', path: 'a.go', line: 2, side: 'RIGHT', startLine: null, startSide: null, originalLine: 2, subjectType: 'LINE', body: 'his own' });
              assert.equal(S.statusJson(w.deps).prs[0].fixReplies, 1);
              assert.match(S.statusJson(w.deps).prs[0].statusDetail, /waiting for you: 1 comment needs your call; 1 reply in your draft/);
              const order = [];
              const apply = w.io.applyPlan;
              w.io.applyPlan = async (a) => { order.push(a.plan.deletes.length ? ['delete', a.plan.deletes] : ['write', a.plan.threads.map((t) => t.body)]); return apply(a); };
              w.io.publishReview = async (a) => { order.push(['publish', a.reviewId]); w.draft = { id: 'R2', body: '', comments: [] }; return a.reviewId; };
              const r = await S.handle(w.deps, 'POST', '/publish-replies', { key: K });
              assert.equal(r.error, undefined, r.error);
              assert.deepEqual(order.map((x) => x[0]), ['delete', 'publish', 'write']);
              assert.deepEqual(order[0][1], ['g1'], 'only the plugin\'s waiting item steps aside: his own and the reply stay');
              assert.match(order[2][1][0], /off by one\n\n\*\*The fixer asks:\*\* why\?$/);
              const l = w.loop();
              assert.deepEqual([Object.keys(l.written), l.written.L1.githubId === 'g1', l.active], [['L1'], false, false]);
              assert.equal(S.statusJson(w.deps).prs[0].fixReplies, 0);
            }],
            ['publish replies: a failed write-back is retried on the next poll', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }], audit: [] })]);
              await w.round();
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }], fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] });
              w.io.publishReview = async (a) => { w.draft = { id: 'R2', body: '', comments: [] }; return a.reviewId; };
              const apply = w.io.applyPlan;
              let fail = true;
              w.io.applyPlan = async (a) => { if (a.plan.threads.length && fail) { fail = false; throw new Error('HTTP 502'); } return apply(a); };
              const r = await S.handle(w.deps, 'POST', '/publish-replies', { key: K });
              assert.match(r.error ?? '', /tried again on the next poll/);
              assert.equal(w.pr1().fixRestDue, true);
              assert.equal(w.loop().comments[0]?.id, 'L1', 'the item is kept, not lost');
              await S.pollOnce(w.deps);
              assert.equal(w.pr1().fixRestDue, undefined);
              assert.match(w.draft.comments.find((x) => /off by one/.test(x.body))?.body ?? '', /The fixer asks/);
            }],
            // From the final review: failures between steps, counts, and lines.
            ['final: a failed take-aside delete in Publish replies keeps the waiting items', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }] })]);
              await w.round();
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }], fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] });
              const apply = w.io.applyPlan;
              let fail = true; // the delete lands, then the call fails
              w.io.applyPlan = async (a) => { const r = await apply(a); if (a.plan.deletes.length && fail) { fail = false; throw new Error('HTTP 502'); } return r; };
              assert.ok((await S.handle(w.deps, 'POST', '/publish-replies', { key: K })).error);
              assert.ok(w.draft.comments.some((x) => /off by one/.test(x.body)) || w.loop().comments.some((x) => x.id === 'L1'), 'in his draft or in the loop');
              await S.pollOnce(w.deps);
              assert.ok(w.draft.comments.some((x) => /off by one\n\n\*\*The fixer asks:\*\* why\?$/.test(x.body)), 'written back to his draft');
            }],
            ['final: a failed take-back delete at a new loop keeps the items', async () => {
              const keep = rv({ comments: [{ id: 'L1' }] });
              const w = rest([first, keep, keep]);
              await w.round();
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }] });
              const apply = w.io.applyPlan;
              let fail = true;
              w.io.applyPlan = async (a) => { const r = await apply(a); if (a.plan.deletes.length && fail) { fail = false; throw new Error('HTTP 502'); } return r; };
              await w.next({ fixed: [{ id: 'L1', note: 'Liran answered: done' }] });
              assert.ok(w.draft.comments.some((x) => x.id === 'g1') || w.loop().comments.some((x) => x.id === 'L1'), 'L1 is in his draft or in the loop');
              await S.runOne(K, w.deps);
              await S.fixSettled();
              assert.ok(w.loop().comments.some((x) => x.id === 'L1') || Object.keys(w.loop().written).includes('L1'), 'L1 survives the retry');
            }],
            ['final: an unassign whose rest fails keeps the loop', async () => {
              const w = rest([first]);
              await w.round();
              const apply = w.io.applyPlan;
              w.io.applyPlan = async (a) => { if (a.plan.threads.length) throw new Error('HTTP 502'); return apply(a); };
              const r = await w.assign(null);
              assert.match(r.error ?? '', /could not be written/);
              assert.equal(w.pr1().fixerSessionId, 's-fix');
              assert.equal(w.loop().comments[0]?.id, 'L1');
            }],
            ['final: Publish during an active loop keeps the fixer\'s issue replies', async () => {
              const one = rv({ comments: [{ path: 'a.go', line: 3, body: 'off by one' }], external: [{ id: 'IC_1', take: 'change', note: 'needs docs' }] });
              const w = rest([one, rv({ comments: [{ id: 'L1' }] })]); // round 2: IC_1 settled, L1 still open
              w.external = [{ id: 'IC_1', kind: 'issue', author: 'ext', quote: 'and the docs?', at: T }];
              await w.round();
              await w.next({ fixed: [{ id: 'L1', note: 'fixed' }, { id: 'IC_1', note: 'added', reply: 'Added docs' }] });
              assert.equal(w.loop().active, true);
              assert.deepEqual(w.loop().external, []);
              await S.handle(w.deps, 'POST', '/publish', { key: K });
              assert.equal(w.loop().replies.IC_1?.body, 'Added docs');
            }],
            ['final: the reply count leaves out a waiting issue comment\'s reply', async () => {
              const both = rv({ external: [{ id: 'PRRT_e', take: 'change', note: 'rename it' }, { id: 'IC_1', take: 'change', note: 'needs docs' }] });
              const keep = rv({ external: [{ id: 'IC_1', take: 'change', note: 'needs docs' }] });
              const w = rest([both, keep, keep]);
              w.external = [EXT, { id: 'IC_1', kind: 'issue', author: 'ext', quote: 'and the docs?', at: T }];
              await w.round();
              await w.next({ fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }, { id: 'IC_1', note: 'added', reply: 'Added docs' }] });
              await w.next({ waiting: [{ id: 'IC_1', question: 'which docs?' }] });
              assert.equal(w.pr1().fixState, 'waiting-for-you');
              assert.equal(S.statusJson(w.deps).prs[0].fixReplies, 1, 'the thread reply only');
            }],
            ['final: the reply count is 0 once his draft is published', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }] })]);
              await w.round();
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }], fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'Renamed, thanks' }] });
              assert.equal(S.statusJson(w.deps).prs[0].fixReplies, 1);
              w.io.publishReview = async (a) => { w.draft = { id: 'R2', body: '', comments: [] }; return a.reviewId; };
              await S.handle(w.deps, 'POST', '/publish', { key: K });
              assert.equal(S.statusJson(w.deps).prs[0].fixReplies, 0, 'the whole draft went out');
              assert.equal(w.loop().written.PRRT_e, undefined);
            }],
            ['final: a kept item whose line left the diff goes on its file at an in-run rest', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }] })]);
              await w.round();
              w.io.diff = async () => 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,1 +1,2 @@\n a\n+b\n';
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }] });
              const t = w.writes()[0]?.threads[0];
              assert.deepEqual([t?.subjectType, /\(line 3\) off by one/.test(t?.body ?? '')], ['FILE', true]);
            }],
            ['final: a rest records what it wrote without reading the draft again', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }] })]);
              await w.round();
              const apply = w.io.applyPlan;
              const read = w.io.pendingReview;
              w.io.applyPlan = async (a) => { const r = await apply(a); if (a.plan.threads.length) w.io.pendingReview = async () => { throw new Error('HTTP 502'); }; return r; };
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }] });
              w.io.pendingReview = read;
              assert.deepEqual([w.loop().comments, Object.keys(w.loop().written)], [[], ['L1']]);
              assert.deepEqual(w.posted().comments.map((x) => [x.id, x.liran]), [['g1', false]]);
            }],
            ['final: a secret holds back only its own item', async () => {
              const w = rest([first, rv({ comments: [{ id: 'L1' }] })]);
              await w.round();
              await w.next({ waiting: [{ id: 'L1', question: 'why?' }], fixed: [{ id: 'PRRT_e', note: 'renamed', reply: 'use cloudcli-key-123456' }] });
              assert.deepEqual(w.writes().map((x) => [x.threads.length, x.replies.length]), [[1, 0]], 'the waiting item is written; the reply is not');
              assert.match(w.pr1().fixError ?? '', /secret in the loop's draft \(value of apiKey\)/);
              assert.ok(w.loop().replies.PRRT_e, 'the reply is held in the loop');
            }],
            ['rest: not-pushed writes nothing', async () => {
              const w = rest([first]);
              await w.round();
              w.io.prHead = async () => 'h1';
              w.drop({ head: 'h9', fixed: [{ id: 'L1', note: 'in h9' }] });
              await S.sweepInbox(w.deps);
              assert.equal(w.pr1().fixState, 'not-pushed');
              assert.deepEqual(w.writes(), []);
            }],
          ];
        })(),
      ];
    })(),
    ['run: the org\'s other repos are refreshed, opened read-only to the session and listed in pr.md; one that fails is left out', async () => {
      const org = [{ repo: REPO, branch: 'main' }, { repo: 'O/rfcs', branch: 'main' }, { repo: 'O/sdk', branch: 'dev' }, { repo: 'O/gone', branch: 'main' }];
      const w = world({ io: { orgRepos: async (o) => { assert.equal(o, 'O'); return org; },
        refCopy: async (dir, repo, branch) => { if (repo === 'O/gone') throw new Error('not found'); w.calls.refCopy = [...(w.calls.refCopy ?? []), [dir, repo, branch]]; return 'c0ffee1234'; } } });
      await S.runOne(K, w.deps);
      const refs = (r) => path.join(w.paths.refs, r);
      assert.deepEqual(w.calls.refCopy, [[refs('O/rfcs'), 'O/rfcs', 'main'], [refs('O/sdk'), 'O/sdk', 'dev']], 'every repo but the one under review');
      const perms = JSON.parse(fs.readFileSync(path.join(w.wt, '.claude', 'settings.local.json'), 'utf8')).permissions;
      assert.deepEqual(perms.additionalDirectories, [refs('O/rfcs'), refs('O/sdk')]);
      assert.deepEqual(perms.deny, JSON.parse(AUTO_SETTINGS).permissions.deny, 'Edit and Write stay denied there');
      const md = fs.readFileSync(path.join(w.ctx, 'pr.md'), 'utf8');
      assert.match(md, /The other O repos, each at its default branch's tip/);
      assert.ok(md.includes(`- O/sdk (dev c0ffee12): ${refs('O/sdk')}`));
      assert.doesNotMatch(md, /O\/gone/);
      assert.equal(w.pr1().status, 'reviewed', 'a copy that fails does not stop the run');
      const lone = world({ io: { orgRepos: async () => { throw new Error('HTTP 404'); } } });
      await S.runOne(K, lone.deps);
      assert.equal(fs.readFileSync(path.join(lone.wt, '.claude', 'settings.local.json'), 'utf8').trim(), AUTO_SETTINGS, 'a user, not an org: no other repos');
      assert.equal(lone.pr1().status, 'reviewed');
    }],
    ...(() => {
      // Liran's c2 edited and c3 removed; the real applyPlan with a GraphQL fake that fails on mutation `failAt`.
      const his = (id, body) => ({ id, threadId: 't' + id, path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, originalLine: 3, body });
      const partial = async (failAt) => {
        const sent = [];
        const send = async (query) => {
          sent.push(/mutation\(\$input:(\w+)Input/.exec(query)[1]);
          if (sent.length === failAt) throw new Error('gh: HTTP 502');
          return {};
        };
        const w = world({
          replies: [block({ body: 'review', comments: [{ id: 'c2', body: 'his, sharper', reason: 'added the bench number' }],
            removed: [{ id: 'c3', reason: 'addressed in h1' }] })],
          io: {
            pendingReview: async () => ({ id: 'R', body: 'review', comments: [his('c2', 'his'), his('c3', 'his other')] }),
            applyPlan: (a) => realIo.applyPlan({ ...a, send }),
          },
        });
        const errLog = console.error;
        console.error = () => {};
        try {
          await S.runOne(K, w.deps);
        } finally {
          console.error = errLog;
        }
        const log = realIo.readText(path.join(w.record, 'your-comments.log.md'), '');
        return { w, sent, log, e: w.pr1() };
      };
      return [
        ['applyPlan records the id of each comment it creates', async () => {
          let n = 0;
          const send = async (query) => (/AddPullRequestReviewThreadInput/.test(query) ? { addPullRequestReviewThread: { thread: { comments: { nodes: [{ id: `g${++n}` }] } } } }
            : /AddPullRequestReviewThreadReplyInput/.test(query) ? { addPullRequestReviewThreadReply: { comment: { id: `g${++n}` } } } : {});
          const plan = { deletes: [], edits: [], replies: [{ key: 'PRRT_e', threadId: 't1', body: 'r' }], threads: [{ key: 'L1', path: 'a.go', subjectType: 'FILE', body: 'f' }] };
          await realIo.applyPlan({ prNodeId: 'P', reviewId: 'R', headSha: 'h', plan, send });
          assert.deepEqual([plan.threads[0].createdId, plan.replies[0].createdId], ['g1', 'g2']);
        }],
        ['write order: additive first, deletes last, and the review body is never written', async () => {
          const sent = [];
          const inputs = [];
          const send = async (query, { input }) => { sent.push(/mutation\(\$input:(\w+)Input/.exec(query)[1]); inputs.push(input); return { addPullRequestReview: { pullRequestReview: { id: 'R9' } } }; };
          const plan = { summary: 'b2', deletes: ['d1'], edits: [{ id: 'e1', body: 'x' }], replies: [{ threadId: 't1', body: 'r' }],
            threads: [{ path: 'a.go', line: 2, side: 'RIGHT', startLine: null, startSide: null, body: 'n' }, { path: 'b.go', subjectType: 'FILE', body: 'f' }] };
          assert.equal(await realIo.applyPlan({ prNodeId: 'P', reviewId: null, headSha: 'h', plan, send }), 'R9');
          assert.deepEqual(sent, ['AddPullRequestReview', 'AddPullRequestReviewThread', 'AddPullRequestReviewThread', 'AddPullRequestReviewThreadReply',
            'UpdatePullRequestReviewComment', 'DeletePullRequestReviewComment']);
          assert.deepEqual(inputs.slice(1, 3), [{ pullRequestReviewId: 'R9', path: 'a.go', body: 'n', line: 2, side: 'RIGHT' },
            { pullRequestReviewId: 'R9', path: 'b.go', body: 'f', subjectType: 'FILE' }], 'a line thread has its line and side; a file one only subjectType FILE');
          assert.ok(!('body' in inputs[0]), 'the review is created with no body');
          assert.ok(!JSON.stringify(inputs).includes('b2'), 'the summary is not sent');
          sent.length = 0;
          await realIo.applyPlan({ prNodeId: 'P', reviewId: 'R', headSha: 'h', plan: { ...plan, threads: [], replies: [] }, send });
          assert.deepEqual(sent, ['UpdatePullRequestReviewComment', 'DeletePullRequestReviewComment']);
          sent.length = 0;
          assert.equal(await realIo.applyPlan({ prNodeId: 'P', reviewId: null, headSha: 'h', plan: { ...plan, threads: [], replies: [], edits: [], deletes: [] }, send }), null);
          assert.deepEqual(sent, [], 'no empty pending review is created');
          const { sent: s2, e } = await partial(0);
          assert.equal(e.status, 'reviewed');
          assert.deepEqual(s2, ['UpdatePullRequestReviewComment', 'DeletePullRequestReviewComment']);
        }],
        ['partial write: the landed edit is logged, the failing step and --once are in the detail', async () => {
          const { w, sent, log, e } = await partial(2);
          assert.equal(sent.length, 2);
          assert.equal(e.status, 'failed');
          const m = /^partial write — backup at (\S+); "delete c3" failed after 1 change\(s\) landed\. Check the draft, then re-run: node \S+server\.mjs --once O\/r#1$/.exec(e.statusDetail);
          assert.ok(m, e.statusDetail);
          assert.ok(fs.existsSync(m[1]) && m[1].startsWith(path.join(w.record, 'backup')));
          assert.match(log, /\(partial write\)/);
          assert.match(log, /### a\.go:3 — edited\nReason: added the bench number/);
          assert.doesNotMatch(log, /removed/);
          assert.equal(e.needsRun, true);
        }],
        ['a write that fails on its first mutation is a plain retryable failure', async () => {
          const { sent, log, e } = await partial(1);
          assert.equal(sent.length, 1);
          assert.equal(e.status, 'failed');
          assert.match(e.statusDetail, /^write failed, nothing written/);
          assert.doesNotMatch(e.statusDetail, /^partial write/);
          assert.equal(log, '');
          assert.equal(e.needsRun, true);
        }],
      ];
    })(),
    ...(() => {
      // A fake GraphQL that lands each new thread in `live` (as GitHub would) and fails every other mutation while `fail` is set.
      const thread = (id, extra = {}) => ({ id, threadId: 't' + id, path: 'a.go', line: 2, side: 'RIGHT', startLine: null, startSide: null, originalLine: 2, body: 'b', ...extra });
      const patch = 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,1 +1,2 @@\n a\n+b\n';
      const fake = (live, replies, over = {}) => {
        const g = { fail: true, plans: [] };
        const send = async (query, { input }) => {
          if (/AddPullRequestReviewThreadInput/.test(query)) { live.comments.push(thread('n' + live.comments.length, { body: input.body })); return {}; }
          if (g.fail) throw new Error('gh: HTTP 502');
          return {};
        };
        const w = world({ replies, ...over, io: { diff: async () => patch, pendingReview: async () => structuredClone(live), applyPlan: (a) => { g.plans.push(a.plan); return realIo.applyPlan({ ...a, send }); } } });
        return { w, g };
      };
      const quiet = async (f) => { const l = console.error; console.error = () => {}; try { await f(); } finally { console.error = l; } };
      const origins = (w) => Object.fromEntries(JSON.parse(fs.readFileSync(path.join(w.ctx, 'pending-review.json'), 'utf8')).comments.map((x) => [x.id, x.origin]));
      return [
        ['partial write: the agent\'s thread that landed is still the agent\'s on the next run', async () => {
          const live = { id: 'R', body: '', comments: [thread('c2', { body: 'his' })] };
          const { w, g } = fake(live, [
            block({ body: 's', comments: [{ id: 'c2', body: 'his, sharper', reason: 'r' }, { path: 'a.go', line: 2, body: 'new point' }] }),
            block({ body: 's', comments: [{ id: 'c2' }, { id: 'n1' }], audit: agree('c2') }),
          ]);
          await quiet(() => S.runOne(K, w.deps));
          assert.match(w.pr1().statusDetail, /^partial write — .*"edit c2" failed after 1 change/);
          g.fail = false;
          await S.runOne(K, w.deps);
          assert.deepEqual(origins(w), { c2: 'liran-added', n1: 'agent' });
          assert.equal(w.pr1().status, 'reviewed');
        }],
        ['an entry held by the old "update body" bug is released, and its posted.json rebuilt from the first backup', async () => {
          // #932's shape: a first run created the review and n1, then a second run backed up that draft and failed.
          const live = { id: 'R', body: '', comments: [thread('c1', { body: 'his' }), thread('n1')] };
          const { w, g } = fake(live, [block({ body: 's', comments: [{ id: 'n1' }], audit: agree('c1') })], {
            entries: entry({ status: 'failed', needsRun: true, statusDetail: 'write failed, nothing written (retried on a later poll): update body failed after 0 successful mutation(s): gh: x' }),
          });
          w.deps.config.autoPublish = false;
          g.fail = false; // the agent's n1 gets its mark now: GitHub takes that edit
          fs.mkdirSync(path.join(w.record, 'backup'), { recursive: true });
          fs.writeFileSync(path.join(w.record, 'backup', '2026-12-07T07-35-57.806Z.json'), JSON.stringify({ id: 'R', body: '', comments: [thread('c1', { body: 'his' })] }));
          fs.writeFileSync(path.join(w.record, 'backup', '2026-12-07T07-36-57.319Z.json'), JSON.stringify(live));
          await S.runOne(K, w.deps);
          assert.deepEqual(origins(w), { c1: 'liran-added', n1: 'agent' });
          assert.deepEqual(g.plans[0].deletes, [], 'his c1 is kept although the agent left it out');
          assert.deepEqual([w.pr1().status, w.pr1().rebuildPosted], ['reviewed', undefined]);
          assert.equal(JSON.parse(fs.readFileSync(path.join(w.record, 'posted.json'), 'utf8')).comments.find((x) => x.id === 'c1').liran, true);
          // A partial-write hold for this bug no longer holds: its detail is not "partial write".
          const h = world({ entries: entry({ status: 'failed', needsRun: false,
            statusDetail: 'partial write — backup at /x; "update body" failed after 1 change(s) landed. Check the draft, then re-run' }) });
          await S.pollOnce(h.deps);
          assert.deepEqual([h.pr1().status, h.pr1().needsRun], ['failed', true]);
          assert.doesNotMatch(h.pr1().statusDetail, /^partial write/);
        }],
      ];
    })(),
    ['run: a file-level comment is sent as subjectType FILE, read back as the agent\'s, kept and edited; an empty PR summary is stored', async () => {
      const live = { id: 'R', body: '', comments: [] };
      const inputs = [];
      const send = async (query, { input }) => {
        inputs.push([/mutation\(\$input:(\w+)Input/.exec(query)[1], input]);
        if (/AddPullRequestReviewThreadInput/.test(query)) { // as GitHub returns a FILE comment: no line
          const id = 'f' + (live.comments.length + 1);
          live.comments.push({ id, threadId: 't' + id, path: input.path, line: null, side: 'RIGHT', startLine: null, startSide: null, originalLine: null, subjectType: input.subjectType, body: input.body });
        }
        if (/UpdatePullRequestReviewCommentInput/.test(query)) live.comments.find((x) => x.id === input.pullRequestReviewCommentId).body = input.body;
        return {};
      };
      const patch = 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,1 +1,2 @@\n a\n+b\n';
      const w = world({ replies: [block({ body: '', comments: [{ path: 'a.go', body: 'general' }, { path: 'a.go', line: 40, body: 'far' }] }),
        block({ body: '', comments: [{ id: 'f1' }, { id: 'f2', body: 'sharper' }] })],
      io: { diff: async () => patch, pendingReview: async () => structuredClone(live), applyPlan: (a) => realIo.applyPlan({ ...a, send }) } });
      w.deps.config.autoPublish = false;
      await S.runOne(K, w.deps);
      const A = (b) => `<sub>🤖 AI-generated</sub>\n\n${b}`; // the draft carries the mark as written
      assert.deepEqual(inputs, [['AddPullRequestReviewThread', { pullRequestReviewId: 'R', path: 'a.go', body: A('general'), subjectType: 'FILE' }],
        ['AddPullRequestReviewThread', { pullRequestReviewId: 'R', path: 'a.go', body: A('(line 40) far'), subjectType: 'FILE' }]], 'no line or side');
      const posted = () => JSON.parse(fs.readFileSync(path.join(w.record, 'posted.json'), 'utf8')).comments.map((x) => [x.id, x.subjectType, x.line, x.liran, x.body]);
      assert.deepEqual(posted(), [['f1', 'FILE', null, false, A('general')], ['f2', 'FILE', null, false, A('(line 40) far')]]);
      assert.deepEqual([fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), S.statusJson(w.deps).prs[0].summary], ['', ''], 'an empty PR summary is stored and shown empty');
      inputs.length = 0;
      w.deps.state.prs[K].needsRun = true;
      await S.runOne(K, w.deps);
      const pending = JSON.parse(fs.readFileSync(path.join(w.ctx, 'pending-review.json'), 'utf8')).comments;
      assert.deepEqual(pending.map((x) => [x.id, x.origin, x.subjectType, x.line]), [['f1', 'agent', 'FILE', null], ['f2', 'agent', 'FILE', null]]);
      assert.deepEqual(inputs, [['UpdatePullRequestReviewComment', { pullRequestReviewCommentId: 'f2', body: A('sharper') }]], 'f1 kept, f2 edited, nothing deleted');
      assert.deepEqual(posted().map((x) => x.at(-1)), [A('general'), A('sharper')]);
      assert.equal(w.pr1().status, 'reviewed');
    }],
    ['run: an approval with a published finding still open is sent back, and the second answer stands', async () => {
      const t = { id: 'T1', path: 'a.go', line: 2, isResolved: false, isOutdated: false, comments: { nodes: [{ id: 'x1', author: { login: 'liran-funaro' }, body: 'Minor: rename it' }] } };
      const w = world({ replies: [block({ body: 'x', comments: [], agentApproved: true }), block({ body: 'x', comments: [], agentApproved: false })],
        io: { reviewThreads: async () => [t] } });
      w.deps.config.requiredSkills = [];
      await S.runOne(K, w.deps);
      assert.match(w.calls.runAgent[1].message, /still open with no answer from the author \(thread T1 at a\.go:2\)/);
      assert.deepEqual([w.pr1().status, w.pr1().agentApproved], ['reviewed', false]);
    }],
    ['run: one that empties the draft leaves none open, whatever the poll before it said (#1000)', async () => {
      const live = { id: 'R', body: '', comments: [{ id: 'n1', threadId: 'tn1', path: 'a.go', line: 2, side: 'RIGHT', startLine: null, startSide: null, originalLine: 2, subjectType: 'LINE', body: 'old point' }] };
      const send = async (query, { input }) => {
        if (/DeletePullRequestReviewCommentInput/.test(query)) live.comments = live.comments.filter((x) => x.id !== input.id);
        return {};
      };
      const w = world({ entries: entry({ myPending: true, status: 'reviewed', lastReviewedSha: 'h0' }), replies: [block({ body: '', comments: [] })],
        io: { pendingReview: async () => (live.comments.length ? structuredClone(live) : null), applyPlan: (a) => realIo.applyPlan({ ...a, send }) } });
      w.deps.config.requiredSkills = [];
      fs.mkdirSync(w.record, { recursive: true });
      fs.writeFileSync(path.join(w.record, 'posted.json'), JSON.stringify(live)); // n1 is the agent's
      await S.runOne(K, w.deps);
      assert.deepEqual([live.comments, w.pr1().myPending], [[], false], 'the agent dropped its point: no draft left');
      const row = S.statusJson(w.deps).prs[0];
      assert.deepEqual([row.status, row.statusDetail], ['reviewed', 'nothing to publish: the review left no comments']);
    }],
    ['run: 404 starts a new session', async () => {
      const w = world({ entries: entry({ sessionId: 's-old', briefed: true, promptId: PROMPT_ID, sessionFolder: undefined }), replies: [{ status: 404, error: 'Session "s-old" was not found' }, block({ body: 'x', comments: [] })] });
      await S.runOne(K, w.deps);
      const [a, b] = w.calls.runAgent;
      assert.equal(a.sessionId, 's-old');
      assert.equal(b.sessionId, undefined);
      assert.doesNotMatch(b.message, /changed:/);
      assert.ok(b.message.includes(w.ctx));
      assert.deepEqual([w.pr1().status, w.pr1().sessionId], ['reviewed', 's-new']);
      assert.match(w.pr1().statusDetail, /s-old.*gone/);
    }],
    ['run: 400 on auto sets autoPatchMissing', async () => {
      const w = world({ replies: [{ status: 400, error: 'permissionMode must be one of "bypassPermissions", "default" for provider "claude"' }] });
      await S.runOne(K, w.deps);
      assert.equal(w.state().autoPatchMissing, true);
      assert.deepEqual([w.pr1().status, w.pr1().lastRunAt], ['waiting', undefined]);
    }],
    ['run: baseline', async () => {
      const w = world({ entries: entry({ lastReviewedSha: undefined }), io: { latestSubmittedReviewSha: async () => 's1' } });
      await S.runOne(K, w.deps);
      assert.ok(w.calls.diff.some(([from, to]) => from === 's1' && to === 'h1'));
      assert.equal(fs.readFileSync(path.join(w.ctx, 'since-last.patch'), 'utf8'), 'diff s1..h1\n');
      const g = world({ entries: entry({ lastReviewedSha: undefined }), io: { latestSubmittedReviewSha: async () => 's1', reachable: async () => false } });
      await S.runOne(K, g.deps);
      assert.ok(!fs.existsSync(path.join(g.ctx, 'since-last.patch')));
      assert.match(fs.readFileSync(path.join(g.ctx, 'pr.md'), 'utf8'), /history was rewritten/);
    }],
    ['poll: a PR built on another open PR depends on it, even one of Liran\'s, and is not counted as needing him', async () => {
      const w = world({ prs: { [REPO]: [mkPr(1, { commits: ['a', 'b'] }), mkPr(2, { author: 'liran-funaro', commits: ['a'] })] },
        entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, agentApproved: true, agentApprovedSha: 'h1' }) });
      await S.pollOnce(w.deps);
      assert.deepEqual(w.pr1().dependsOn, [{ number: 2, commits: ['a'], open: true }]);
      const row = S.statusJson(w.deps).prs[0];
      assert.deepEqual([row.dependsOn, row.agentApproved, row.needsYou], [[{ number: 2, commits: ['a'], open: true }], true, false], 'agent-approved, but not ready for him');
      w.deps.io.listOpenPRs = async () => [mkPr(1, { commits: ['b2'] })];
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().dependsOn, S.statusJson(w.deps).prs[0].needsYou], [undefined, true], 'merged and rebased: ready');
    }],
    ['run: a PR built on another reviews only its own commits, in own.patch', async () => {
      const w = world({ prs: { [REPO]: [mkPr(1, { commits: ['a1', 'a2', 'b'] }), mkPr(2, { commits: ['a1', 'a2'] })] } });
      await S.runOne(K, w.deps);
      assert.equal(fs.readFileSync(path.join(w.ctx, 'own.patch'), 'utf8'), 'diff a2..h1\n', 'after the last commit it carries');
      const md = fs.readFileSync(path.join(w.ctx, 'pr.md'), 'utf8');
      assert.match(md, /builds on #2, which is not merged yet: it carries #2's commits a1, a2, which are reviewed in #2\./);
      assert.match(md, /Review only this PR's own commits, after a2: own\.patch is their diff\..*say in `body` that the changes from #2 are reviewed there/s);
      assert.deepEqual(w.pr1().dependsOn, [{ number: 2, commits: ['a1', 'a2'], open: true }]);
      const solo = world({ prs: { [REPO]: [mkPr(1, { commits: ['b'] })] }, entries: entry({ dependsOn: [{ number: 2, commits: ['a1'], open: true }] }) });
      fs.mkdirSync(solo.ctx, { recursive: true });
      fs.writeFileSync(path.join(solo.ctx, 'own.patch'), 'stale');
      await S.runOne(K, solo.deps);
      assert.ok(!fs.existsSync(path.join(solo.ctx, 'own.patch')), 'rebased: no own.patch left from before');
      assert.doesNotMatch(fs.readFileSync(path.join(solo.ctx, 'pr.md'), 'utf8'), /builds on/);
      assert.equal(solo.pr1().dependsOn, undefined);
    }],
    ['run: the review skills are the base branch\'s, or an open PR\'s Liran named, and go back after the run', async () => {
      const skills = [{ dir: '.claude/skills/pr-review', tree: 't1' }];
      const mk = (over = {}, prs = [mkPr(1)], cfg = {}) => {
        const w = world({ prs: { [REPO]: prs }, ...over, io: { skillTrees: async (wt, rev) => { (w.calls.skillTrees ??= []).push(rev); return skills; },
          overlaySkills: async (wt, rev, trees) => { (w.calls.overlaySkills ??= []).push([rev, trees, w.state().prs[K].skillsDirs, w.state().prs[K].worktree]); },
          restoreSkills: async (wt, dirs) => { (w.calls.restoreSkills ??= []).push(dirs); }, ...over.io } });
        Object.assign(w.deps.config, cfg);
        return w;
      };
      let onDisk;
      const w = mk({ io: { diff: async (c, a, b) => { onDisk ??= w.state().prs[K].skillsDirs; return `diff ${a}..${b}\n`; } } });
      await S.runOne(K, w.deps);
      assert.deepEqual(w.calls.overlaySkills, [['refs/pr-review/1-base', skills, ['.claude/skills/pr-review'], w.wt]], 'the base branch\'s, every skill it has; recorded on disk, with the worktree, before they are put in place');
      assert.deepEqual(onDisk, ['.claude/skills/pr-review'], 'saved as soon as they are in place, so a crash can put them back');
      assert.deepEqual([w.calls.restoreSkills, w.pr1().skillsDirs, w.pr1().skillsTree, w.pr1().status], [[['.claude/skills/pr-review']], undefined, '.claude/skills/pr-review t1', 'reviewed'], 'put back after the run');
      assert.match(fs.readFileSync(path.join(w.ctx, 'pr.md'), 'utf8'), /The review skills in \.claude\/skills\/pr-review are the versions on main, put in place by the plugin for this run, not the PR's/);
      const named = mk({}, [mkPr(1), mkPr(997)], { skillsFrom: { [REPO]: 997 } });
      await S.runOne(K, named.deps);
      assert.equal(named.calls.overlaySkills[0][0], 'h997', 'an open PR\'s head');
      assert.match(fs.readFileSync(path.join(named.ctx, 'pr.md'), 'utf8'), /are the versions in #997, not merged yet/);
      const merged = mk({}, [mkPr(1)], { skillsFrom: { [REPO]: 997 } });
      await S.runOne(K, merged.deps);
      assert.equal(merged.calls.overlaySkills[0][0], 'refs/pr-review/1-base', 'once it is no longer open, the base branch has them');
      const failed = mk({ replies: [{ status: 500, error: 'boom' }] });
      await S.runOne(K, failed.deps);
      assert.deepEqual([failed.pr1().status, failed.calls.restoreSkills], ['failed', [['.claude/skills/pr-review']]], 'a failed run puts them back too');
      const crashed = mk({ entries: entry({ worktree: '/x/wt', skillsDirs: ['.claude/skills/pr-review'] }) });
      crashed.io.ensureWorktree = async (c, num) => { (crashed.calls.order ??= []).push('ensureWorktree'); const p = `${c}.pr-review.${num}`; fs.mkdirSync(p, { recursive: true }); return { path: p, moved: true, dirty: false }; };
      const restore = crashed.io.restoreSkills;
      crashed.io.restoreSkills = async (wt, dirs) => { (crashed.calls.order ??= []).push(`restore ${wt}`); return restore(wt, dirs); };
      await S.runOne(K, crashed.deps);
      assert.deepEqual(crashed.calls.order.slice(0, 2), ['restore /x/wt', 'ensureWorktree'], 'a crash\'s leftovers go back before the worktree is checked');
      // Rule 2: a change to a replaced skill never loads; one to any other Claude file still holds the PR.
      const own = mk({ io: { changedFiles: async () => ['.claude/skills/pr-review/SKILL.md', '.claude/skills/pr-review/references/x.md'] } });
      await S.runOne(K, own.deps);
      assert.equal(own.pr1().status, 'reviewed', 'the PR\'s own copy of a replaced skill needs no OK');
      const other = mk({ io: { changedFiles: async () => ['.claude/skills/pr-review/SKILL.md', '.claude/skills/pr-reviewer/SKILL.md'] } });
      await S.runOne(K, other.deps);
      assert.deepEqual([other.pr1().status, other.pr1().statusDetail, other.calls.overlaySkills], ['skipped', 'PR changes Claude settings: .claude/skills/pr-reviewer/SKILL.md', undefined], 'nothing is replaced in a skipped PR');
      const missing = mk({ io: { changedFiles: async () => ['.claude/skills/tests/SKILL.md'] } });
      await S.runOne(K, missing.deps);
      assert.deepEqual([missing.pr1().status, missing.pr1().statusDetail], ['skipped', 'PR changes Claude settings: .claude/skills/tests/SKILL.md'], 'a required skill the copy lacks loads as the PR has it: held');
    }],
    ['run: a review with other skills than the last one says so, and reviews the whole PR again', async () => {
      const mk = (skillsTree) => {
        const w = world({ entries: entry({ lastReviewedSha: 'h1', lastEventAt: 0, sessionId: 's1', briefed: true, promptId: PROMPT_ID, needsRun: true, manual: true, skillsTree }),
          io: { skillTrees: async () => [{ dir: '.claude/skills/pr-review', tree: 't2' }] } });
        return w;
      };
      const w = mk('.claude/skills/pr-review t1');
      await S.runOne(K, w.deps);
      assert.match(w.calls.runAgent[0].message, /^PR O\/r#1 changed: Liran asked for a fresh review and the review skills changed: invoke them again, and review the whole PR against them, not only what changed since your last review\. /);
      assert.equal(w.pr1().skillsTree, '.claude/skills/pr-review t2');
      const same = mk('.claude/skills/pr-review t2');
      await S.runOne(K, same.deps);
      assert.match(same.calls.runAgent[0].message, /^PR O\/r#1 changed: Liran asked for a fresh review\. /, 'the same skills: no such reason');
      const before = mk(undefined);
      await S.runOne(K, before.deps);
      assert.match(before.calls.runAgent[0].message, /the review skills changed/, 'reviewed before the plugin chose the skills: they changed');
    }],
    ['settings: the tab reads them without the API key, and a save checks every value and keeps the rest of the file', async () => {
      const w = world();
      const raw = { apiKey: 'cloudcli-key-123456', repos: { [REPO]: w.clone }, cloudcliUrl: 'http://x', model: 'opus', autoPublish: true };
      fs.writeFileSync(w.paths.config, JSON.stringify(raw), { mode: 0o600 });
      const got = await S.handle(w.deps, 'GET', '/settings');
      assert.ok(!JSON.stringify(got).includes('cloudcli-key-123456'), 'the key never reaches the tab');
      assert.deepEqual([got.apiKeySet, got.repos, got.file, got.settings.pollMinutes, got.settings.skillsFrom, Object.keys(got.settings).sort()],
        [true, { [REPO]: w.clone }, w.paths.config, 10, {}, ['allowAuthors', 'autoPublish', 'ignoreAuthors', 'perPrMinMinutes', 'pollMinutes', 'requiredSkills', 'skillsFrom', 'skipLabels', 'trustedAssociations']], 'defaults filled in');
      const save = (settings) => S.handle(w.deps, 'POST', '/settings', { settings });
      const file = () => JSON.parse(fs.readFileSync(w.paths.config, 'utf8'));
      for (const [bad, why] of [[{ pollMinutes: 0 }, /pollMinutes must be a whole number of minutes, 1 or more/], [{ perPrMinMinutes: 1.5 }, /perPrMinMinutes must be/],
        [{ autoPublish: 'yes' }, /autoPublish must be true or false/], [{ trustedAssociations: ['OWNER', 'ADMIN'] }, /trustedAssociations must be among OWNER, MEMBER/],
        [{ skipLabels: ['go', ''] }, /skipLabels must be a list of names/], [{ ignoreAuthors: 'bob' }, /ignoreAuthors must be a list of names/],
        [{ skillsFrom: { [REPO]: '997' } }, /skillsFrom must give each configured repo/], [{ skillsFrom: { 'O/other': 997 } }, /skillsFrom must give each configured repo/],
        [{ apiKey: 'x' }, /apiKey is not a setting the tab changes/], [{ repos: {} }, /repos is not a setting/], [{ pollMinutes: 5, autoPublish: 1 }, /^autoPublish must be true or false$/]]) {
        assert.match((await save(bad)).error, why, JSON.stringify(bad));
      }
      assert.deepEqual(file(), raw, 'a refused save writes nothing, not even its good values');
      assert.equal((await save(undefined)).error, 'no settings given');
      const r = await save({ pollMinutes: 5, skillsFrom: { [REPO]: 997 }, trustedAssociations: ['OWNER'], requiredSkills: [] });
      assert.equal(r.error, undefined);
      assert.deepEqual(file(), { ...raw, pollMinutes: 5, skillsFrom: { [REPO]: 997 }, trustedAssociations: ['OWNER'], requiredSkills: [] }, 'the rest of the file as it was');
      assert.equal(fs.statSync(w.paths.config).mode & 0o777, 0o600, 'still readable by its owner only: it holds the key');
      assert.deepEqual([r.settings.pollMinutes, w.deps.config.pollMinutes, w.deps.config.skillsFrom], [5, 5, { [REPO]: 997 }], 'used from now on, not from the next poll');
    }],
    ['config: skillsFrom is "base" or a PR number', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-cfg-'));
      tmps.push(dir);
      const file = path.join(dir, 'c.json');
      const probs = (skillsFrom) => { fs.writeFileSync(file, JSON.stringify({ apiKey: 'k', repos: { 'O/r': dir }, skillsFrom })); return S.loadConfig(realIo, file).problems; };
      assert.deepEqual([probs({ 'O/r': 'base' }), probs({ 'O/r': 997 }), probs(undefined)], [[], [], []]);
      for (const bad of ['997', 0, 'main', 1.5]) assert.deepEqual(probs({ 'O/r': bad }), [`skillsFrom for O/r must be "base" or a PR number, not ${JSON.stringify(bad)}`], String(bad));
    }],
    ['run: dirty worktree is left alone', async () => {
      const w = world({ io: { ensureWorktree: async (c, num) => { const p = `${c}.pr-review.${num}`; fs.mkdirSync(p, { recursive: true }); return { path: p, moved: false, dirty: true }; } } });
      await S.runOne(K, w.deps);
      assert.match(fs.readFileSync(path.join(w.ctx, 'pr.md'), 'utf8'), /behind the PR head h1.*uncommitted changes/s);
    }],
    ['run: import continues the matched session in its folder', async () => {
      const { w, folder } = setup(null);
      await S.runOne(K, w.deps);
      const a = w.calls.runAgent[0];
      assert.deepEqual([a.sessionId, a.projectPath], ['s-imp', folder]);
      assert.match(a.message, /^The PR review plugin now maintains your pending draft for this PR\. /);
      assert.ok(a.message.includes(path.join(folder, '.pr-review.1', 'context')) && a.message.includes(w.wt));
      assert.ok(fs.existsSync(path.join(w.record, 'posted.json')));
      assert.deepEqual([w.pr1().sessionId, w.pr1().sessionFolder, w.pr1().status, w.pr1().imported], ['s-imp', folder, 'reviewed', true]);

      // Open at first watch, but no session and no draft of Liran's: nothing was imported.
      const none = world({ entries: entry({ importable: true, status: 'new', reasons: ['new'] }) });
      await S.runOne(K, none.deps);
      assert.deepEqual([none.pr1().status, none.pr1().imported], ['reviewed', undefined]);
      // A draft Liran started by hand (no posted.json yet) is an import.
      const draft = world({ entries: entry({ importable: true, status: 'new', reasons: ['new'] }), replies: [block({ comments: [] })], io: { pendingReview: async () => ({ id: 'R', body: 'mine', comments: [] }) } });
      await S.runOne(K, draft.deps);
      assert.deepEqual([draft.pr1().status, draft.pr1().imported], ['reviewed', true]);

      const bad = setup({ hooks: { PreToolUse: [] } });
      await S.runOne(K, bad.w.deps);
      const b = bad.w.calls.runAgent[0];
      assert.deepEqual([b.sessionId, b.projectPath], [undefined, bad.w.wt]);
      assert.deepEqual([bad.w.pr1().earlierSessionId, bad.w.pr1().earlierSessionFolder], ['s-imp', bad.folder], 'the earlier session and its folder are kept');
      assert.match(bad.w.pr1().statusDetail, /hooks/);
    }],
    ['run: rule 2 re-checks an imported folder on every run', async () => {
      const later = setup(null, [block({ comments: [] }), block({ comments: [] })]);
      await S.runOne(K, later.w.deps);
      assert.equal(later.w.calls.runAgent[0].projectPath, later.folder);
      fs.writeFileSync(path.join(later.folder, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { Stop: [] } }));
      await S.runOne(K, later.w.deps);
      const c2 = later.w.calls.runAgent[1];
      assert.deepEqual([c2.sessionId, c2.projectPath], [undefined, later.w.wt]);
      assert.doesNotMatch(c2.message, /changed:/);
      assert.deepEqual([later.w.pr1().earlierSessionId, later.w.pr1().sessionFolder], ['s-imp', later.w.wt]);
      assert.match(later.w.pr1().statusDetail, /settings\.local\.json defines hooks/);
    }],
    ['poll watches a reopened PR again', async () => {
      const w = world({ entries: entry({ status: 'closed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0 }) });
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().needsRun], ['reviewed', false]);
      w.deps.state.prs[K].status = 'closed';
      w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h2' })];
      await S.pollOnce(w.deps);
      assert.deepEqual([w.pr1().status, w.pr1().needsRun], ['waiting', true]);
    }],
    ['run: secretFiles values block the write', async () => {
      const w = world({ replies: [block({ body: 'leaks abcdefgh12345678', comments: [] })] });
      const f = path.join(w.tmp, 'secrets.sh');
      fs.writeFileSync(f, '# comment\nexport TOKEN="abcdefgh12345678"\nOTHER=\'xyzxyzxyz1\'\n');
      w.deps.config.secretFiles = [f, path.join(w.tmp, 'missing.sh')];
      await S.runOne(K, w.deps);
      assert.equal(w.calls.applyPlan, undefined);
      assert.deepEqual([w.pr1().status, w.pr1().statusDetail], ['failed', 'secret in review (value of TOKEN)']);
      assert.deepEqual(L.envFileEntries(fs.readFileSync(f, 'utf8')), [['TOKEN', 'abcdefgh12345678'], ['OTHER', 'xyzxyzxyz1']]);
    }],
    ['run: re-read failing after the write still records it', async () => {
      const his = { id: 'c1', threadId: 't1', path: 'a.go', line: 3, side: 'RIGHT', startLine: null, startSide: null, originalLine: 3, body: 'his point' };
      let i = 0;
      const w = world({ replies: [block({ body: 'review', comments: [], audit: agree('c1') })],
        io: { pendingReview: async () => { if (++i === 3) throw new Error('gh: HTTP 502'); return { id: 'R', body: '', comments: [his] }; } } });
      const errLog = console.error;
      console.error = () => {};
      try {
        await S.runOne(K, w.deps);
      } finally {
        console.error = errLog;
      }
      assert.equal(w.calls.applyPlan.length, 1);
      const e = w.pr1();
      assert.equal(e.status, 'failed');
      assert.match(e.statusDetail, /^written, re-read failed — backup at .*backup/);
      assert.deepEqual([e.lastReviewedSha, e.lastRunAt, e.needsRun], ['h1', T, false]);
      const posted = JSON.parse(fs.readFileSync(path.join(w.record, 'posted.json'), 'utf8'));
      assert.deepEqual(posted.comments.map((x) => [x.id, x.liran]), [['c1', true]]);
      assert.equal(posted.body, '', 'the live body, not the summary');
    }],
    ['run: a shifted line in the re-read draft is not a change', async () => {
      let line = 3;
      const w = world({ replies: [block({ comments: [{ id: 'c1' }], audit: agree('c1') })],
        io: { pendingReview: async () => ({ id: 'R', body: 'b', comments: [{ id: 'c1', threadId: 't1', path: 'a.go', line: line++, body: 'x' }] }) } });
      await S.runOne(K, w.deps);
      assert.equal(w.calls.runAgent.length, 1);
      assert.equal(w.calls.applyPlan.length, 1);
      assert.equal(w.pr1().status, 'reviewed');
    }],
    ['run: agent text with $& is quoted literally in the retry', async () => {
      const w = world({ replies: [block({ comments: [{ id: '$&x$1' }] }), 'none'] });
      await S.runOne(K, w.deps);
      assert.ok(w.calls.runAgent[1].message.includes('unknown comment id $&x$1'), w.calls.runAgent[1].message);
    }],
    ...(() => {
      // A write that fails with nothing written, once; then the next run.
      const failing = (over = {}) => {
        let fail = true;
        const w = world({ ...over, io: { ...over.io, applyPlan: async (a) => {
          (w.calls.applyPlan ??= []).push(a);
          if (fail) { fail = false; throw Object.assign(new Error('gh: HTTP 502'), { done: [] }); }
          return 'R1';
        } } });
        return w;
      };
      const quiet = async (f) => { const l = console.error; console.error = () => {}; try { await f(); } finally { console.error = l; } };
      return [
        ['an answer whose write failed is applied on the next run, without asking the agent', async () => {
          const w = failing({ replies: [block({ body: 'the review', comments: [] })] });
          await quiet(() => S.runOne(K, w.deps));
          assert.match(w.pr1().statusDetail, /^write failed, nothing written/);
          assert.deepEqual([w.pr1().answeredSha, w.pr1().lastReviewedSha], ['h1', undefined]);
          const saved = JSON.parse(fs.readFileSync(path.join(w.record, 'answer.json'), 'utf8'));
          assert.deepEqual([saved.block.body, saved.headSha], ['the review', 'h1']);
          w.deps.now = () => T + 90 * min;
          await S.runOne(K, w.deps);
          assert.equal(w.calls.runAgent.length, 1, 'the agent is not asked again');
          assert.equal(w.calls.applyPlan.length, 2);
          assert.deepEqual([w.pr1().status, w.pr1().lastReviewedSha, w.pr1().lastRunAt], ['reviewed', 'h1', T], 'the hourly limit counts agent runs only');
          assert.equal(fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), 'the review');
          assert.ok(!fs.existsSync(path.join(w.record, 'answer.json')));
        }],
        ['an answer whose write failed is not reused once the head moved: the agent hears "new commits"', async () => {
          let head = 'h1';
          const w = failing({ replies: [block({ comments: [] }), block({ comments: [] })], io: { fetchHead: async () => head } });
          await quiet(() => S.runOne(K, w.deps));
          head = 'h2';
          await S.runOne(K, w.deps);
          assert.equal(w.calls.runAgent.length, 2);
          assert.match(w.calls.runAgent[1].message, /^PR O\/r#1 changed: new commits\. /);
          assert.deepEqual([w.pr1().status, w.pr1().lastReviewedSha], ['reviewed', 'h2']);
        }],
        ['a secret is never applied again: the agent is asked, told which key, never the value', async () => {
          const w = world({ replies: [block({ body: 'see cloudcli-key-123456', comments: [] }), block({ body: 'clean', comments: [] })] });
          await S.runOne(K, w.deps);
          assert.deepEqual([w.pr1().status, w.pr1().secretHit], ['failed', 'apiKey']);
          assert.ok(!fs.existsSync(path.join(w.record, 'answer.json')), 'the answer with the secret is not kept');
          await S.runOne(K, w.deps);
          const m = w.calls.runAgent[1].message;
          assert.match(m, /^PR O\/r#1 changed: the last answer contained a secret \(value of apiKey\)\. /);
          assert.ok(!m.includes('cloudcli-key-123456'));
          assert.deepEqual([w.pr1().status, w.pr1().secretHit], ['reviewed', undefined]);
        }],
        ['after a restart mid-run, the answer in the session\'s transcript is applied without asking again', async () => {
          const at = (t) => new Date(t).toISOString();
          const line = (t, text) => JSON.stringify({ type: 'assistant', timestamp: at(t), message: { content: [{ type: 'text', text }] } });
          const start = T - 10 * min;
          const mk = (over, transcript) => {
            const entries = L.recoverOnStart({ prs: entry({ status: 'running', runStartedAt: start, sessionFolder: undefined, ...over }) }).prs;
            const w = world({ entries, replies: [{ status: 409, error: 'busy' }] });
            fs.mkdirSync(w.record, { recursive: true });
            fs.writeFileSync(path.join(w.record, 'asked.json'), JSON.stringify({ headSha: 'h1', lastEventAt: 0, seen: {}, at: start + min }));
            const jsonl = path.join(w.tmp, 't.jsonl');
            fs.writeFileSync(jsonl, transcript.join('\n') + '\n');
            w.io.sessionRows = async () => [{ session_id: 's1', project_path: w.wt, jsonl_path: jsonl, created_at: '2026-12-06 01:51:00' }];
            return w;
          };
          const w = mk({ sessionId: 's1', briefed: true, promptId: PROMPT_ID }, [line(start - min, block({ body: 'older', comments: [] })), line(start + 5 * min, block({ body: 'from the transcript', comments: [] }))]);
          await S.runOne(K, w.deps);
          assert.equal(w.calls.runAgent, undefined, 'the agent is not asked');
          assert.deepEqual([w.pr1().status, w.pr1().lastReviewedSha, w.pr1().recoverFrom], ['reviewed', 'h1', undefined]);
          assert.equal(fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), 'from the transcript');
          // A first run (no session id came back) still mid-run: its session is found, and the 409 keeps the PR waiting.
          const busy = mk({ sessionId: null, briefed: false }, [line(start + 5 * min, 'still working')]);
          await S.runOne(K, busy.deps);
          assert.equal(busy.calls.runAgent[0].sessionId, 's1', 'it resumes that session, not a second one');
          assert.deepEqual([busy.pr1().status, busy.pr1().recoverFrom, busy.pr1().lastRunAt], ['waiting', start, undefined]);
        }],
        ['POST /poll and POST /run, and the --once lock', async () => {
          const w = world({ entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, lastRunAt: T - 10 * min, sessionId: 's1', briefed: true, promptId: PROMPT_ID, ...PRIO, priorityScale: S.SCALE_ID }) });
          fs.writeFileSync(w.paths.config, JSON.stringify(w.deps.config));
          let lists = 0;
          const list = w.io.listOpenPRs;
          w.io.listOpenPRs = async (r) => { lists++; await new Promise((ok) => setTimeout(ok, 5)); return list(r); };
          const [a, b] = await Promise.all([S.handle(w.deps, 'POST', '/poll'), S.handle(w.deps, 'POST', '/poll')]);
          assert.equal(lists, 1, 'a poll in progress is not started twice');
          assert.deepEqual([a.lastPollAt, a.polling, b.pollErrors], [T, false, []]);
          const closed = world({ entries: entry({ status: 'closed' }) });
          assert.match((await S.handle(closed.deps, 'POST', '/run', { key: K })).error, /closed/);
          assert.match((await S.handle(w.deps, 'POST', '/run', { key: 'O/r#9' })).error, /not a watched PR/);
          const r = await S.handle(w.deps, 'POST', '/run', { key: K });
          assert.equal(r.error, undefined);
          await S.settled();
          assert.equal(w.calls.runAgent.length, 1, 'the hourly limit is skipped');
          assert.match(w.calls.runAgent[0].message, /^PR O\/r#1 changed: Liran asked for a fresh review\. /, 'asked though nothing changed');
          assert.deepEqual([w.pr1().status, w.pr1().manual, w.pr1().lastRunAt], ['reviewed', undefined, T]);
          // The bypass was used once: a new head now waits for the hour.
          w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h2' })];
          await S.handle(w.deps, 'POST', '/poll');
          await S.settled();
          assert.deepEqual([w.calls.runAgent.length, w.pr1().needsRun], [1, true]);
          assert.equal(S.statusJson(world({ entries: entry({ manual: true }) }).deps).prs[0].status, 'queued');
          fs.writeFileSync(path.join(w.tmp, 'run.lock'), String(process.ppid));
          for (const p of ['/poll', '/run']) assert.match((await S.handle(w.deps, 'POST', p, { key: K })).error, /--once/);
          fs.rmSync(path.join(w.tmp, 'run.lock'));
        }],
      ];
    })(),
    ...(() => {
      // "Apply from session": c1 is the agent's, c2 Liran's; the transcript ends with a chat reply that has no block.
      const at = (t) => new Date(t).toISOString();
      const line = (t, text, type = 'assistant') => JSON.stringify({ type, timestamp: at(t), message: { content: [{ type: 'text', text }] } });
      const cm = (id, body) => ({ id, threadId: 't' + id, path: 'a.go', line: 2, side: 'RIGHT', startLine: null, startSide: null, originalLine: 2, body });
      const patch = 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,1 +1,2 @@\n a\n+b\n';
      const oldBlock = { ...PRIO, body: 'old sum', comments: [{ id: 'c1' }] };
      const newBlock = { priority: 'P1', priorityWhy: 'a bug to fix before merge', body: 'new sum', comments: [{ id: 'c1', body: 'mine, sharper' }, { id: 'c2', body: 'his, sharper', reason: 'added the number' },
        { path: 'a.go', line: 2, body: 'n1' }, { path: 'a.go', line: 2, body: 'n2' }] };
      const mk = ({ newest = newBlock, live = { id: 'R', body: '', comments: [cm('c1', 'mine'), cm('c2', 'his')] }, io = {} } = {}) => {
        const w = world({ entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h0', lastEventAt: 0, sessionId: 's1', briefed: true, promptId: PROMPT_ID, ...PRIO, priorityScale: S.SCALE_ID }),
          replies: [block({ body: 'review', comments: [], audit: agree('c2') })], io: { diff: async () => patch, pendingReview: async () => structuredClone(live), ...io } });
        fs.mkdirSync(w.record, { recursive: true });
        fs.writeFileSync(path.join(w.record, 'posted.json'), JSON.stringify({ id: 'R', body: '', comments: [cm('c1', 'mine'), { ...cm('c2', 'his'), liran: true }], block: oldBlock }));
        fs.writeFileSync(path.join(w.record, 'summary.md'), 'old sum');
        const jsonl = path.join(w.tmp, 't.jsonl');
        fs.writeFileSync(jsonl, [line(T - 50 * min, fence(oldBlock)), line(T - 40 * min, 'sharpen them', 'user'),
          line(T - 30 * min, fence(newest)), line(T - 20 * min, 'ok?', 'user'), line(T - 10 * min, 'Done, see above.')].join('\n') + '\n');
        w.io.sessionRows = async () => [{ session_id: 's1', project_path: w.wt, jsonl_path: jsonl, created_at: '2026-12-06 01:00:00' }];
        return w;
      };
      const apply = (w) => S.handle(w.deps, 'POST', '/apply', { key: K });
      return [
        ['POST /apply writes the newest block in the session as a run writes, and never asks the agent', async () => {
          const w = mk();
          const r = await apply(w);
          assert.deepEqual(r, { result: 'applied: 2 new comments, 2 edits, summary updated' });
          assert.equal(w.calls.runAgent, undefined, 'no agent call');
          assert.equal(w.calls.applyPlan.length, 1);
          const plan = w.calls.applyPlan[0].plan;
          const A = (x) => `<sub>🤖 AI-generated</sub>\n\n${x}`;
          assert.deepEqual([plan.threads.map((x) => x.body), plan.edits, plan.deletes], [[A('n1'), A('n2')], [{ id: 'c1', body: A('mine, sharper') }, { id: 'c2', body: 'his, sharper' }], []],
            'the agent\'s text marked as written, his edited comment not');
          const e = w.pr1();
          assert.deepEqual([e.status, e.statusDetail, e.lastReviewedSha, e.lastEventAt, e.needsRun, e.lastRunAt, e.lastRunLiranChanges],
            ['reviewed', 'applied from session; not published: press Publish', 'h1', 0, false, undefined, 1]);
          const pend = S.statusJson(w.deps).prs[0].pending;
          assert.ok(pend.length >= 1 && pend.every((x) => ['you', 'agent'].includes(x.who) && typeof x.text === 'string' && !x.text.includes('\n')), 'the row lists what waits in the draft');
          assert.ok(pend.some((x) => x.who === 'you') && pend.some((x) => x.who === 'agent'), 'his and the agent\'s');
          assert.equal(e.published, false, 'Apply from session ends unpublished, like a run');
          assert.deepEqual([e.priority, e.priorityWhy], ['P1', 'a bug to fix before merge'], 'the block\'s priority replaces the last');
          assert.equal(fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), 'new sum');
          assert.match(realIo.readText(path.join(w.record, 'your-comments.log.md'), ''), /Reason: added the number/);
          assert.equal(fs.readdirSync(path.join(w.record, 'backup')).length, 1, 'the draft is backed up first');
          assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.record, 'posted.json'), 'utf8')).block, newBlock);
          const saved = JSON.parse(fs.readFileSync(path.join(w.record, 'answer.json'), 'utf8'));
          assert.deepEqual([saved.block, saved.headSha, saved.applied], [newBlock, 'h1', true]);
          assert.deepEqual(await apply(w), { result: 'nothing new in the session' }, 'the same block again writes nothing');
          assert.equal(w.calls.applyPlan.length, 1);
          // A run later on the same head does not reapply the saved answer (its threads would be duplicated): it asks.
          Object.assign(w.deps.state.prs[K], { needsRun: true });
          w.deps.config.requiredSkills = []; // the skill check is its own test
          await S.runOne(K, w.deps);
          assert.deepEqual([w.calls.runAgent.length, w.calls.applyPlan.length], [1, 2]);
        }],
        ['POST /apply: his comment with the AI-added context is not taken for one he changed since', async () => {
          const his = 'his\n\n<sub>🤖 AI-added context:</sub>\n\nctx';
          const w = mk({ live: { id: 'R', body: '', comments: [cm('c1', 'mine'), cm('c2', his)] } });
          fs.writeFileSync(path.join(w.record, 'posted.json'), JSON.stringify({ id: 'R', body: '', comments: [cm('c1', 'mine'), { ...cm('c2', his), liran: true }], block: oldBlock }));
          assert.deepEqual(await apply(w), { result: 'applied: 2 new comments, 2 edits, summary updated' });
        }],
        ['POST /apply: a block from before the priority applies, and the PR keeps its last one', async () => {
          const w = mk({ newest: { body: 'new sum', comments: [{ id: 'c1', body: 'mine, sharper' }] } });
          assert.deepEqual(await apply(w), { result: 'applied: 1 edit, summary updated' });
          assert.deepEqual([w.pr1().status, w.pr1().priority, w.pr1().priorityWhy], ['reviewed', PRIO.priority, PRIO.priorityWhy]);
          const bad = mk({ newest: { priority: 'urgent', body: 'new sum', comments: [{ id: 'c1' }] } });
          assert.match((await apply(bad)).error, /"priority"/, 'one it has must be valid');
          assert.equal(bad.calls.applyPlan, undefined);
        }],
        ['POST /apply: the last applied block, an invalid block and a stale edit write nothing', async () => {
          const same = mk({ newest: oldBlock });
          assert.deepEqual(await apply(same), { result: 'nothing new in the session' });
          assert.equal(same.calls.fetchHead, undefined, 'not even a prepare');
          const bad = mk({ newest: { comments: [{ id: 'nope' }] } });
          assert.match((await apply(bad)).error, /^the session's block does not apply: unknown comment id nope/);
          const stale = mk({ live: { id: 'R', body: '', comments: [cm('c1', 'mine'), cm('c2', 'his, edited since')] } });
          assert.match((await apply(stale)).error, /comment c2 changed since that answer/);
          const leak = mk({ newest: { body: 'see cloudcli-key-123456', comments: [{ id: 'c1' }] } });
          assert.equal((await apply(leak)).error, 'secret in review (value of apiKey)');
          for (const w of [same, bad, stale, leak]) {
            assert.deepEqual([w.calls.applyPlan, w.calls.runAgent], [undefined, undefined]);
            assert.deepEqual([w.pr1().status, w.pr1().lastReviewedSha], ['reviewed', 'h0'], 'the entry is as it was');
            assert.equal(fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), 'old sum');
          }
        }],
        ['POST /apply is refused while busy, queued, ended, without a session, under a --once, or on a PR touching .claude', async () => {
          const w = mk();
          S.statusJson(w.deps); // loads the state
          for (const [over, re] of [[{ status: 'running' }, /is running/], [{ status: 'merged' }, /is merged/], [{ manual: true }, /is queued/],
            [{ status: 'skipped' }, /is skipped/], [{ sessionId: null }, /has no session/]]) {
            const prev = { ...w.deps.state.prs[K] };
            Object.assign(w.deps.state.prs[K], over);
            assert.match((await apply(w)).error, re);
            w.deps.state.prs[K] = prev;
          }
          fs.writeFileSync(path.join(w.tmp, 'run.lock'), String(process.ppid));
          assert.match((await apply(w)).error, /--once/);
          fs.rmSync(path.join(w.tmp, 'run.lock'));
          w.io.changedFiles = async () => ['.mcp.json'];
          assert.match((await apply(w)).error, /^PR changes Claude settings: \.mcp\.json/);
          assert.deepEqual([w.pr1().status, w.calls.applyPlan, w.calls.runAgent], ['skipped', undefined, undefined]);
        }],
      ];
    })(),
    ...(() => {
      // Rank turns: #1 was reviewed before the priority existed. A prepare or a write would throw, and so fail the turn.
      const PROMPT = fs.readFileSync(new URL('./review-prompt.md', import.meta.url), 'utf8');
      const SCALE = PROMPT.match(/^ *- `(?:P[0-3]|easy|medium|hard)`.*$/gm).map((l) => l.trim()); // the shipped prompt's scale lines
      assert.equal(SCALE.length, 7, 'both scales');
      const rank = (o) => 'It blocks the release.\n```json\n' + JSON.stringify({ labels: ['bug', 'nope'], effort: 'hard', effortWhy: 'a new lock order', ...o }) + '\n```';
      const PAIR = '```json\n{"priority": "P<0-3>", "priorityWhy": "<one short sentence>", "effort": "<easy|medium|hard>", "effortWhy": "<one short sentence>", "labels": ["<label>", "..."]}\n```';
      const never = (what) => async () => { throw new Error(`a rank turn must not ${what}`); };
      const mk = (replies, over = {}, io = {}) => {
        const w = world({ prs: { [REPO]: [mkPr(1, { association: 'CONTRIBUTOR' })] }, replies,
          entries: entry({ status: 'reviewed', needsRun: false, reasons: [], lastReviewedSha: 'h1', lastEventAt: 0, lastRunAt: T - 10 * min, sessionId: 's1',
            sessionFolder: '/x/s1', briefed: true, promptId: PROMPT_ID, statusDetail: 'applied from session', ...over }),
          io: { fetchHead: never('prepare'), ensureWorktree: never('prepare'), applyPlan: never('write'), pendingReview: never('read the draft'),
            sessionRows: async () => [{ session_id: 's1', project_path: '/x/s1', jsonl_path: null, created_at: '2026-12-06 01:00:00' }], ...io } });
        fs.writeFileSync(w.paths.config, JSON.stringify(w.deps.config));
        return w;
      };
      const poll = async (w) => { await S.handle(w.deps, 'POST', '/poll'); await S.settled(); };
      return [
        ['rank turn: a reviewed PR with no priority is asked in its own session, and only its priority and labels change', async () => {
          const w = mk([rank({ priority: 'P0', priorityWhy: 'it blocks the release' })]);
          assert.equal(S.statusJson(w.deps).prs[0].rankSoon, true, '/status says a rank turn will ask');
          const during = [];
          const agent = w.io.runAgent;
          w.io.runAgent = async (a) => { during.push(S.statusJson(w.deps).prs[0]); return agent(a); };
          await poll(w);
          assert.equal(w.calls.runAgent.length, 1);
          const a = w.calls.runAgent[0];
          assert.deepEqual([a.sessionId, a.projectPath, a.mode], ['s1', '/x/s1', 'default'], 'its own session, in its own mode');
          assert.match(a.message, /^A short question about PR O\/r#1, not a new review\. /);
          for (const l of SCALE) assert.ok(a.message.includes(l) && PROMPT.includes('  ' + l), `the prompt's scale: ${l.slice(0, 12)}`);
          assert.ok(a.message.endsWith(PAIR), 'it ends asking for the block');
          assert.ok(a.message.includes("- `bug`: Something isn't working\n- `vc`\n\n"), 'with the repo\'s labels, the priority ones aside');
          assert.ok(!a.message.includes('`P1`: High'));
          assert.deepEqual([during[0].status, during[0].statusDetail], ['running', 'ranking'], 'the tab shows the turn as running, ranking');
          const e = w.pr1();
          assert.deepEqual([e.priority, e.priorityWhy, e.rankFailedAt, e.labels], ['P0', 'it blocks the release', undefined, ['bug']], 'a label the repo lacks is dropped');
          assert.deepEqual([e.effort, e.effortWhy], ['hard', 'a new lock order'], 'its effort too');
          assert.deepEqual([S.statusJson(w.deps).prs[0].effort, S.statusJson(w.deps).prs[0].effortWhy], ['hard', 'a new lock order'], 'and /status carries it');
          assert.deepEqual([e.status, e.statusDetail, e.lastRunAt, e.lastReviewedSha], ['reviewed', 'applied from session', T - 10 * min, 'h1'], 'nothing else changes');
          assert.deepEqual([S.statusJson(w.deps).prs[0].status, S.statusJson(w.deps).prs[0].rankSoon], ['reviewed', false]);
          assert.ok(!fs.existsSync(w.record) && !fs.existsSync(w.wt), 'no record, no worktree: nothing is prepared or written');
          await poll(w);
          assert.equal(w.calls.runAgent.length, 1, 'a ranked PR is not asked again');
        }],
        ['rank turn: a review that is due goes first', async () => {
          const w = world({ prs: { [REPO]: [mkPr(1), mkPr(2)] }, replies: [block({ body: 'r', comments: [] }), rank({ priority: 'P3', priorityWhy: 'nits only' })],
            entries: { ...entry(), [`${REPO}#2`]: { key: `${REPO}#2`, repo: REPO, number: 2, status: 'reviewed', needsRun: false, lastReviewedSha: 'h2', lastEventAt: 0, sessionId: 's2', sessionFolder: '/x/s2' } },
            io: { sessionRows: async () => [{ session_id: 's2', project_path: '/x/s2', created_at: '2026-12-06 01:00:00' }] } });
          w.deps.config.requiredSkills = [];
          fs.writeFileSync(w.paths.config, JSON.stringify(w.deps.config));
          await poll(w);
          assert.deepEqual(w.calls.runAgent.map((a) => a.message.slice(0, 33)), ['You are reviewing pull request O/', 'A short question about PR O/r#2, '], 'the review, then the rank turn');
          assert.deepEqual([w.pr1().status, w.pr1().priority, w.state().prs[`${REPO}#2`].priority], ['reviewed', PRIO.priority, 'P3']);
        }],
        ['rank turn: a bad reply is asked once more, then it waits an hour', async () => {
          const w = mk(['no block here', rank({ priority: 'P9', priorityWhy: 'x' }), rank({ priority: 'P2', priorityWhy: 'normal' })]);
          await poll(w);
          assert.equal(w.calls.runAgent.length, 2);
          assert.equal(w.calls.runAgent[1].message, 'Your reply had no valid priority block (errors: no ```json block at the end of the reply). Reply with only the block:\n\n'
            + PAIR);
          assert.deepEqual([w.pr1().priority, w.pr1().rankFailedAt, w.pr1().status], [undefined, T, 'reviewed']);
          w.deps.now = () => T + 59 * min;
          await poll(w);
          assert.equal(w.calls.runAgent.length, 2, 'not within the hour');
          w.deps.now = () => T + 60 * min;
          await poll(w);
          assert.deepEqual([w.calls.runAgent.length, w.pr1().priority, w.pr1().rankFailedAt], [3, 'P2', undefined], 'an hour later it is asked again');
        }],
        ['rank turn: a busy session is asked on the next poll; a missing or gone session waits an hour', async () => {
          const w = mk([{ status: 409, error: 'busy' }, rank({ priority: 'P1', priorityWhy: 'a race' })]);
          await poll(w);
          assert.deepEqual([w.calls.runAgent.length, w.pr1().priority, w.pr1().rankFailedAt, w.pr1().status], [1, undefined, undefined, 'reviewed'], 'a 409 records nothing');
          await poll(w);
          assert.deepEqual([w.calls.runAgent.length, w.pr1().priority], [2, 'P1'], 'and the next poll asks again');
          const lost = mk([], {}, { sessionRows: async () => [] });
          await poll(lost);
          assert.deepEqual([lost.calls.runAgent, lost.pr1().rankFailedAt], [undefined, T], 'a session CloudCLI does not have is not asked');
          const gone = mk([{ status: 404, error: 'Session "s1" was not found' }]);
          await poll(gone);
          assert.deepEqual([gone.calls.runAgent.length, gone.pr1().sessionId, gone.pr1().rankFailedAt], [1, 's1', T], 'a 404 starts no new session');
        }],
      ];
    })(),
    ...(() => {
      // Publishing. A fake GitHub: the real applyPlan and publishReview over a GraphQL fake that lands threads and
      // edits in `live`, and on submit records it and drops the draft (as GitHub does), unless `g.failSubmit`.
      // c1 is the agent's, c2 the agent's that Liran edited, c3 his own; the agent keeps all three and adds one.
      const A = '<sub>🤖 AI-generated</sub>';
      const E = '<sub>🤖 AI-generated, edited by Liran</sub>';
      const C = '<sub>🤖 AI-added context:</sub>';
      const cm = (id, body) => ({ id, threadId: 't' + id, path: 'a.go', line: 2, side: 'RIGHT', startLine: null, startSide: null, originalLine: 2, subjectType: 'LINE', body });
      const patch = 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,1 +1,2 @@\n a\n+b\n';
      const answer = (o = {}) => block({ body: 'Please split it.', comments: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { path: 'a.go', line: 2, body: 'new point' }], audit: agree('c2', 'c3'), ...o });
      const mk = ({ replies = [answer()], association = 'MEMBER', author, body = '', entries = entry() } = {}) => {
        const g = { live: { id: 'R', body, comments: [cm('c1', 'mine'), cm('c2', 'his edit'), cm('c3', 'his')] }, sent: [], submits: [], failSubmit: null };
        const send = async (query, { input }) => {
          const name = /mutation\(\$input:(\w+)Input/.exec(query)[1];
          g.sent.push([name, input]);
          if (name === 'AddPullRequestReviewThread') g.live.comments.push(cm('n' + g.live.comments.length, input.body));
          if (name === 'UpdatePullRequestReviewComment') g.live.comments.find((x) => x.id === input.pullRequestReviewCommentId).body = input.body;
          if (name === 'SubmitPullRequestReview') {
            if (g.failSubmit) throw new Error(g.failSubmit);
            if (g.needBody && !input.body) throw new Error("graphql failed: Body can't be blank");
            g.submits.push({ input, comments: g.live.comments.map((x) => [x.id, x.body]) });
            g.live = null;
            return { submitPullRequestReview: { pullRequestReview: { id: input.pullRequestReviewId } } };
          }
          return {};
        };
        const w = world({ replies, entries, prs: { [REPO]: [mkPr(1, { association, ...(author ? { author } : {}) })] }, io: {
          diff: async () => patch, pendingReview: async () => structuredClone(g.live),
          applyPlan: (a) => realIo.applyPlan({ ...a, send }), publishReview: (a) => realIo.publishReview({ ...a, send }) } });
        w.deps.config.requiredSkills = [];
        fs.writeFileSync(w.paths.config, JSON.stringify(w.deps.config));
        fs.mkdirSync(w.record, { recursive: true });
        fs.writeFileSync(path.join(w.record, 'posted.json'), JSON.stringify({ id: 'R', body: '', comments: [cm('c1', 'mine'), cm('c2', 'mine, first')] }));
        return { w, g };
      };
      const posted = (w) => path.join(w.record, 'posted.json');
      const quiet = async (f) => { const l = console.error; console.error = () => {}; try { return await f(); } finally { console.error = l; } };
      const publishRpc = (w) => S.handle(w.deps, 'POST', '/publish', { key: K });
      return [
        ['publish: a trusted run submits a COMMENT review, marks the AI text only, and opens with the disclosure', async () => {
          const { w, g } = mk({ replies: [answer(), block({ body: '', comments: [] })] });
          await S.runOne(K, w.deps);
          assert.equal(g.submits.length, 1, 'submitted once');
          const { input, comments } = g.submits[0];
          assert.deepEqual(input, { pullRequestReviewId: 'R', event: 'COMMENT', body: `${L.DISCLOSURE}\n\nPlease split it.` }, 'a COMMENT, with the disclosure and the PR summary');
          assert.deepEqual(comments, [['c1', `${A}\n\nmine`], ['c2', `${E}\n\nhis edit`], ['c3', 'his'], ['n3', `${A}\n\nnew point`]],
            'the agent\'s comments are marked, the one Liran edited says so, and his own is untouched');
          assert.ok(!g.sent.some(([n, i]) => n === 'SubmitPullRequestReview' && i.event !== 'COMMENT'), 'never APPROVE or REQUEST_CHANGES');
          assert.deepEqual(g.sent.map(([n, i]) => [n, i.pullRequestReviewCommentId]), [['AddPullRequestReviewThread', undefined], ['UpdatePullRequestReviewComment', 'c1'],
            ['UpdatePullRequestReviewComment', 'c2'], ['SubmitPullRequestReview', undefined]], 'marked as written (the new thread, and this legacy draft\'s c1 and c2), so the submit has none left to add');
          const e = w.pr1();
          assert.deepEqual([e.status, e.statusDetail, e.published, e.publishedAt, e.publishedReviewId], ['reviewed', 'published, labelled P2', true, T, 'R']);
          assert.ok(!fs.existsSync(posted(w)), 'posted.json is reset: the draft is gone from GitHub');
          assert.equal(fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), '', 'and the summary, now the review body, is not posted again');
          const row = S.statusJson(w.deps).prs[0];
          assert.deepEqual([row.status, row.publishable, row.publishedAt], ['published-review', false, T]);
          // The next poll: no draft open, and his account submitted a review: published-review stands.
          w.io.listOpenPRs = async () => [mkPr(1, { myPending: false, mySubmittedAt: T })];
          await S.pollOnce(w.deps);
          assert.deepEqual([w.pr1().published, S.statusJson(w.deps).prs[0].status], [true, 'published-review'], 'the poll agrees');
          // The next run starts a fresh draft: none of the published comments reads as one Liran deleted.
          w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h2' })];
          w.io.fetchHead = async () => 'h2';
          await S.pollOnce(w.deps);
          await S.runOne(K, w.deps);
          const pending = JSON.parse(fs.readFileSync(path.join(w.ctx, 'pending-review.json'), 'utf8'));
          assert.deepEqual([pending.reviewId, pending.comments, pending.liranDeleted], [null, [], []], 'no false liranDeleted');
          assert.match(w.calls.runAgent[1].message, /covers only what is new since the last published review/);
          assert.deepEqual([w.pr1().status, w.pr1().statusDetail, g.submits.length], ['reviewed', '', 1], 'nothing new: nothing more is published');
        }],
        ['marks: written with the draft; one Liran takes off stays off, and one he keeps on an edit says he edited it', async () => {
          const again = block({ body: 'Please split it.', comments: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { id: 'n3' }], audit: agree('c2', 'c3', 'n3') });
          const { w, g } = mk({ replies: [answer(), again] });
          w.deps.config.autoPublish = false;
          await S.runOne(K, w.deps);
          assert.equal(JSON.parse(fs.readFileSync(posted(w), 'utf8')).marked, true, 'every agent comment marked as written');
          g.live.comments[0].body = 'mine'; // he takes the mark off c1
          g.live.comments[3].body = `${A}\n\nnew point, in his words`; // and edits n3, keeping it
          Object.assign(w.deps.state.prs[K], { needsRun: true });
          const before = g.sent.length;
          await S.runOne(K, w.deps);
          assert.equal(w.pr1().status, 'reviewed');
          assert.ok(!g.sent.slice(before).some(([n]) => n === 'UpdatePullRequestReviewComment'), 'the next run puts no mark back');
          assert.deepEqual(await publishRpc(w), { result: 'published' });
          assert.deepEqual(g.submits[0].comments.map((x) => x[1]), ['mine', `${E}\n\nhis edit`, 'his', `${E}\n\nnew point, in his words`], 'nor does Publish; the kept one says he edited it');
        }],
        ['publish: his own PR is reviewed, told so, and held for him; agent-approved alone does not need him', async () => {
          const me = 'liran-funaro';
          const { w, g } = mk({ author: me, entries: entry({ author: me }), replies: [answer({ agentApproved: false })] });
          await S.runOne(K, w.deps);
          assert.match(w.calls.runAgent[0].message + fs.readFileSync(path.join(w.ctx, 'pr.md'), 'utf8'), /This is Liran's own PR: the review is for him/);
          assert.deepEqual([g.submits.length, w.pr1().statusDetail], [0, 'held: your own PR, press Publish'], 'never published on its own');
          let row = S.statusJson(w.deps).prs[0];
          assert.deepEqual([row.mine, row.status, row.needsYou], [true, 'pending-review', true], 'its findings wait for him');
          assert.deepEqual(await publishRpc(w), { result: 'published' }, 'his Publish still posts it');
          Object.assign(w.deps.state.prs[K], { agentApproved: true, agentApprovedSha: w.pr1().lastReviewedSha });
          row = S.statusJson(w.deps).prs[0];
          assert.deepEqual([row.agentApproved, row.needsYou], [true, false], 'he never approves his own: nothing for him to do');
        }],
        ['publish: without a reset, the next run would take every published comment for one Liran deleted', () => {
          const was = { id: 'R', body: '', comments: [cm('c1', 'mine'), cm('n1', 'new point')] };
          assert.deepEqual(L.tagOrigins(null, was).deleted.map((x) => x.id), ['c1', 'n1'], 'why posted.json goes');
          assert.deepEqual(L.tagOrigins(null, null).deleted, []);
        }],
        ['publish: a read-only run publishes as a trusted one does; held by autoPublish, Publish posts it through the same step', async () => {
          const ro = mk({ association: 'CONTRIBUTOR' });
          await S.runOne(K, ro.w.deps);
          assert.deepEqual([ro.w.pr1().mode, ro.g.submits.length, ro.w.pr1().published], ['default', 1, true], 'read-only, and published when it ends');
          assert.match(ro.w.pr1().statusDetail, /^published/);
          const { w, g } = mk({ association: 'CONTRIBUTOR' });
          w.deps.config.autoPublish = false;
          await S.runOne(K, w.deps);
          assert.deepEqual([g.submits.length, w.pr1().status, w.pr1().statusDetail, w.pr1().published], [0, 'reviewed', 'held: autoPublish is off, press Publish', false]);
          assert.deepEqual(g.live.comments.map((x) => x.body), [`${A}\n\nmine`, `${E}\n\nhis edit`, 'his', `${A}\n\nnew point`], 'held, but already marked: a submit on GitHub is marked too');
          assert.ok(fs.existsSync(posted(w)));
          assert.deepEqual([S.statusJson(w.deps).prs[0].status, S.statusJson(w.deps).prs[0].publishable], ['pending-review', true], 'the tab offers Publish');
          assert.deepEqual(await publishRpc(w), { result: 'published' });
          assert.equal(g.submits.length, 1);
          assert.deepEqual(g.submits[0].comments.map((x) => x[1]), [`${A}\n\nmine`, `${E}\n\nhis edit`, 'his', `${A}\n\nnew point`]);
          assert.deepEqual([w.pr1().status, w.pr1().statusDetail, w.pr1().published, w.pr1().publishedReviewId], ['reviewed', 'published, labelled P2', true, 'R']);
          assert.ok(!fs.existsSync(posted(w)));
          assert.equal(w.calls.runAgent.length, 1, 'Publish never calls the agent');
          assert.deepEqual(w.pr1().audit.map((x) => [x.id, x.verdict]), [['c2', 'agree'], ['c3', 'agree']], 'a read-only run is audited too');
        }],
        ['audit: all agree on a trusted PR publishes, his comment with the marked context under his own words', async () => {
          const ctx = 'Fails when the queue is empty: a.go:2 returns before the unlock.';
          const { w, g } = mk({ replies: [answer({ audit: [{ id: 'c2', verdict: 'agree' }, { id: 'c3', verdict: 'agree', why: 'checked a.go', context: ctx }] })] });
          await S.runOne(K, w.deps);
          assert.equal(g.submits.length, 1, 'published');
          assert.deepEqual(g.submits[0].comments, [['c1', `${A}\n\nmine`], ['c2', `${E}\n\nhis edit`], ['c3', `his\n\n${C}\n\n${ctx}`], ['n3', `${A}\n\nnew point`]],
            'his text intact, the context under it and marked, and no AI-generated mark on his comment');
          assert.match(w.pr1().statusDetail, /^published/);
          const log = fs.readFileSync(path.join(w.record, 'your-comments.log.md'), 'utf8');
          assert.match(log, /### a\.go:2 — edited\nReason: AI-added context\nBefore:\n> his\nAfter:\n> his\n> \n> <sub>🤖 AI-added context:<\/sub>/, 'logged like his other changes');
          assert.deepEqual(S.statusJson(w.deps).prs[0].doubts, []);
          // A secret in the context is caught before anything is written.
          const leak = mk({ replies: [answer({ audit: [{ id: 'c2', verdict: 'agree' }, { id: 'c3', verdict: 'agree', context: 'see cloudcli-key-123456' }] })] });
          await S.runOne(K, leak.w.deps);
          assert.deepEqual([leak.g.sent.length, leak.w.pr1().status, leak.w.pr1().statusDetail], [0, 'failed', 'secret in review (value of apiKey)']);
        }],
        ['audit: one doubt holds a trusted review, shows it to Liran, and his Publish ignores it', async () => {
          const why = 'a.go:2 already retries; the comment asks for what is there <b>';
          const { w, g } = mk({ replies: [answer({ audit: [{ id: 'c2', verdict: 'agree' }, { id: 'c3', verdict: 'doubt', why }] })] });
          await S.runOne(K, w.deps);
          assert.deepEqual([g.submits.length, w.pr1().status, w.pr1().statusDetail, w.pr1().published], [0, 'reviewed', 'held: the agent doubts 1 of your comments', false]);
          assert.deepEqual(g.sent.filter(([n]) => n === 'UpdatePullRequestReviewComment').map(([, i]) => i.pullRequestReviewCommentId), ['c1', 'c2'], 'marked as written only');
          const row = S.statusJson(w.deps).prs[0];
          assert.deepEqual([row.status, row.publishable, row.needsYou, row.doubts], ['pending-review', true, true, [{ path: 'a.go', line: 2, why }]]);
          assert.deepEqual(await S.handle(w.deps, 'GET', '/badge'), { count: 1 }, 'the tab badge counts it');
          w.io.listOpenPRs = async () => [mkPr(1, { myPending: true, mySubmittedAt: null })];
          await S.pollOnce(w.deps);
          assert.equal(S.statusJson(w.deps).prs[0].needsYou, true, 'and still after a poll');
          assert.deepEqual(await publishRpc(w), { result: 'published' }, 'his own Publish goes out anyway: he decides');
          assert.equal(g.submits[0].comments.find(([id]) => id === 'c3')[1], 'his');
          assert.deepEqual(S.statusJson(w.deps).prs[0].doubts, [], 'a published comment is no longer in the draft');
        }],
        ['audit: a comment Liran adds between the write and the publish holds the review, as not audited', async () => {
          const { w, g } = mk();
          const real = w.io.writeJsonAtomic;
          w.io.writeJsonAtomic = (p, o) => { real(p, o); if (p === posted(w)) g.live.comments.push(cm('l9', 'one more of mine')); };
          await S.runOne(K, w.deps);
          assert.deepEqual([g.submits.length, w.pr1().statusDetail], [0, 'held: 1 of your comments were not audited']);
          assert.equal(S.statusJson(w.deps).prs[0].needsYou, true);
        }],
        ['audit: a saved block without an audit applies, but holds the review: his comments were not audited', async () => {
          const { w, g } = mk({ entries: entry({ answeredSha: 'h1', answeredEventAt: 0, lastEventAt: 0 }) });
          const old = JSON.parse(answer().split('```json\n')[1].split('\n```')[0]);
          delete old.audit;
          fs.writeFileSync(path.join(w.record, 'answer.json'), JSON.stringify({ block: old, headSha: 'h1', lastEventAt: 0, seen: { c1: 'mine', c2: 'his edit', c3: 'his' }, at: T }));
          await S.runOne(K, w.deps);
          assert.equal(w.calls.runAgent, undefined, 'the agent is not asked');
          assert.deepEqual([g.submits.length, w.pr1().status, w.pr1().statusDetail], [0, 'reviewed', 'applied the answer the agent gave before; held: 2 of your comments were not audited']);
          assert.deepEqual(w.pr1().audit, []);
        }],
        ['audit: the next run replaces the context, never takes it for an edit of his, and an agree without one removes it', async () => {
          const turn = (context) => answer({ comments: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }], audit: [{ id: 'c2', verdict: 'agree' }, { id: 'c3', verdict: 'agree', ...(context ? { context } : {}) }] });
          const { w, g } = mk({ replies: [turn('first'), turn('second'), turn(null)] });
          w.deps.config.autoPublish = false;
          const c3 = () => g.live.comments.find((x) => x.id === 'c3').body;
          const pending = () => Object.fromEntries(JSON.parse(fs.readFileSync(path.join(w.ctx, 'pending-review.json'), 'utf8')).comments.map((x) => [x.id, [x.origin, x.body]]));
          await S.runOne(K, w.deps);
          assert.equal(c3(), `his\n\n${C}\n\nfirst`);
          w.deps.state.prs[K].needsRun = true;
          await S.runOne(K, w.deps);
          assert.deepEqual(pending(), { c1: ['agent', 'mine'], c2: ['liran-edited', 'his edit'], c3: ['liran-added', 'his'] },
            'his comment with its context is still his, and the agent sees it without the context');
          assert.equal(c3(), `his\n\n${C}\n\nsecond`, 'replaced, not added twice');
          w.deps.state.prs[K].needsRun = true;
          await S.runOne(K, w.deps);
          assert.equal(c3(), 'his', 'an agree without context removes it');
          assert.deepEqual(w.pr1().lastRunLiranChanges, 1);
          assert.match(fs.readFileSync(path.join(w.record, 'your-comments.log.md'), 'utf8'), /Reason: AI-added context removed/);
        }],
        ['publish: autoPublish false holds every review; only Publish posts', async () => {
          const { w, g } = mk();
          w.deps.config.autoPublish = false;
          await S.runOne(K, w.deps);
          assert.deepEqual([g.submits.length, w.pr1().statusDetail], [0, 'held: autoPublish is off, press Publish']);
          assert.equal(S.normalizeConfig({}).autoPublish, true, 'on by default');
          assert.deepEqual(await publishRpc(w), { result: 'published' });
          assert.equal(g.submits.length, 1);
        }],
        ['publish: a draft with no comments and no PR summary publishes nothing', async () => {
          const { w, g } = mk({ replies: [block({ body: '', comments: [] })] });
          g.live.comments = [];
          await S.runOne(K, w.deps);
          assert.deepEqual([g.submits.length, g.sent.length, w.pr1().status, w.pr1().statusDetail], [0, 0, 'reviewed', ''], 'no empty review is submitted');
          assert.match((await publishRpc(w)).error, /^nothing to publish/);
          const none = mk({ replies: [block({ body: 'sum', comments: [] })] });
          none.g.live = null;
          await S.runOne(K, none.w.deps);
          assert.deepEqual([none.g.sent.length, none.w.pr1().statusDetail], [0, ''], 'nor without a draft');
        }],
        ['publish: a failure keeps the draft and says why, and Publish tries again without marking twice', async () => {
          const { w, g } = mk();
          g.failSubmit = 'gh: HTTP 502';
          await quiet(() => S.runOne(K, w.deps));
          const e = w.pr1();
          assert.deepEqual([e.status, e.statusDetail, e.published, e.publishedAt], ['reviewed', 'publish failed: gh: HTTP 502', false, undefined]);
          assert.ok(g.live && fs.existsSync(posted(w)), 'the draft and posted.json stay');
          assert.equal(fs.readFileSync(path.join(w.record, 'summary.md'), 'utf8'), 'Please split it.', 'and the summary');
          assert.deepEqual(g.live.comments.map((x) => x.body), [`${A}\n\nmine`, `${E}\n\nhis edit`, 'his', `${A}\n\nnew point`], 'the marks that landed');
          assert.deepEqual(L.tagOrigins(g.live, JSON.parse(fs.readFileSync(posted(w), 'utf8'))).comments.map((x) => x.origin), ['agent', 'liran-edited', 'liran-added', 'agent'],
            'a marked comment of the agent\'s is still the agent\'s');
          assert.deepEqual(S.statusJson(w.deps).prs[0].publishable, true);
          assert.match((await quiet(() => publishRpc(w))).error, /^publish failed: gh: HTTP 502/, 'Publish says why too');
          assert.equal(w.pr1().statusDetail, 'publish failed: gh: HTTP 502');
          g.failSubmit = null;
          const before = g.sent.length;
          assert.deepEqual(await publishRpc(w), { result: 'published' });
          assert.deepEqual(g.sent.slice(before).map(([n]) => n), ['SubmitPullRequestReview'], 'the marks are there already: only the submit');
          assert.deepEqual(g.submits[0].comments.map((x) => x[1]), [`${A}\n\nmine`, `${E}\n\nhis edit`, 'his', `${A}\n\nnew point`], 'each marked once');
          assert.deepEqual([w.pr1().status, w.pr1().published, w.pr1().statusDetail], ['reviewed', true, 'published, labelled P2']);
        }],
        ['publish: the first published review labels the PR with its priority and the agent\'s labels; a failed label retries on the next publish, then never again', async () => {
          const { w, g } = mk({ replies: [answer({ labels: ['bug', 'nope'] })] });
          const draft = structuredClone(g.live);
          const real = w.io.labelPR;
          w.io.labelPR = async () => { throw new Error('gh: HTTP 403'); };
          await quiet(() => S.runOne(K, w.deps));
          assert.equal(fs.readFileSync(path.join(w.ctx, 'labels.md'), 'utf8'), "- `bug`: Something isn't working\n- `vc`\n", 'the agent sees the repo\'s labels, the priority ones aside');
          assert.deepEqual([g.submits.length, w.pr1().published, w.pr1().labeled, w.pr1().labels, w.pr1().statusDetail],
            [1, true, undefined, ['bug'], 'published, label failed: gh: HTTP 403'], 'the review stands without its labels; a name the repo lacks is dropped');
          w.io.labelPR = real;
          g.live = structuredClone(draft);
          assert.deepEqual(await publishRpc(w), { result: 'published' });
          assert.deepEqual([w.calls.labelPR, w.pr1().labeled, w.pr1().statusDetail], [[[1, 'P2', ['bug']]], ['P2', 'bug'], 'published, labelled P2, bug']);
          g.live = structuredClone(draft);
          assert.deepEqual(await publishRpc(w), { result: 'published' });
          assert.deepEqual([w.calls.labelPR.length, w.pr1().statusDetail], [1, 'published'], 'only the first');
        }],
        ['retry5xx: a GitHub 5xx is tried once more, anything else and a second 5xx are not', async () => {
          const f = (...outs) => { const calls = []; return { calls, fn: async () => { calls.push(1); const o = outs.shift(); if (o instanceof Error) throw o; return o; } }; };
          const e504 = new Error('gh api x failed: gh: We couldn\'t respond to your request in time. (HTTP 504)');
          let g = f(e504, 'ok');
          assert.deepEqual([await realIo.retry5xx(g.fn, 0), g.calls.length], ['ok', 2]);
          g = f(e504, e504);
          await assert.rejects(realIo.retry5xx(g.fn, 0), /HTTP 504/);
          assert.equal(g.calls.length, 2, 'once only');
          g = f(new Error('gh api x failed: Not Found (HTTP 404)'), 'ok');
          await assert.rejects(realIo.retry5xx(g.fn, 0), /HTTP 404/);
          assert.equal(g.calls.length, 1, 'a 4xx is not retried');
        }],
        ['labels at poll: a PR with a published review and the agent\'s labels is labelled once; one without labels yet waits for them', async () => {
          const { w, g } = mk({ replies: [answer({ labels: ['bug'] })] });
          const real = w.io.labelPR;
          w.io.labelPR = async () => { throw new Error('gh: HTTP 403'); };
          await quiet(() => S.runOne(K, w.deps));
          assert.deepEqual([g.submits.length, w.pr1().labeled], [1, undefined], 'published, unlabelled');
          w.io.labelPR = real;
          w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h1', myPending: false, mySubmittedAt: T })];
          await S.pollOnce(w.deps);
          assert.deepEqual([w.calls.labelPR, w.pr1().labeled, w.pr1().needsRun], [[[1, 'P2', ['bug']]], ['P2', 'bug'], false], 'the next poll labels it, and starts no run');
          assert.equal(w.pr1().statusDetail, 'published; labelled P2, bug', 'the earlier failure is gone from the detail');
          await S.pollOnce(w.deps);
          assert.equal(w.calls.labelPR.length, 1, 'once');
          // Reviewed before labels existed, and published by Liran: labelled once a rank turn has picked them.
          const old = mk({ entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, priority: 'P1', priorityScale: S.SCALE_ID }) });
          old.w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h1', myPending: false, mySubmittedAt: T })];
          await S.pollOnce(old.w.deps);
          assert.deepEqual([old.w.pr1().published, old.w.calls.labelPR], [true, undefined], 'no labels picked yet: none added');
          old.w.deps.state.prs[K].labels = ['vc', 'go']; // as a rank turn leaves it, picked before go was skipped
          await S.pollOnce(old.w.deps);
          assert.deepEqual(old.w.calls.labelPR, [[1, 'P1', ['vc']]], 'then the poll labels it, without a skipped label');
          const failing = mk({ entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, priority: 'P1', labels: [], publishedAt: T }) });
          failing.w.io.labelPR = async () => { throw new Error('gh: HTTP 403'); };
          failing.w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h1' })];
          const r = await quiet(() => S.pollOnce(failing.w.deps));
          assert.deepEqual(r.errors, ['O/r#1: label failed: gh: HTTP 403'], 'a failure shows in the tab\'s banner');
          const held = mk();
          held.w.deps.config.autoPublish = false;
          await S.runOne(K, held.w.deps);
          held.w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h1', myPending: true, mySubmittedAt: null })];
          await S.pollOnce(held.w.deps);
          assert.equal(held.w.calls.labelPR, undefined, 'a held review is not labelled before it is published');
        }],
        ['agent-approved: a review block\'s verdict is kept with its head, and a published PR the agent would approve still needs Liran', async () => {
          const { w } = mk({ replies: [answer({ agentApproved: true }), block({ body: '', comments: [], agentApproved: false })] });
          await S.runOne(K, w.deps);
          const row = () => S.statusJson(w.deps).prs[0];
          assert.deepEqual([w.pr1().agentApproved, w.pr1().agentApprovedSha, row().status, row().agentApproved, row().needsYou], [true, 'h1', 'published-review', true, true]);
          w.io.listOpenPRs = async () => [mkPr(1, { headSha: 'h2' })];
          w.io.fetchHead = async () => 'h2';
          await S.pollOnce(w.deps);
          assert.deepEqual([row().agentApproved, row().needsYou], [false, false], 'new commits: not until the next run judges them');
          await S.runOne(K, w.deps);
          assert.deepEqual([w.pr1().agentApproved, w.pr1().agentApprovedSha, row().agentApproved], [false, 'h2', false], 'the next run\'s verdict replaces it');
        }],
        ['publish: a review with no PR summary goes out with no body, its replies and comments marked; the disclosure only if GitHub insists', async () => {
          const { w, g } = mk({ replies: [answer({ body: '' })] });
          await S.runOne(K, w.deps);
          assert.equal(g.submits.length, 1);
          assert.deepEqual(g.submits[0].input, { pullRequestReviewId: 'R', event: 'COMMENT' }, 'no body at all, not the disclosure alone');
          assert.ok(g.submits[0].comments.filter(([, b]) => b.startsWith('<sub>🤖')).length >= 2, 'the agent\'s text is still marked');
          const strict = mk({ replies: [answer({ body: '' })] });
          strict.g.needBody = true;
          await S.runOne(K, strict.w.deps);
          assert.deepEqual([strict.g.submits.length, strict.g.submits[0]?.input.body, strict.w.pr1().published], [1, L.DISCLOSURE, true], 'refused without one: sent with the disclosure');
        }],
        ['publish: a run with nothing to publish keeps the PR published (#968), and a pending-review row always says why', async () => {
          const { w, g } = mk({ replies: [answer(), block({ body: '', comments: [] })] });
          await S.runOne(K, w.deps);
          assert.equal(g.submits.length, 1);
          await S.handle(w.deps, 'POST', '/run', { key: K });
          await S.settled();
          const row = () => S.statusJson(w.deps).prs[0];
          assert.deepEqual([w.calls.runAgent.length, g.submits.length, w.pr1().published, row().status], [2, 1, true, 'published-review'],
            'a re-run that left nothing to publish does not drop it back to pending-review');
          const why = (over) => { Object.assign(w.deps.state.prs[K], { statusDetail: '', published: false, ...over }); return row().statusDetail; };
          fs.writeFileSync(path.join(w.record, 'posted.json'), JSON.stringify({ id: 'R', body: '', comments: [cm('c9', 'a point')] }));
          assert.equal(why({}), 'not published: press Publish', 'something waits in the draft');
          fs.rmSync(path.join(w.record, 'posted.json'));
          assert.equal(why({ myPending: false, mySubmitted: false }), 'nothing to publish: the review left no comments', 'no draft and no summary: nothing waits (#998)');
          assert.equal(row().publishable, false, 'so nothing to press');
          assert.equal(why({ myPending: true }), 'a draft of yours is open on GitHub');
          fs.writeFileSync(path.join(w.record, 'summary.md'), 'Please split it.');
          assert.equal(why({ myPending: false, mySubmitted: false }), 'nothing published yet: no review of yours on GitHub');
          assert.equal(why({ myPending: false, mySubmitted: true }), 'not published yet: the next poll checks GitHub');
          assert.equal(why({ statusDetail: 'held: read-only review, press Publish' }), 'held: read-only review, press Publish', 'a detail that says why stands');
          assert.equal(why({ published: true }), '', 'a published row needs none');
        }],
        ['labelPR: keeps a priority label the PR has, adds the missing ones in one call, creates a missing priority label, and never removes one', async () => {
          const fake = (labels, failCreate) => {
            const calls = [];
            const gh = async (args) => {
              calls.push(args);
              if (args[1] === 'repos/O/r/issues/7/labels') return JSON.stringify(labels);
              if (args.includes('repos/O/r/labels') && failCreate) throw new Error(`gh api failed: ${failCreate}`);
              return '{}';
            };
            return { calls, gh };
          };
          let f = fake(['Bug', 'p1']);
          assert.deepEqual(await realIo.labelPR('O/r', 7, 'P3', ['bug', 'P0'], f.gh), { added: [], kept: 'p1' });
          assert.equal(f.calls.length, 1, 'no write when it has them all; another priority from the agent is never added');
          f = fake(['bug', 'P1']);
          assert.deepEqual(await realIo.labelPR('O/r', 7, 'P3', ['bug', 'vc'], f.gh), { added: ['vc'], kept: 'P1' });
          assert.deepEqual(f.calls.slice(1), [['api', '-X', 'POST', 'repos/O/r/issues/7/labels', '-f', 'labels[]=vc']], 'no label is created for one it does not add');
          f = fake(['docs']);
          assert.deepEqual(await realIo.labelPR('O/r', 7, 'P0', ['bug'], f.gh), { added: ['P0', 'bug'], kept: null });
          assert.deepEqual(f.calls.slice(1), [
            ['api', '-X', 'POST', 'repos/O/r/labels', '-f', 'name=P0', '-f', 'color=da3633', '-f', `description=${L.PRIORITY_LABELS.P0.description}`],
            ['api', '-X', 'POST', 'repos/O/r/issues/7/labels', '-f', 'labels[]=P0', '-f', 'labels[]=bug']]);
          f = fake([], 'gh: Validation Failed (HTTP 422)'); // what gh really prints for a label that exists
          assert.deepEqual(await realIo.labelPR('O/r', 7, 'P2', [], f.gh), { added: ['P2'], kept: null }, 'the label exists: it is just added');
          f = fake([], 'HTTP 403');
          await assert.rejects(realIo.labelPR('O/r', 7, 'P2', [], f.gh), /403/);
          assert.equal(f.calls.length, 2, 'and nothing after a real failure');
          f = fake([]);
          assert.deepEqual(await realIo.labelPR('O/r', 7, null, ['bug'], f.gh), { added: ['bug'], kept: null }, 'no priority: the agent\'s labels still go on');
          for (const [p, d] of Object.entries(L.PRIORITY_LABELS)) assert.ok(d.description.length <= 100 && /^[0-9a-f]{6}$/.test(d.color), `${p} fits GitHub's limits`);
        }],
        ['publish: the secret scan covers the review body and the comments as they are now', async () => {
          const { w, g } = mk({ body: 'his note: cloudcli-key-123456' });
          await S.runOne(K, w.deps);
          assert.deepEqual([g.submits.length, w.pr1().status, w.pr1().statusDetail], [0, 'reviewed', 'publish failed: secret in review (value of apiKey)']);
          assert.deepEqual(g.sent.filter(([n]) => n === 'UpdatePullRequestReviewComment').map(([, i]) => i.pullRequestReviewCommentId), ['c1', 'c2'], 'the write\'s marks only: the publish sent nothing');
          assert.ok(!JSON.stringify(w.state()).includes('cloudcli-key-123456'));
          g.live.body = '';
          g.live.comments[2].body = 'his, with gho_faketoken_123456'; // Liran's edit after the run
          assert.equal((await publishRpc(w)).error, 'publish failed: secret in review (value of gh token)');
          assert.equal(g.submits.length, 0);
        }],
        ['publish: an existing draft is not published when the plugin loads, polls or ranks', async () => {
          const { w, g } = mk({ entries: entry({ status: 'reviewed', needsRun: false, lastReviewedSha: 'h1', lastEventAt: 0, lastRunAt: T - 10 * min,
            sessionId: 's1', briefed: true, promptId: PROMPT_ID, ...PRIO }) });
          w.io.sessionRows = async () => [{ session_id: 's1', project_path: w.wt, created_at: '2026-12-06 01:00:00' }];
          w.io.listOpenPRs = async () => [mkPr(1, { myPending: true })];
          await S.handle(w.deps, 'POST', '/poll');
          await S.settled();
          assert.deepEqual([g.sent, w.calls.publishReview, w.pr1().status], [[], undefined, 'reviewed'], 'nothing is written or submitted');
          assert.equal(S.statusJson(w.deps).prs[0].status, 'pending-review');
        }],
        ['publish: POST /publish is refused while busy, queued, ended or skipped, for an unknown PR, and under a --once', async () => {
          const { w, g } = mk({ entries: entry({ status: 'reviewed', needsRun: false }) });
          S.statusJson(w.deps); // loads the state
          for (const [over, re] of [[{ status: 'running' }, /is running/], [{ status: 'merged' }, /is merged/], [{ status: 'closed' }, /is closed/],
            [{ manual: true }, /is queued/], [{ status: 'skipped' }, /is skipped/], [{ ended: { moved: {} } }, /is reviewed/]]) {
            const prev = { ...w.deps.state.prs[K] };
            Object.assign(w.deps.state.prs[K], over);
            assert.match((await publishRpc(w)).error, re, JSON.stringify(over));
            w.deps.state.prs[K] = prev;
          }
          assert.match((await S.handle(w.deps, 'POST', '/publish', { key: 'O/r#9' })).error, /not a watched PR/);
          fs.writeFileSync(path.join(w.tmp, 'run.lock'), String(process.ppid));
          assert.match((await publishRpc(w)).error, /--once/);
          fs.rmSync(path.join(w.tmp, 'run.lock'));
          assert.equal(g.sent.length, 0, 'nothing reached GitHub');
          assert.deepEqual([w.pr1().status, w.pr1().statusDetail ?? ''], ['reviewed', ''], 'and the entry is as it was');
        }],
      ];
    })(),
    ['one process reviews at a time: a live owner keeps the lock, a dead one frees it', () => {
      const lock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prr-lock-')), 'run.lock');
      assert.equal(S.takeLock(lock), true, 'free');
      assert.equal(S.takeLock(lock), true, 'its own');
      fs.writeFileSync(lock, String(process.ppid));
      assert.equal(S.takeLock(lock), false, 'held by a live process');
      fs.writeFileSync(lock, '2147483646');
      assert.equal(S.takeLock(lock), true, 'a dead pid frees it');
      assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
    }],
  ];
  for (const [name, fn] of serverTests) {
    try {
      await fn();
      console.log('ok', name);
    } catch (e) {
      failures++;
      console.log('not ok', name, '—', e.message);
    }
  }
  for (const t of tmps) fs.rmSync(t, { recursive: true, force: true });
}

if (failures) {
  console.log(`${failures} test(s) failed`);
  process.exit(1);
}

// Read-only: nothing here calls applyPlan or any other write.
if (process.argv.includes('--live')) {
  const io = await import('./io.mjs');
  const repo = 'Chaguar/committer';
  const live = [
    ['live: me', async () => assert.equal(await io.me(), 'liran-funaro')],
    ['live: PRs, drafts, threads, diff anchors', async () => {
      const prs = await io.listOpenPRs(repo, 'liran-funaro');
      assert.ok(prs.length > 0);
      for (const p of prs) {
        assert.match(p.headSha, /^[0-9a-f]{40}$/);
        assert.equal(typeof p.association, 'string');
        assert.ok(typeof p.body === 'string' && Array.isArray(p.labels));
      }
      const first = prs[0];
      const d = await io.pendingReview(repo, first.number, 'liran-funaro');
      if (d) {
        assert.equal(typeof d.id, 'string');
        assert.equal(typeof d.body, 'string');
        for (const c of d.comments) for (const k of ['id', 'threadId', 'path', 'line', 'side', 'startLine', 'startSide', 'originalLine', 'subjectType', 'body']) assert.ok(k in c, k);
        for (const c of d.comments) assert.ok(['LINE', 'FILE'].includes(c.subjectType), c.subjectType);
      }
      assert.ok((await io.threadIds(repo, first.number)) instanceof Set);
      assert.match(await io.discussion(repo, first.number, 0), /^# Discussion/);
      assert.ok((await io.listEvents(repo, first.number)).every((e) => e.author && typeof e.authorType === 'string' && Number.isFinite(e.at)));
      await io.latestSubmittedReviewSha(repo, first.number, 'liran-funaro');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-check-'));
      try {
        const clone = path.join(tmp, 'clone');
        await io.run('git', ['clone', '--quiet', '--bare', '--filter=blob:none', `https://github.com/${repo}.git`, clone]);
        const head = await io.fetchHead(clone, repo, first.number, first.baseRef);
        assert.match(head, /^[0-9a-f]{40}$/);
        assert.equal(await io.reachable(clone, `refs/pr-review/${first.number}-base`), true);
        assert.equal(await io.reachable(clone, head), true);
        assert.equal(await io.reachable(clone, '0'.repeat(40)), false);
        const base = await io.mergeBase(clone, head, 'HEAD');
        assert.match(base, /^[0-9a-f]{40}$/);
        const patch = await io.diff(clone, base, head);
        assert.ok(L.diffAnchors(patch) instanceof Map);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }],
    ['live: reviewDecision, myPending and mySubmittedAt for open PRs (read-only GraphQL)', async () => {
      const d = await io.reviewDecisions(repo, 'liran-funaro');
      const prs = await io.listOpenPRs(repo, 'liran-funaro');
      assert.ok(prs.length > 0 && prs.every((p) => d.has(p.number)), 'every open PR has a reviewDecision entry');
      for (const v of d.values()) {
        assert.ok([null, 'APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(v.decision), String(v.decision));
        assert.ok(['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNKNOWN', 'UNSTABLE'].includes(v.mergeState), String(v.mergeState));
        assert.equal(typeof v.myPending, 'boolean');
        assert.ok(v.mySubmittedAt === null || Number.isFinite(v.mySubmittedAt), String(v.mySubmittedAt));
      }
      assert.ok(prs.every((p) => p.approved === (d.get(p.number).decision === 'APPROVED')), 'listOpenPRs joins it as approved');
      console.log(`  ${prs.filter((p) => p.approved).length} approved`);
      assert.ok(prs.every((p) => p.myPending === d.get(p.number).myPending && p.mySubmittedAt === d.get(p.number).mySubmittedAt),
        'and as myPending and mySubmittedAt');
      // The pending-review lookup agrees with the draft the plugin reads.
      const first = prs[0];
      assert.equal(first.myPending, !!(await io.pendingReview(repo, first.number, 'liran-funaro')), 'myPending matches pendingReview');
      console.log(`  ${prs.filter((p) => p.myPending).length} with a pending review, ${prs.filter((p) => p.mySubmittedAt).length} with a submitted one, of ${prs.length}`);
    }],
    ['live: the publish mutations take the inputs publishReview sends (schema introspection, read-only)', async () => {
      const fields = async (t) => (await io.ghJson(['api', 'graphql', '-f', `query={__type(name:"${t}"){inputFields{name} enumValues{name}}}`])).data.__type;
      const submit = (await fields('SubmitPullRequestReviewInput')).inputFields.map((f) => f.name);
      for (const f of ['pullRequestReviewId', 'event', 'body']) assert.ok(submit.includes(f), `SubmitPullRequestReviewInput.${f}`);
      assert.ok((await fields('PullRequestReviewEvent')).enumValues.some((v) => v.name === 'COMMENT'), 'PullRequestReviewEvent.COMMENT');
      const update = (await fields('UpdatePullRequestReviewCommentInput')).inputFields.map((f) => f.name);
      for (const f of ['pullRequestReviewCommentId', 'body']) assert.ok(update.includes(f), `UpdatePullRequestReviewCommentInput.${f}`);
    }],
    ['live: session rows', async () => {
      const rows = await io.sessionRows();
      assert.ok(rows.some((r) => /PR/.test(r.custom_name ?? '')));
      assert.ok(rows.every((r) => 'jsonl_path' in r && 'created_at' in r));
      const withFile = rows.find((r) => r.jsonl_path && fs.existsSync(r.jsonl_path));
      if (withFile) assert.ok(['string', 'object'].includes(typeof L.lastAssistantText(io.readText(withFile.jsonl_path, ''), 0)), 'a transcript parses');
    }],
    ['live: files', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-check-'));
      try {
        const f = path.join(tmp, 'a', 's.json');
        assert.deepEqual(io.readJson(f, { x: 1 }), { x: 1 });
        io.writeJsonAtomic(f, { y: 2 });
        assert.deepEqual(io.readJson(f, null), { y: 2 });
        assert.equal(io.readText(path.join(tmp, 'none'), 'fb'), 'fb');
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }],
  ];
  for (const [name, fn] of live) {
    await fn();
    console.log('ok', name);
  }
}
