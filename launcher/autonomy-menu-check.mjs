// Checks patch 2 (32): the autonomy toggle lives in a session's options menu, and the row's
// clock shows only while the session is armed.
//
//   node launcher/autonomy-menu-check.mjs <patched ide-*.js>
//
// Lifts the chip's draw, the menu's label and the toggle out of the served bundle, plus the
// desktop menu item and the mobile sheet's button, and runs them on stubs.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const bundle = process.argv[2];
assert.ok(bundle && fs.existsSync(bundle), 'pass the patched ide-*.js');
const src = fs.readFileSync(bundle, 'utf8');

const fn = (name) => {
  const m = src.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\}\\n`));
  assert.ok(m, `${name} is in the bundle`);
  return m[0];
};

// The row's clock: drawn while armed, gone otherwise.
const win = { __kitAut: {} };
const draw = new Function('window', `${fn('kitAutDraw')};return kitAutDraw`)(win);
const chip = (id) => ({ getAttribute: () => id, style: {}, textContent: '', title: '' });
const idle = chip('s1');
draw(idle);
assert.equal(idle.style.display, 'none', 'a session that is not armed shows no clock on its row');
win.__kitAut.s1 = { until: null, nudges: 2 };
const armed = chip('s1');
draw(armed);
assert.equal(armed.style.display, '', 'an armed session shows its clock');
assert.match(armed.title, /click to stop/, 'and the clock still stops it');

// The menu's wording follows the state, and asking for it starts the poll.
let polls = 0;
const label = new Function('window', 'kitAutPoll', `${fn('kitAutLabel')};return kitAutLabel`)(win, () => { polls += 1; });
assert.equal(label('s1'), 'Stop working while away', 'an armed session offers to stop');
assert.equal(label('s2'), 'Keep working while away…', 'any other offers to start');
assert.ok(polls > 0, 'the menu starts the poll, since a row may no longer draw a clock');

// The toggle runs without a click event: a menu item has none to hand it.
const posts = [];
const toggle = new Function('window', 'fetch', 'kitAutTok', 'kitAutAsk', 'kitAutDraw', 'document',
  `${fn('kitAutToggle')};return kitAutToggle`)(
  win, async (url, opts) => { posts.push(JSON.parse(opts.body)); return { ok: true }; }, () => 'T',
  async () => null, () => {}, { querySelectorAll: () => [] });
await toggle(null, 's1');
assert.deepEqual([posts.length, posts[0]?.armed], [1, false], 'stopping from the menu disarms the session');
assert.ok(!win.__kitAut.s1, 'and forgets it at once');

// The desktop menu (Projects and Conversations both render it) has the item...
const item = src.match(/\{key:"kit-aut",label:kitAutLabel\(([\w$]+)\),icon:([\w$]+),onSelect:\(\)=>kitAutToggle\(null,\1\)\},/);
assert.ok(item, 'the session options menu has the autonomy item');
assert.ok(new RegExp(`function [\\w$]+\\(\\{sessionId:${item[1].replace('$', '\\$')},`).test(src),
  'keyed by the menu\'s own session id');
assert.ok(new RegExp(`[,;]${item[2].replace('$', '\\$')}=[\\w$]+\\("clock",`).test(src), 'with the clock icon');

// ... and so does the mobile sheet, which closes before the dialog opens.
const mobile = src.match(/onClick:\(\)=>\{([\w$]+)\(!1\),kitAutToggle\(null,([\w$]+)\.id\)\}[\s\S]{0,400}?children:kitAutLabel\(\2\.id\)/);
assert.ok(mobile, 'the mobile session sheet has the autonomy button');

console.log('autonomy menu: all checks passed');
