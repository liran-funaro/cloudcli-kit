// Checks that the kit theme still undoes every width cap on the chat.
//
//   node launcher/theme-width-check.mjs <package dir>
//
// Upstream capped the chat with Tailwind `max-w-*` classes, which the theme's
// [class*="max-w-"] rule undoes. 1.37.10 moved the cap to a class of its own,
// .chat-content-width, which that rule never matched, and the chat shrank to 80%
// of the pane. So: every chat-* class the shipped stylesheet gives a max-width
// must be named in the theme's full-width rule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const pkg = process.argv[2];
assert.ok(pkg && fs.existsSync(pkg), 'pass the package directory');
const assets = path.join(pkg, 'dist/assets');
const css = fs.readdirSync(assets).filter((f) => /^index-.*\.css$/.test(f)).map((f) => fs.readFileSync(path.join(assets, f), 'utf8')).join('\n');
assert.ok(css.length > 1000, 'the shipped stylesheet is found');
// A rule that caps the chat-* element itself: the column, the composer. A cap on
// what is inside one (a bubble at 85% of the column) is the column's layout and
// stays.
const capped = new Set();
for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
  if (!/max-width:\s*(?!none|100%)[^;}]+/.test(m[2])) continue;
  for (const sel of m[1].split(',')) {
    const own = sel.trim().match(/^\.(chat-[\w-]+)$/);
    if (own) capped.add(own[1]);
  }
}
const theme = fs.readFileSync(path.join(import.meta.dirname, '../theme/ide-theme.css'), 'utf8');
const rule = theme.match(/((?:[^{}]*\[class\*="max-w-"\][^{}]*))\{\s*max-width:\s*100%\s*!important;?\s*\}/);
assert.ok(rule, 'the theme has its full-width rule');
const undone = new Set([...rule[1].matchAll(/\.(chat-[\w-]+)/g)].map((m) => m[1]));
const left = [...capped].filter((c) => !undone.has(c));
assert.deepEqual(left, [], `chat classes the shipped CSS caps and the theme leaves capped: ${left.join(', ')}`);
console.log(`theme width: all checks passed (${capped.size} capped chat class${capped.size === 1 ? '' : 'es'} undone)`);
