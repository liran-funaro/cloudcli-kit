// The fix loop's local draft (docs/superpowers/specs/2026-12-23-pr-review-loop-external-comments-design.md).
// While a fixer is assigned to Liran's own PR, the reviewer's comments live here, not in his GitHub draft;
// the draft is written only when the loop rests, and taken back when the next loop starts. Pure.
import { withMark } from './logic.mjs';

// `comments`: the reviewer's items ({id: 'L<n>', path, line, side, startLine, startSide, subjectType, body, replyTo?}).
// `external`: the reviewer's take on each external comment that still needs a response. `replies`: the fixer's, by
// external id. `written`: what the last rest put in his draft, by local or external id, with the GitHub id.
export const emptyLoop = () => ({ active: false, head: null, next: 1, comments: [], external: [], replies: {}, written: {} });

const isLocal = (id) => /^L\d+$/.test(id);
export const isLocalId = isLocal;
const anchor = (x) => ({ path: x.path, line: x.line ?? null, side: x.side ?? 'RIGHT', startLine: x.startLine ?? null, startSide: x.startSide ?? null,
  subjectType: x.subjectType ?? (x.line == null ? 'FILE' : 'LINE') });

// The items as `pending-review.json` shows the agent's comments.
export const loopComments = (loop) => loop.comments.map((c) => ({
  id: c.id, threadId: c.replyTo ?? null, path: c.path, line: c.line, side: c.side, startLine: c.startLine, startSide: c.startSide,
  originalLine: c.line, subjectType: c.subjectType, body: c.body, origin: 'agent', marked: true,
}));

// A checked plan split in two: what it does to the loop's items, and what still goes to GitHub (Liran's comments).
export function splitPlan(loop, plan) {
  let next = loop.next;
  const edits = new Map(plan.edits.filter((x) => isLocal(x.id)).map((x) => [x.id, x]));
  const gone = new Set(plan.deletes.filter(isLocal));
  const comments = loop.comments.filter((c) => !gone.has(c.id)).map((c) => {
    const e = edits.get(c.id);
    if (!e) return c;
    return { ...c, body: e.body, ...('line' in e ? anchor({ ...c, ...e }) : {}) };
  });
  for (const t of plan.threads) comments.push({ id: `L${next++}`, ...anchor(t), body: t.body });
  for (const r of plan.replies) comments.push({ id: `L${next++}`, ...anchor({}), path: null, subjectType: 'LINE', body: r.body, replyTo: r.threadId });
  return {
    loop: { ...loop, next, comments, external: plan.external ?? loop.external },
    github: { threads: [], replies: [], edits: plan.edits.filter((x) => !isLocal(x.id)), deletes: plan.deletes.filter((id) => !isLocal(id)) },
  };
}

const quoted = (s) => String(s ?? '').split('\n').map((l) => `> ${l}`).join('\n');

// What a rest writes to his draft. `moved`: the head changed since the items' lines were checked, so a line item goes
// on its file. An external comment that waits for Liran, or that the reviewer still holds open, gets no reply.
// `inDiff(path, side, line)`, when given (a rest at the end of a run), checks each line against the reviewed diff.
export function restPlan(loop, { fixWaiting = [], questions = {}, moved = false, inDiff = null }) {
  const waiting = new Set(fixWaiting);
  const open = new Set(loop.external.map((x) => x.id));
  const threads = [];
  const replies = [];
  const summary = [];
  for (const c of loop.comments) {
    const body = waiting.has(c.id) && questions[c.id] ? `${c.body}\n\n**The fixer asks:** ${questions[c.id]}` : c.body;
    if (c.replyTo) replies.push({ key: c.id, threadId: c.replyTo, body: withMark(body, 'agent') });
    else if (c.subjectType === 'FILE' || c.line == null) threads.push({ key: c.id, path: c.path, subjectType: 'FILE', body: withMark(body, 'agent') });
    else if (moved || (inDiff && !inDiff(c.path, c.side ?? 'RIGHT', c.line))) threads.push({ key: c.id, path: c.path, subjectType: 'FILE', body: withMark(`(line ${c.line}) ${body}`, 'agent') });
    else threads.push({ key: c.id, path: c.path, line: c.line, side: c.side, startLine: c.startLine, startSide: c.startSide, body: withMark(body, 'agent') });
  }
  for (const [id, r] of Object.entries(loop.replies)) {
    if (waiting.has(id) || open.has(id)) continue;
    const body = r.fromLiran ? r.body : withMark(r.body, 'agent');
    if (r.kind === 'thread') replies.push({ key: id, threadId: id, body });
    else summary.push(`${quoted(`@${r.author}: ${r.quote}`)}\n\n${body}`);
  }
  return { threads, replies, summary };
}

// The loop after a rest wrote `plan`: `created` maps each written key to its GitHub comment id. What was written
// leaves the loop for `written`; an issue comment's or review's reply stays, as it lives in the summary.
export function afterRest(loop, created, plan) {
  const written = { ...loop.written };
  const replies = { ...loop.replies };
  const comments = [];
  for (const c of loop.comments) {
    if (created[c.id]) written[c.id] = { githubId: created[c.id], kind: 'comment', ...c };
    else comments.push(c); // not written: kept, so nothing is lost
  }
  for (const r of plan.replies) {
    if (isLocal(r.key) || !created[r.key] || !replies[r.key]) continue;
    const { body, fromLiran, author, quote } = replies[r.key];
    written[r.key] = { githubId: created[r.key], kind: 'reply', body, fromLiran, author, quote };
    delete replies[r.key];
  }
  return { ...loop, comments, replies, written, active: false };
}

// A new loop takes its own items back out of his draft (`tagged`: tagOrigins' output). The agent's comments come back,
// under their local id when a rest wrote them, and so does an unedited reply (a `fromLiran` one is tagged his, so it is
// compared by text). What he edited stays his; what is gone from the draft (deleted, or published) is dropped.
export function takeBack(loop, tagged) {
  let next = loop.next;
  const byGithub = new Map(Object.entries(loop.written).map(([key, w]) => [w.githubId, { key, w }]));
  const comments = [...loop.comments];
  const replies = { ...loop.replies };
  const deletes = [];
  const keys = {}; // GitHub id -> the key it came back as
  for (const c of tagged.comments) {
    const hit = byGithub.get(c.id);
    if (hit?.w.kind === 'reply') {
      const mine = c.origin === 'agent' || (hit.w.fromLiran && c.origin === 'liran-added' && c.body === hit.w.body);
      if (!mine) continue;
      const { body, fromLiran, author, quote } = hit.w;
      replies[hit.key] = { body, fromLiran, kind: 'thread', author, quote };
      deletes.push(c.id);
      keys[c.id] = hit.key;
    } else if (c.origin === 'agent') {
      const at = { path: c.path, line: c.line ?? c.originalLine ?? null, side: c.side, startLine: c.startLine, startSide: c.startSide, subjectType: c.subjectType };
      const item = hit ? (({ githubId, kind, ...x }) => x)(hit.w) : { id: `L${next++}`, body: c.body };
      comments.push({ ...item, ...(item.replyTo ? {} : anchor(at)) });
      deletes.push(c.id);
      keys[c.id] = item.id;
    }
  }
  return { loop: { ...loop, next, comments, replies, written: {}, active: true }, deletes, keys };
}
