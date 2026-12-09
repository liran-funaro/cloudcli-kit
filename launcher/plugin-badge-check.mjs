// Checks patch 30: a plugin that names a badge path in its manifest gets its count on its tab icon, polled every minute, 99+ above 99, and nothing at 0 or on any failure.
//
//   node launcher/plugin-badge-check.mjs <package dir>
//
// Runs the patched manifest line out of the installed plugin-registry.service.js
// on stub manifests, then reads the served bundle through dist/index.html: the
// patch is there once, the bundle parses, and the poller and the badge it inserts
// are lifted out verbatim and run with React, the API client and the timers stubbed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');

// The server half: the plugins list carries the field, a plain path or null.
const reg = fs.readFileSync(path.join(pkg, 'dist-server/server/modules/plugins/plugin-registry.service.js'), 'utf8');
const line = reg.match(/\/\/ KIT: a plugin's tab badge[^\n]*\n\s*(badge: [\s\S]*?),\n/);
assert.ok(line, 'the plugins list passes the badge field through');
const badgeOf = (manifest) => new Function('manifest', `return ({${line[1]}}).badge`)(manifest);
assert.equal(badgeOf({ badge: 'badge' }), 'badge', 'a plain path reaches the browser as is');
assert.equal(badgeOf({ badge: 'api/v1/count' }), 'api/v1/count', 'so does a nested one');
assert.equal(badgeOf({}), null, 'no field is null, so no badge');
for (const bad of ['', '../auth/user', '/badge', 'a/../b', 'badge?x=1', 3, ['badge']]) {
  assert.equal(badgeOf({ badge: bad }), null, `a path that could leave the plugin's RPC route is dropped: ${JSON.stringify(bad)}`);
}

// The browser half, in the bundle index.html serves.
const html = fs.readFileSync(path.join(pkg, 'dist/index.html'), 'utf8');
const served = html.match(/\/assets\/(ide-[0-9a-f]+\.js)/);
assert.ok(served, 'index.html serves the patched bundle');
const bundle = path.join(pkg, 'dist/assets', served[1]);
const src = fs.readFileSync(bundle, 'utf8');
assert.equal(src.split('/*_kitPluginBadge*/').length - 1, 1, 'the patch is applied exactly once');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-badge-check-'));
try {
  fs.copyFileSync(bundle, path.join(tmp, 'entry.mjs'));
  const parsed = spawnSync(process.execPath, ['--check', path.join(tmp, 'entry.mjs')], { encoding: 'utf8' });
  assert.equal(parsed.status, 0, `the patched bundle parses: ${parsed.stderr}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const tabs = src.match(/pluginName:(\w+)\.name,iconFile:\1\.icon,badge:\1\.badge\}\)\),\w+=\[[^\]]*\],_kitBadges=kitPluginBadgeCounts\((\w+),(\w+),\w+\)/g);
assert.equal(tabs?.length, 1, "the tab bar carries each plugin's badge path and asks for the counts once");
const tab = src.match(/role:"tab","aria-label":(\w+)\+(\(_kitBadges\[(\w+)\.pluginName\]\?[^)]*\)),/);
assert.ok(tab, 'the tab says its count to a screen reader');
assert.equal((src.match(/\[\w+\.jsx\([\w$]+,\{pluginName:\w+\.pluginName,iconFile:\w+\.iconFile,[^}]*\}\),kitPluginBadge\(\w+,_kitBadges\[\w+\.pluginName\]\)\]/g) ?? []).length, 1,
  "the badge sits beside the plugin's own icon, in the tab bar only");
const label = (name, counts) => new Function(tab[1], tab[3], '_kitBadges', `return ${tab[1]}+${tab[2]}`)('PR Reviews', { pluginName: name }, counts);
assert.equal(label('pr-review', { 'pr-review': 3 }), 'PR Reviews, 3 pending', 'a counted tab is named with its count');
assert.equal(label('pr-review', {}), 'PR Reviews', 'an uncounted one by its name alone');
assert.equal(label(undefined, { 'pr-review': 3 }), 'PR Reviews', 'a built-in tab never borrows a count');

const code = src.match(/function kitPluginBadgeCounts\([\s\S]*?(?=function [\w$]+\(\{pluginName:)/);
assert.ok(code, 'the poller and the badge are found ahead of the icon component');
const timers = [];
const [counts, badge] = new Function('setInterval', 'clearInterval', `${code[0]};return [kitPluginBadgeCounts,kitPluginBadge]`)(
  (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length; },
  (id) => { if (timers[id - 1]) timers[id - 1].live = false; });

// One render of the tab bar: useState holds, useEffect runs at once, as on mount.
function mount(list, answer) {
  const state = { counts: undefined, sets: 0, asked: [] };
  const React = {
    useState: (init) => [state.counts ??= init, (v) => { state.counts = v; state.sets++; }],
    useEffect: (fn) => { state.cleanup = fn(); },
  };
  const api = { plugins: { rpc: (name, method, p) => { state.asked.push([name, method, p]); return answer(name); } } };
  state.counts = counts(React, api, list);
  return state;
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const ok = (body) => Promise.resolve({ ok: true, json: async () => body });
const list = [
  { kind: 'plugin', pluginName: 'pr-review', badge: 'badge' },
  { kind: 'plugin', pluginName: 'cost', badge: null },
];

let s = mount(list, () => ok({ count: 3 }));
await settle();
assert.deepEqual(s.asked, [['pr-review', 'GET', 'badge']], "only a plugin that names a path is asked, through its own RPC route");
assert.deepEqual(s.counts, { 'pr-review': 3 }, 'its count arrives on load');
assert.equal(timers.at(-1).ms, 60000, 'and is asked again every minute');
s.asked.length = 0;
const tick = timers.at(-1);
await tick.fn();
await settle();
assert.equal(s.asked.length, 1, 'each minute asks once');
s.cleanup();
assert.equal(tick.live, false, 'closing the tab bar stops the polling');

for (const [answer, why] of [
  [() => ok({ count: 0 }), 'zero'],
  [() => ok({ count: '3' }), 'a string'],
  [() => ok({ count: 2.5 }), 'a fraction'],
  [() => ok({ count: -1 }), 'a negative'],
  [() => ok({}), 'no count'],
  [() => ok(null), 'null'],
  [() => Promise.resolve({ ok: false, json: async () => ({ count: 3 }) }), 'an error status'],
  [() => Promise.resolve({ ok: true, json: async () => { throw new SyntaxError('not json'); } }), 'a body that is not json'],
  [() => Promise.reject(new TypeError('offline')), 'a network failure'],
]) {
  s = mount(list, answer);
  await settle();
  assert.deepEqual(s.counts, {}, `${why} shows nothing`);
  s.cleanup();
}

const before = timers.length;
s = mount([{ kind: 'plugin', pluginName: 'cost' }, { kind: 'builtin', id: 'chat' }], () => ok({ count: 3 }));
await settle();
assert.deepEqual([s.asked.length, timers.length - before], [0, 0], 'with no plugin asking, nothing is fetched or scheduled');

let release;
s = mount(list, () => new Promise((r) => { release = r; }));
s.cleanup();
release({ ok: true, json: async () => ({ count: 5 }) });
await settle();
assert.equal(s.sets, 0, 'an answer that lands after the tab bar is gone is dropped');

const J = { jsx: (type, props) => ({ type, props }) };
assert.equal(badge(J, undefined), null, 'no count, no badge');
assert.equal(badge(J, 0), null, 'zero, no badge');
const three = badge(J, 3);
assert.equal(three.props.children, '3', 'the count is drawn');
assert.equal(badge(J, 99).props.children, '99', '99 is drawn as is');
assert.equal(badge(J, 100).props.children, '99+', 'above 99 is 99+');
assert.equal(three.props['aria-hidden'], 'true', 'the dot is not read twice: the tab names the count');
const st = three.props.style;
assert.deepEqual([st.background, st.color, st.fontWeight], ['#da3633', '#fff', 700], 'a bold white count on a red dot');
assert.ok(st.marginTop < 0 && st.marginLeft < 0 && st.alignSelf === 'flex-start', "raised onto the icon's top-right corner, overlapping it");
const lum = (hex) => {
  const c = hex.replace('#', '').replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3').match(/../g).map((h) => parseInt(h, 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (lum(st.color) + 0.05) / (lum(st.background) + 0.05);
assert.ok(ratio >= 4.5, `the count reads at ${ratio.toFixed(2)}:1, at least 4.5:1`);
console.log('plugin badge: all checks passed');
