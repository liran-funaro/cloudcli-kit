// Checks patch 2 (22): a session picked in the sidebar is shown, even from a plugin tab.
//
//   node launcher/session-tab-check.mjs <patched ide-*.js>
//
// It lifts the tab switch out of the sidebar's session handler VERBATIM and runs
// it with each tab open: the views that show no session (tasks, browser, a
// plugin's tab) give way to the chat; the session's own views (shell, files,
// git) stay.
import fs from 'node:fs'; import assert from 'node:assert/strict';
const src = fs.readFileSync(process.argv[2], 'utf8');
const found = src.match(/\((\w+)==="tasks"\|\|\1==="browser"(?:\|\|[^&]*?)?\)&&(\w+)\("chat"\)/g);
assert.equal(found?.length, 1, 'the session handler no longer has the tab switch this check reads');
const [, tab, setTab] = found[0].match(/^\((\w+)===.*&&(\w+)\(/);
const switchFrom = (open) => { const set = []; new Function(tab, setTab, found[0])(open, (t) => set.push(t)); return set; };
assert.deepEqual(switchFrom('plugin:pr-review'), ['chat'], "a plugin's tab gives way to the session's chat");
assert.deepEqual(switchFrom('plugin:cost'), ['chat'], 'every plugin tab does');
assert.deepEqual(switchFrom('tasks'), ['chat'], 'tasks still does, as upstream has it');
assert.deepEqual(switchFrom('browser'), ['chat'], 'and so does the browser');
for (const own of ['chat', 'shell', 'files', 'git']) assert.deepEqual(switchFrom(own), [], `the session's ${own} view stays`);
console.log('session tab: all checks passed');
