// Checks patch 21: every reply shows its time, and the times carry the date on hover.
//
//   node launcher/reply-times-check.mjs <package dir> [bundle.js]
//
// Reads the bundle index.html serves (or the one named): the message footer's
// time must not hide behind "grouped", and each of the message's times has the
// full date as its title.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const file = process.argv[3]
  ?? path.join(pkg, 'dist', fs.readFileSync(path.join(pkg, 'dist/index.html'), 'utf8').match(/src="\/?(assets\/ide-[^"?]+\.js)/)[1]);
const s = fs.readFileSync(file, 'utf8');

const time = s.match(/(\w+)=\w+\.useMemo\(\(\)=>(\(\(_d,_n\)=>[^]*?\(new Date\((\w+)\.timestamp\),new Date\(\)\))\/\*_kitDay\*\/,\[\3\.timestamp\]\)/);
assert.ok(time, "the message component formats its time, with the date when it is not today's");
const [, when, format, msg] = time;
const text = (at, now) => {
  const RealDate = Date;
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } };
  try { return new Function(msg, `return ${format}`)({ timestamp: at }); } finally { globalThis.Date = RealDate; }
};
const clock = (at) => new Date(at).toLocaleTimeString();
assert.equal(text('2026-11-24T09:30:00', '2026-11-24T18:00:00'), clock('2026-11-24T09:30:00'), 'today: the time alone');
assert.equal(text('2026-11-23T09:30:00', '2026-11-24T18:00:00'),
  `${new Date('2026-11-23T09:30:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${clock('2026-11-23T09:30:00')}`,
  'another day: its date in front');
assert.match(text('2025-12-31T09:30:00', '2026-11-24T18:00:00'), /2025/, 'another year: the year too');
const footer = s.indexOf('text-[11px] text-gray-400 dark:text-gray-500",children:[', time.index);
assert.ok(footer > 0 && footer - time.index < 60000, "the reply's footer follows it");
const tail = s.slice(footer, s.indexOf(']})', footer) + 3);
const stamp = `.jsx("span",{title:new Date(${msg}.timestamp).toLocaleString()/*_kitStamp*/,children:${when}})`;
assert.ok(tail.includes(stamp), "the footer draws the reply's time, with its date on hover");
assert.ok(!new RegExp(`!\\w+&&\\w+\\.jsx\\("span",\\{[^}]*children:${when}\\}\\)`).test(tail),
  'and not only on the first reply after a prompt');
const all = s.slice(time.index, footer + tail.length);
assert.equal(all.split('/*_kitStamp*/').length - 1, 3, "the user message's two times have the date too");
assert.ok(!new RegExp(`\\.jsx\\("span",\\{children:${when}\\}\\)`).test(all), 'no time is left without it');
console.log('reply times: all checks passed');
