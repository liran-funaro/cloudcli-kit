// Checks patch 2 item (34): a send during background work goes without asking.
//
//   node launcher/background-send-check.mjs <ide-*.js>
//
// Lifts the send handler's background choice out of the served bundle and runs
// it with stubbed inputs: text goes in, files queue, and neither opens the dialog.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const bundle = process.argv[2];
assert.ok(bundle && fs.existsSync(bundle), 'pass the served ide-*.js');
const src = fs.readFileSync(bundle, 'utf8');
const CHOICE = /([\w$]+)=([\w$]+)\?\.presetBackgroundChoice\?\?\(window\.__cloudcliSteer!==!1&&!([\w$]+)\?\(\/\*_kitNoBgAsk\*\/\2\?\.kitQueue\|\|([\w$]+)\.length\|\|([\w$]+)\.length\?"queue":"sendAnyway"\):await ([\w$]+)\(([\w$]+)\)\)/;
const found = src.match(CHOICE);
assert.ok(found, 'the send handler chooses without asking (item 34 is in the bundle)');
const [statement, choice, opts, editing, uploaded, files, ask, work] = found;
const lift = new Function('window', opts, editing, uploaded, files, ask, work,
  `return (async () => { const ${statement}; return ${choice}; })();`);
const run = (win, o, up, picked, a, w, edit = null) => lift(win, o, edit, up, picked, a, w);

let asked = 0;
const askStub = async () => { asked += 1; return 'cancel'; };
const on = { __cloudcliSteer: undefined };

assert.equal(await run(on, undefined, [], [], askStub, []), 'sendAnyway', 'text goes in');
assert.equal(asked, 0, 'without asking');
assert.equal(await run(on, undefined, [{}], [], askStub, []), 'queue', 'an uploaded file queues');
assert.equal(await run(on, undefined, [], [{}], askStub, []), 'queue', 'a picked file queues');
assert.equal(asked, 0, 'files never stop the work silently, and are not asked about either');
assert.equal(await run(on, { presetBackgroundChoice: 'queue' }, [], [], askStub, []), 'queue',
  'an explicit menu choice wins');
assert.equal(await run({ __cloudcliSteer: false }, undefined, [], [], askStub, []), 'cancel',
  'the escape hatch brings the dialog back');
assert.equal(asked, 1, 'and asks');
assert.equal(await run(on, { kitQueue: true }, [], [], askStub, []), 'queue', "the Mac's queue key still queues");
assert.equal(asked, 1, 'without asking');
assert.equal(await run(on, undefined, [], [], askStub, [], 'anchor-1'), 'cancel',
  'an edit still asks: the held process cannot rewind, so it would land as a new message');
assert.equal(asked, 2, 'and the dialog opens for it');
console.log('background send: all checks passed');
