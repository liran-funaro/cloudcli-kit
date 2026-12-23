#!/usr/bin/env node
// The fixer's hand-off: node handoff.mjs <owner/repo#N> <file>
// Checks the file against the PR's current request (fix-request.json), adds the commit checked out where it
// runs, and drops it in the plugin's inbox, which the server sweeps. Exit 1 with the faults, writing nothing.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateHandoff } from './fix.mjs';

const dataDir = (home) => path.join(home, '.local', 'share', 'cloudcli-pr-review');
export const inboxDir = (home) => path.join(dataDir(home), 'inbox');
// One file per hand-off; the name sorts by time within a PR.
export const inboxName = (key, at) => `${key.replace('/', '__').replace('#', '__')}-${at}.json`;

function main([key, file]) {
  if (!key || !file) return ['usage: node handoff.mjs <owner/repo#N> <file>'];
  const home = os.homedir();
  const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
  let h;
  try {
    h = read(file);
  } catch (err) {
    return [`${file}: ${err.message}`];
  }
  const e = (fs.existsSync(path.join(dataDir(home), 'state.json')) ? read(path.join(dataDir(home), 'state.json')) : { prs: {} }).prs?.[key];
  if (!e) return [`${key} is not a PR the plugin watches`];
  if (!e.fixerSessionId) return [`${key} has no fixer: assign one in the PR Reviews tab`];
  const reqFile = path.join(dataDir(home), 'prs', e.repo.replace('/', '__'), String(e.number), 'fix-request.json');
  if (!fs.existsSync(reqFile)) return [`${key} has no request to answer yet`];
  const errors = validateHandoff(h, read(reqFile));
  if (errors.length) return errors;
  let head = null;
  try {
    head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { /* not in a git checkout: the reviewer sees the PR head as GitHub has it */ }
  const at = Date.now();
  const out = { key, at, head, fixed: h.fixed ?? [], disputed: h.disputed ?? [], waiting: h.waiting ?? [], note: h.note ?? '' };
  fs.mkdirSync(inboxDir(home), { recursive: true });
  const target = path.join(inboxDir(home), inboxName(key, at));
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(out, null, 2));
  fs.renameSync(`${target}.tmp`, target); // the server never sees half a file
  console.log(`handed off: ${out.fixed.length} fixed, ${out.disputed.length} disputed, ${out.waiting.length} waiting`);
  return [];
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = main(process.argv.slice(2));
  if (errors.length) {
    for (const x of errors) console.error(x);
    process.exit(1);
  }
}
