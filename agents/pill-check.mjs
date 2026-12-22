// Checks the browser half of the agent map: where the pill goes, what it says,
// and how the map splits agents, active jobs and recently finished ones.
//
//   node agents/pill-check.mjs <jsdom package dir>
//
// jsdom is not a kit dependency; any checkout that has it will do (the
// claudecodeui clone's node_modules/jsdom does). The script runs in a page
// shaped like the composer, against a stubbed /api/kit/agents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const dir = process.argv[2];
assert.ok(dir && fs.existsSync(dir), 'pass the jsdom package directory');
const { JSDOM } = createRequire(path.join(dir, 'package.json'))(dir);
const script = fs.readFileSync(path.join(import.meta.dirname, 'ide-agents.js'), 'utf8');

const now = Date.parse('2026-11-20T12:00:00Z');
const min = 60 * 1000;
const busy = {
  now,
  main: { model: 'claude-main', contextTokens: 120000, running: true },
  hold: { since: now - min, until: now + 24 * min },
  agents: [
    { id: 'done', parentId: 'main', name: 'Finished agent', status: 'completed', startedAt: now - 9 * min, endedAt: now - 8 * min, toolCalls: 3 },
    { id: 'bad', parentId: 'main', name: 'Failed agent', status: 'failed', startedAt: now - 7 * min, endedAt: now - 6 * min, toolCalls: 1 },
    { id: 'work', parentId: 'main', name: 'Working agent', status: 'running', startedAt: now - 2 * min, toolCalls: 5, stoppable: true },
    { id: 'kid', parentId: 'work', name: 'Nested agent', status: 'running', startedAt: now - min, toolCalls: 2 },
  ],
  tasks: [
    { id: 'old', name: 'Old build', type: 'shell', status: 'completed', startedAt: now - 40 * min, endedAt: now - 30 * min },
    { id: 'fresh', name: 'Fresh build', type: 'shell', status: 'completed', startedAt: now - 6 * min, endedAt: now - 5 * min },
    { id: 'live', name: 'npm run watch', type: 'monitor', status: 'running', startedAt: now - 3 * min, stoppable: true, expiresAt: now + 12 * min },
  ],
};

const dom = new JSDOM(`<!doctype html><body><div id="root">
<div class="chat-messages-pane relative"><div class="pointer-events-none sticky right-4 top-3">
  <div class="pointer-events-auto min-w-0"><div id="strip" role="status" aria-label="Background tasks">chips</div></div>
  <div class="pointer-events-auto"><button id="export">Export</button></div>
</div></div>
<div class="chat-composer-shell"><div class="row">
  <button id="other" type="button"><svg></svg></button>
  <button id="tokens" type="button"><span class="hidden h-5 w-5 bg-primary/10 text-primary"><svg></svg></span><span>12k</span></button>
  <button id="clear" type="button">clear</button>
</div></div></div></body>`, { url: 'http://localhost/session/s1', runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
window.localStorage.setItem('auth-token', 't');
let map = busy;
const posts = [];
let stopStatus = 200;
window.fetch = async (url, options = {}) => {
  if (options.method === 'POST') {
    posts.push(String(url));
    return { ok: stopStatus === 200, status: stopStatus, json: async () => ({ stopped: stopStatus === 200 }) };
  }
  return { ok: true, json: async () => (String(url).endsWith('/api/kit/agents/s1') ? map : { activity: [], activityCount: 0 }) };
};
window.eval(script);
const settle = () => new Promise((r) => setTimeout(r, 30));
await settle();

assert.equal(window.getComputedStyle(document.getElementById('strip')).display, 'none', "upstream's purple strip is gone");
assert.notEqual(window.getComputedStyle(document.getElementById('export')).display, 'none', 'the export menu beside it stays');
const pill = document.querySelector('.kit-ag-pill');
assert.ok(pill, 'the pill is drawn');
assert.equal(pill.previousElementSibling?.id, 'tokens', 'beside the token-count pill');
assert.equal(pill.textContent, '2 agents · 1 job · 24m left', 'while work runs, it counts what runs, and how long the process is held');
assert.match(pill.title, /held open until .*let go/, 'and says what happens then');
assert.ok(pill.querySelector('.kit-ag-dot.run'), 'and its dot is green');

pill.click();
await settle();
const panel = document.querySelector('.kit-ag-panel');
const sections = [...panel.querySelectorAll('.kit-ag-sec')].map((e) => e.textContent);
assert.deepEqual(sections, ['Agents', 'Active jobs · 1', 'Recently finished · 1'], 'agents first, then active, then recent');
const names = [...panel.querySelectorAll('.kit-ag-name')].map((e) => e.textContent);
assert.deepEqual(names, ['Main session', 'Working agent', 'Nested agent', 'Failed agent', 'Finished agent', 'npm run watch', 'Fresh build'],
  'working agents first with their children, then failed, then finished; a job 30 minutes old has left');

assert.match(panel.querySelector('.kit-ag-hold')?.textContent ?? '', /^Held open for background work · 24m left, until /,
  'the panel says how long the process is held');
assert.ok([...panel.querySelectorAll('.kit-ag-row')].some((r) => r.textContent.includes('npm run watch') && r.textContent.includes('ends in 12m')),
  "a monitor's row says when it expires");
const stops = [...panel.querySelectorAll('.kit-ag-stop')];
assert.equal(stops.length, 2, 'a ✕ on the working agent and the running job, and nothing else');
stops[1].click();
await settle();
assert.deepEqual(posts, ['/api/kit/agents/s1/tasks/live/stop'], 'the ✕ asks the server to stop that job');
assert.ok(document.querySelector('.kit-ag-panel'), 'and the click does not open or close anything else');
stopStatus = 409;
document.querySelector('.kit-ag-panel .kit-ag-stop').click();
await settle();
assert.equal(posts.at(-1), '/api/kit/agents/s1/agents/work/stop');
assert.equal(document.querySelector('.kit-ag-note'), null, 'a 409 (no longer running) is not reported as a failure');

let reached = false;
document.addEventListener('keydown', () => { reached = true; });
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
assert.equal(document.querySelector('.kit-ag-panel'), null, 'Escape closes the map');
assert.equal(reached, false, 'and goes no further, where it would stop the turn');

// The composer row re-renders and loses the pill: it comes back beside the tokens.
pill.remove();
await settle();
assert.equal(document.querySelector('.kit-ag-pill')?.previousElementSibling?.id, 'tokens', 'put back after a re-render');

// Idle: nothing runs, so the pill says how many agents the session had.
map = { ...busy, hold: null, main: { ...busy.main, running: false },
  agents: busy.agents.map((a) => ({ ...a, status: a.status === 'running' ? 'completed' : a.status, endedAt: a.endedAt ?? now })),
  tasks: busy.tasks.filter((t) => t.status !== 'running') };
await window.eval('new Promise((r) => setTimeout(r, 3100))');
const idle = document.querySelector('.kit-ag-pill');
assert.equal(idle.textContent, '4 agents');
assert.ok(idle.querySelector('.kit-ag-dot.fail'), 'idle with a failed agent: red');

// No hold (the turn is still going), but a monitor with a deadline: the pill says when it ends.
map = { ...busy, hold: null, agents: [] };
await window.eval('new Promise((r) => setTimeout(r, 3100))');
assert.equal(document.querySelector('.kit-ag-pill').textContent, '1 job · ends in 12m');

// Switching sessions. React re-renders on navigation, which is when the switch is
// noticed: the last session's pill goes at once, not at the next poll.
const other = { ...busy, hold: null, agents: [busy.agents[0]], tasks: [] };
const later = () => { let open; const p = new Promise((r) => { open = r; }); return [p, open]; };
const reply = (m) => ({ ok: true, json: async () => m });
const navigate = async (to) => { window.history.pushState({}, '', to); document.body.append(document.createElement('i')); await settle(); };
let [s2ready, s2go] = later();
window.fetch = async (url) => (String(url).endsWith('/s2') ? (await s2ready, reply(other)) : reply(map));
await navigate('/session/s2');
assert.equal(document.querySelector('.kit-ag-pill').style.display, 'none', "the last session's pill is gone before the new map arrives");
s2go();
await settle();
assert.equal(document.querySelector('.kit-ag-pill').textContent, '1 agent', "then the new session's pill");

// An answer that arrives for a session already left behind is dropped.
const [s1ready, s1go] = later();
window.fetch = async (url) => (String(url).endsWith('/s1') ? (await s1ready, reply(busy)) : reply(other));
await navigate('/session/s1'); // its poll is still out ...
await navigate('/session/s2'); // ... when this one is answered
s1go();
await settle();
assert.equal(document.querySelector('.kit-ag-pill').textContent, '1 agent', 'a late answer for another session is dropped');

// A failed poll (a restart, a transcript not indexed yet) keeps what was last read.
window.fetch = async () => { throw new Error('connection refused'); };
await window.eval('new Promise((r) => setTimeout(r, 3100))');
assert.equal(document.querySelector('.kit-ag-pill').textContent, '1 agent', 'a failed poll does not take the pill away');

// The steer card while the turn is blocked in a foreground call: it says what it
// waits for, and Interrupt and send asks the server to cut the call short.
const card = (status) => `<div class="settings-content-enter mx-auto mb-2 chat-content-width rounded-xl rounded-t-none border border-primary/30 bg-primary/[0.06] px-3 py-2"><div class="flex items-start gap-2.5"><span></span><div class="min-w-0 flex-1"><div class="flex items-center gap-1.5"><span>Steering</span><span class="normal-case" role="status">· ${status}</span></div><p>do X instead</p></div></div></div>`;
document.body.insertAdjacentHTML('beforeend', card('Claude reads it at its next tool call') + card('Sending…'));
const blockedMap = { ...other, now, main: { ...other.main, running: true, interruptible: true, waitingOn: { name: 'Bash', label: 'Wait for CI', since: now - (5 * 60 + 40) * 1000 } } };
let current = blockedMap;
const interrupts = [];
window.fetch = async (url, options = {}) => {
  if (options.method === 'POST') { interrupts.push(String(url)); return { ok: true, json: async () => ({ interrupted: true }) }; }
  return reply(current);
};
await window.eval('new Promise((r) => setTimeout(r, 3100))');
const [waitCard, sendingCard] = [...document.querySelectorAll('span[role="status"]')].filter((e) => e.closest('[class*="rounded-t-none"]'));
assert.equal(window.getComputedStyle(waitCard).display, 'none', "upstream's 'next tool call' line is hidden while a call blocks");
assert.equal(waitCard.parentElement.querySelector('.kit-steer-why')?.textContent, '· waiting for Bash to finish · running 5m 40s',
  'the card says what the steer waits for, and for how long');
const intButton = waitCard.parentElement.parentElement.querySelector('.kit-steer-int');
assert.equal(intButton?.textContent, 'Interrupt and send');
assert.equal(sendingCard.parentElement.parentElement.querySelector('.kit-steer-int'), null, 'a steer still being sent gets nothing');
intButton.click();
await settle();
assert.deepEqual(interrupts, ['/api/kit/agents/s2/interrupt'], 'the button asks the server to interrupt this session');
current = { ...blockedMap, main: { ...blockedMap.main, waitingOn: null } };
await window.eval('new Promise((r) => setTimeout(r, 3100))');
assert.equal(intButton.textContent, 'Interrupting…', 'the steer runs in the same process: its card is not offered twice');
// The steer is read and its card goes; a new steer to a turn that runs but is in no call.
for (const c of document.querySelectorAll('[class*="rounded-t-none"]')) c.remove();
await settle();
document.body.insertAdjacentHTML('beforeend', card('Claude reads it at its next tool call'));
await settle();
const freeCard = document.querySelector('[class*="rounded-t-none"] span[role="status"]');
assert.equal(document.querySelector('.kit-steer-int')?.textContent, 'Interrupt and send',
  'a turn in no call still runs: the steer can still be sent now');
assert.equal(document.querySelector('.kit-steer-why'), null, 'but there is no line about a call');
assert.notEqual(window.getComputedStyle(freeCard).display, 'none', "and upstream's own line stays");
current = { ...blockedMap, main: { ...blockedMap.main, running: false, interruptible: false, waitingOn: null } };
await window.eval('new Promise((r) => setTimeout(r, 3100))');
assert.equal(document.querySelector('.kit-steer-int'), null, 'once the turn ends, the button goes');
for (const c of document.querySelectorAll('[class*="rounded-t-none"]')) c.remove();

// The queued card while the process is held for background work: upstream sends
// it only when that work ends, so Send now asks the server to send it at once.
const queuedCard = `<div class="settings-content-enter mx-auto mb-2 chat-content-width rounded-xl rounded-t-none border border-dashed border-primary/25 bg-primary/[0.04] px-3 py-2"><div class="flex items-start gap-2.5"><span></span><div class="min-w-0 flex-1"><div class="flex items-center gap-1.5"><span>Queued</span><span class="normal-case">· Will send when this finishes</span></div><p>do Y next</p></div><div class="flex shrink-0 items-center gap-0.5"><button>edit</button><button>delete</button></div></div></div>`;
document.body.insertAdjacentHTML('beforeend', queuedCard);
current = { ...blockedMap, hold: { since: now - 60_000, until: now + 600_000 }, main: { ...blockedMap.main, running: true, interruptible: false, waitingOn: null } };
const sends = [];
window.fetch = async (url, options = {}) => {
  if (options.method === 'POST') { sends.push(String(url)); return { ok: true, status: 202, json: async () => ({ sent: true }) }; }
  return reply(current);
};
await window.eval('new Promise((r) => setTimeout(r, 3100))');
const sendNow = document.querySelector('.kit-queue-send');
assert.equal(sendNow?.textContent, 'Send now', 'a message queued behind background work can be sent now');
assert.match(sendNow.title, /background jobs keep running/i, 'and it says the work is not stopped');
sendNow.click();
await settle();
assert.deepEqual(sends, ['/api/kit/agents/s2/send-queued'], 'the button asks the server to send this session\'s queued message');
assert.equal(sendNow.textContent, 'Sending…', 'and says so until the card goes');
// A queued message with files cannot go into the held process: only a new run
// carries files, and it stops the work. So the card says so, and asks for that.
for (const c of document.querySelectorAll('[class*="rounded-t-none"]')) c.remove();
await window.eval('new Promise((r) => setTimeout(r, 3100))'); // the sent card is gone
document.body.insertAdjacentHTML('beforeend', queuedCard.replace('<p>do Y next</p>', '<p>do Y next</p><p class="mt-0.5 text-xs">2 files attached</p>'));
await window.eval('new Promise((r) => setTimeout(r, 3100))');
const withFiles = document.querySelector('.kit-queue-send');
assert.equal(withFiles?.textContent, 'Send now · stops the background work', 'a message with files says the send stops the work');
assert.match(withFiles.title, /stops/i, 'and its title says so too');
withFiles.click();
await settle();
assert.deepEqual(sends.at(-1), '/api/kit/agents/s2/send-queued?stop=1', 'and it asks for the stopping send explicitly');
current = { ...current, hold: null, main: { ...current.main, running: true, interruptible: true } };
await window.eval('new Promise((r) => setTimeout(r, 3100))');
assert.equal(document.querySelector('.kit-queue-send'), null, 'a queue behind a running turn goes on its own when the turn ends: no button');
for (const c of document.querySelectorAll('[class*="rounded-t-none"]')) c.remove();

// The folder chip: where the next turn runs, and a way to change it.
let cwdInfo = { folder: '/r-wt', exists: true, pending: false,
  worktrees: [{ path: '/r', branch: 'trunk', label: 'main' }, { path: '/r-wt', branch: 'feat', label: 'r-wt' }] };
const puts = [];
let putReply = (folder) => ({ status: 200, body: { folder, pending: false, sameRepo: true } });
window.fetch = async (url, options = {}) => {
  url = String(url);
  if (url.endsWith('/cwd') && options.method === 'PUT') {
    const { folder } = JSON.parse(options.body);
    puts.push(folder);
    const { status, body } = putReply(folder);
    return { ok: status === 200, status, json: async () => body };
  }
  if (url.endsWith('/cwd')) return reply(cwdInfo);
  return reply(current);
};
// The chat header, as upstream draws it: the title, and the checkout's name under it.
document.body.insertAdjacentHTML('afterbegin', '<div class="scrollbar-hide flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">'
  + '<div class="min-w-0 flex-1"><div class="min-w-0"><h2 class="cursor-text truncate text-sm font-semibold leading-tight text-foreground">A session</h2>'
  + '<div id="sub" class="truncate text-[11px] leading-tight text-muted-foreground">r-wt</div></div></div></div>');
const sub = document.getElementById('sub');
assert.equal(window.getComputedStyle(sub).display, 'none', "the checkout line is gone from the start, so the header does not jump when the chip loads");
assert.equal(window.getComputedStyle(sub.parentElement).display, 'flex', 'and the title block is already the row the chip joins');
const chip = () => document.querySelector('.kit-cwd');
const chipNow = () => chip()?.querySelector('.kit-cwd-now');
await navigate('/session/s3');
assert.equal(chipNow()?.textContent, 'r-wt · feat', 'the chip names the folder and its branch');
assert.equal(chipNow().title, '/r-wt', 'and gives the full path on hover');
assert.equal(chip().previousElementSibling, sub, 'in the header, under the title, where the checkout line was');
assert.equal(window.getComputedStyle(sub).display, 'none', 'which it replaces: the same name, and the branch besides');
assert.equal(document.querySelector('.chat-composer-shell .kit-cwd'), null, 'and no longer in the composer');
assert.equal(document.querySelectorAll('.kit-ag-pill').length, 1, 'the chip is not mistaken for the pill');
chipNow().click();
await settle();
assert.deepEqual([...document.querySelectorAll('.kit-cwd-list button')].map((b) => b.dataset.path), ['/r', '/r-wt'],
  "it lists the repository's worktrees, main first");
const menu = document.querySelector('.kit-cwd-menu');
assert.equal(menu?.parentElement, document.body,
  "the list lives on the page, like the agents panel: the composer's blurred, overflow-hidden box would place and clip it");
assert.equal(window.getComputedStyle(menu).position, 'fixed');
assert.match(menu.style.top, /^\d+px$/, 'below the chip, which sits at the top of the page');
document.querySelector('.kit-cwd-path').click();
await settle();
assert.equal(chip().open, true, 'a click in the list is not a click outside it');
document.querySelector('.kit-cwd-list button[data-path="/r"]').click();
await settle();
assert.deepEqual(puts, ['/r'], 'a worktree click moves the session there');
assert.equal(chipNow().textContent, 'r · trunk', 'and the chip says so');
assert.equal(chip().open, false, 'the list closes on a pick');
assert.equal(document.querySelector('.kit-cwd-menu'), null, 'and leaves the page');
chipNow().click();
await settle();
const focused = document.querySelector('.kit-cwd-list button[data-path="/r-wt"]');
focused.focus();
await window.eval('new Promise((r) => setTimeout(r, 3100))');
assert.equal(document.activeElement, focused, 'a poll does not rebuild the list under the keyboard');
chipNow().click();
await settle();

putReply = (folder) => ({ status: 200, body: { folder, pending: true, sameRepo: true } });
cwdInfo = { ...cwdInfo, folder: '/r-wt', pending: true };
chipNow().click();
await settle();
document.querySelector('.kit-cwd-list button[data-path="/r-wt"]').click();
await settle();
assert.equal(chip().querySelector('.kit-cwd-pending')?.textContent, 'after the current process',
  'a live process keeps its folder until it ends, and the chip says so');
cwdInfo = { ...cwdInfo, pending: false };
await window.eval('new Promise((r) => setTimeout(r, 3100))');
assert.equal(chip().querySelector('.kit-cwd-pending'), null, 'the chip re-reads while pending, and clears when the server says so');

const typeAndEnter = async (value) => {
  chipNow().click();
  await settle();
  const input = document.querySelector('input.kit-cwd-path');
  input.value = value;
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle();
};
putReply = () => ({ status: 400, body: { error: 'not an existing folder: /nope' } });
await typeAndEnter('/nope');
assert.match(chipNow().title, /not an existing folder: \/nope/, 'a refused folder says why');

putReply = (folder) => ({ status: 200, body: { folder, held: false, sameRepo: false } });
const jsdomErrors = [];
const consoleError = console.error;
console.error = (...args) => jsdomErrors.push(args.map(String).join(' '));
await typeAndEnter('/tmp/x');
console.error = consoleError;
assert.equal(puts.at(-1), '/tmp/x', 'a typed folder moves the session there');
assert.ok(jsdomErrors.some((e) => /navigation/i.test(e)), 'another repository: the page reloads, filing the row under it');

cwdInfo = { ...cwdInfo, folder: '/gone', exists: false };
await navigate('/session/s4');
assert.ok(chip()?.classList.contains('kit-cwd-missing'), 'a folder that no longer exists is marked');
assert.equal(chipNow().textContent, 'gone');
await navigate('/');
assert.equal(chip(), null, 'no session, no chip');

// The view tabs: icons only while the labels don't fit (jsdom has no layout, so the widths are faked).
document.body.insertAdjacentHTML('beforeend', `<div class="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
  <div id="title-side" class="flex min-w-0 items-center gap-2 sm:max-w-[min(34%,24rem)] sm:flex-[1_1_18rem]"><h2>title</h2></div>
  <div id="tab-side" class="-mx-3 min-w-0 sm:mx-0 sm:flex-1"><div class="relative ml-auto w-fit max-w-full">
  <div class="scrollbar-hide max-w-full overflow-x-auto"><div role="tablist">
  <button role="tab" aria-selected="true"><svg></svg><span class="inline max-w-28 truncate">Chat</span></button>
  <button role="tab" aria-selected="false"><svg></svg><span class="hidden truncate lg:inline">Review PRs</span></button></div></div></div></div></div>`);
// Side by side, the tabs take the width they need and the title gives way down to a floor.
const wide = [...document.styleSheets].flatMap((s) => [...s.cssRules]).find((r) => r.media?.mediaText.includes('640px'));
assert.ok(wide, 'the header rules apply only side by side (640px up)');
const ruleOf = (id) => [...wide.cssRules].find((r) => document.getElementById(id).matches(r.selectorText))?.style;
assert.equal(ruleOf('title-side')?.getPropertyValue('min-width'), '12rem', 'the title gives way to the tabs down to 12rem');
assert.equal(ruleOf('title-side')?.getPropertyValue('max-width'), 'none', 'the title is not held to a third of the header');
assert.match(ruleOf('tab-side')?.cssText ?? '', /flex: 0 1 auto/, 'the tabs take the width their labels need');
const tabs = document.querySelector('[role="tablist"]');
let room = 300;
Object.defineProperty(tabs.parentElement, 'clientWidth', { get: () => room });
Object.defineProperty(tabs.parentElement, 'scrollWidth', { get: () => (tabs.classList.contains('kit-tabs-icons') ? 200 : 400) });
await settle();
const label = (i) => window.getComputedStyle(tabs.querySelectorAll('span.truncate')[i]).display;
assert.equal(label(1), 'none', 'labels that do not fit: an inactive tab shows its icon only');
assert.notEqual(label(0), 'none', 'the active tab keeps its label');
room = 500;
window.dispatchEvent(new window.Event('resize'));
assert.ok(!tabs.classList.contains('kit-tabs-icons'), 'room for every label: the labels come back');
console.log('agent pill: all checks passed');
// The script polls forever, as a page does: end here rather than tear the page down under it.
process.exit(0);
