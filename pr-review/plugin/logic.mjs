// Pure decisions for the PR review plugin: what to watch, when to run, and how.
// No imports; the backend feeds these functions and acts on the answers.

/**
 * @typedef {{repo:string, number:number, nodeId:string, title:string, author:string,
 *   authorType:string, association:string, draft:boolean, headSha:string,
 *   baseRef:string, baseSha:string}} PR
 * @typedef {{kind:'issue_comment'|'review'|'review_comment', author:string, authorType?:string, at:number}} Event
 *   `at` is ms epoch.
 * @typedef {{key?:string, status:string, statusDetail?:string, needsRun?:boolean,
 *   lastReviewedSha?:string, lastEventAt?:number, lastRunAt?:number,
 *   runStartedAt?:number, changedAt?:number}} Entry
 *   The spec's state entry; `changedAt` is the ms of the oldest unreviewed change.
 * @typedef {{repos:Object<string,{importedAt:number}>, prs:Object<string,Entry>}} State
 */

const MIN = 60000;
const BUSY = ['running', 'slow'];
// A PR that left the open list: never run again unless it reopens.
export const TERMINAL = ['merged', 'closed'];

export const prKey = (repo, number) => `${repo}#${number}`;

const ignored = (author, { me, ignoreAuthors = [] }) => author === me || ignoreAuthors.includes(author);
const isBot = (e) => e.authorType === 'Bot' || /\[bot\]$/.test(e.author);

// Liran's own PRs too (his review of them is held for him: see publishAfterRun); his own events never start a run.
export function shouldWatch(pr, { ignoreAuthors = [] }) {
  return pr.authorType !== 'Bot' && !ignoreAuthors.includes(pr.author);
}

export function needsRun(entry, pr, events, opts) {
  if (!entry) return { needed: true, reasons: ['new'] };
  const reasons = [];
  if (pr.headSha !== entry.lastReviewedSha) reasons.push('commits');
  const since = entry.lastEventAt ?? 0;
  if (events.some((e) => e.at > since && !ignored(e.author, opts) && !isBot(e))) reasons.push('discussion');
  return { needed: reasons.length > 0, reasons };
}

// `manual` ("Review now" in the tab, or 'restart' for a run a restart cut off) skips the hourly limit once. A reopened PR whose sessions and
// worktree are not back yet (`ended`) waits for them.
export function isEligible(entry, now, perPrMinMinutes) {
  if (!entry.needsRun || entry.ended || BUSY.includes(entry.status) || TERMINAL.includes(entry.status)) return false;
  return !!entry.manual || !entry.lastRunAt || now - entry.lastRunAt >= perPrMinMinutes * MIN;
}

export function nextEligibleAt(entry, perPrMinMinutes) {
  return entry.lastRunAt ? entry.lastRunAt + perPrMinMinutes * MIN : null;
}

// One run at a time: nothing is picked while any entry is running. A manual run goes first.
export function pickNext(entries, now, perPrMinMinutes) {
  if (entries.some((e) => BUSY.includes(e.status))) return null;
  const eligible = entries.filter((e) => isEligible(e, now, perPrMinMinutes));
  const ok = eligible.some((e) => e.manual) ? eligible.filter((e) => e.manual) : eligible;
  if (!ok.length) return null;
  return ok.reduce((a, b) => ((b.changedAt ?? 0) < (a.changedAt ?? 0) ? b : a)).key;
}

// A rank turn: a reviewed PR with no priority, effort or labels (reviewed before they existed) asks its own
// session for them. Never one that waits for a review (that review ranks it), nor within an hour of a failed turn.
// Unranked, or ranked on another scale than `scale` (the current one's id); none given, any priority counts.
export const needsRank = (e, now, scale) => e.status === 'reviewed' && !e.needsRun && !e.ended && !!e.sessionId && !e.authorBlocked
  && (!PRIORITIES.includes(e.priority) || (!!scale && e.priorityScale !== scale) || !EFFORTS.includes(e.effort) || (e.labels === undefined && !e.labeled))
  && !(now - e.rankFailedAt < 60 * MIN);

// The scheduler asks this only when pickNext has no review to run.
export function pickRank(entries, now, scale) {
  if (entries.some((e) => BUSY.includes(e.status))) return null;
  return entries.find((e) => needsRank(e, now, scale))?.key ?? null;
}

// A PR by someone with no commit in the repo yet starts no agent work at all: no run, no rank turn. Liran
// allows the author from the tab, and the allow list covers their later PRs. A CONTRIBUTOR has commits
// there, so is reviewed read-only as before; a trusted association, and his own PRs, never wait.
export const NON_CONTRIBUTORS = ['FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'NONE'];
export const authorBlocked = (pr, { trustedAssociations, allowAuthors = [] }, me) => pr.author !== me
  && NON_CONTRIBUTORS.includes(pr.association) && !trustedAssociations.includes(pr.association)
  && !allowAuthors.some((a) => a.toLowerCase() === pr.author?.toLowerCase());
export const blockedDetail = (pr) => `not a contributor: ${pr.author} is ${pr.association} here; allow them to review their PRs`;
export const chooseMode = (association, trusted) => (trusted.includes(association) ? 'auto' : 'default');

// `.claude` itself matches too: a symlink by that name could point the session at any settings.
export function touchesClaudeConfig(paths) {
  return paths.filter((p) => /(^|\/)\.claude(\/|$)/.test(p) || /(^|\/)\.mcp\.json$/.test(p));
}

// The Claude files a run would load that differ from what Liran allowed with "Review anyway"
// (`allowed`, path to state, from `fileStates`): none left, and the run needs no new OK.
export const claudeChanged = (allowed, states) => Object.keys(states).filter((p) => allowed?.[p] !== states[p]);

const COMMAND_KEYS = ['apiKeyHelper', 'statusLine', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper'];
const READ_ONLY_RULE = /^(Read|Grep|Glob)(\(.*\))?$/;

export function folderSettingsProblems({ settings, settingsLocal, hasMcpJson }) {
  const problems = [];
  for (const [file, s] of [['settings.json', settings], ['settings.local.json', settingsLocal]]) {
    if (!s) continue;
    if (s.hooks) problems.push(`${file} defines hooks`);
    for (const rule of s.permissions?.allow ?? []) {
      if (!READ_ONLY_RULE.test(rule)) problems.push(`${file} allows ${rule}`);
    }
    if (s.enableAllProjectMcpServers) problems.push(`${file} enables all project MCP servers`);
    if (s.enabledMcpjsonServers?.length) problems.push(`${file} enables project MCP servers`);
    for (const key of COMMAND_KEYS) if (s[key]) problems.push(`${file} sets ${key}, which runs a command`);
  }
  if (hasMcpJson) problems.push('.mcp.json present');
  return problems;
}

const ms = (t) => (typeof t === 'string' ? Date.parse(t.includes('T') ? t : t.replace(' ', 'T') + 'Z') : t);

export function matchSession(rows, { number, clonePath }) {
  const re = new RegExp('\\bPR\\s*#?' + number + '\\b', 'i');
  const hits = rows.filter(
    (r) => re.test(r.custom_name ?? '') && (r.project_path === clonePath || r.project_path?.startsWith(clonePath + '.')),
  );
  return hits.reduce((a, b) => (!a || ms(b.updated_at) > ms(a.updated_at) ? b : a), null);
}

// `recoverFrom` has the next run look for the interrupted run's answer in its session's transcript first.
export function recoverOnStart(state) {
  const prs = {};
  for (const [k, e] of Object.entries(state.prs)) {
    prs[k] = BUSY.includes(e.status)
      // Queued again past the hourly limit, as "Review now" queues it, but not as a fresh review (`manual: true`):
      // its run picks up the answer it was waiting for.
      ? { ...e, status: 'waiting', statusDetail: '', needsRun: true, manual: 'restart', recoverFrom: e.recoverFrom ?? e.runStartedAt } : e;
  }
  return { ...state, prs };
}

// The session an interrupted run used: the stored one, or for a first run (whose id never came back)
// the newest one created in its folder since it asked. created_at has second precision.
export function runSession(rows, { sessionId, folder, since }) {
  if (sessionId) return rows.find((r) => r.session_id === sessionId) ?? null;
  return rows.filter((r) => r.project_path === folder && ms(r.created_at) >= since - 1000)
    .reduce((a, b) => (!a || ms(b.created_at) > ms(a.created_at) ? b : a), null);
}

// The newest assistant text in a Claude transcript (JSONL) written after `since` (ms) that `wanted` accepts, or null.
export function lastAssistantText(jsonl, since, wanted = () => true) {
  let last = null;
  for (const line of jsonl.split('\n')) {
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (j?.type !== 'assistant' || j.isSidechain || !(Date.parse(j.timestamp) > since)) continue;
    const content = Array.isArray(j.message?.content) ? j.message.content : [];
    const text = content.filter((b) => b?.type === 'text').map((b) => b.text).join('');
    if (text && wanted(text)) last = text;
  }
  return last;
}

// The skills a session's main thread has in context: its Skill tool calls since the last compaction,
// and the ones Claude Code carries over one (an `invoked_skills` attachment after the boundary), unless
// it cut them short (a skill over 20K characters comes back "truncated for compaction").
export function skillsUsed(jsonl) {
  let used = new Set();
  for (const line of jsonl.split('\n')) {
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    if (!j || j.isSidechain) continue;
    if (j.type === 'system' && j.subtype === 'compact_boundary') used = new Set();
    if (j.attachment?.type === 'invoked_skills') {
      for (const s of j.attachment.skills ?? []) if (!/truncated for compaction/.test(s.content ?? '')) used.add(s.name);
    }
    const content = j.type === 'assistant' && Array.isArray(j.message?.content) ? j.message.content : [];
    for (const b of content) if (b?.type === 'tool_use' && b.name === 'Skill' && typeof b.input?.skill === 'string') used.add(b.input.skill);
  }
  return used;
}

// GitHub's reviewDecision is null on a repo whose branch rules require no review, however the PR was
// reviewed. Then each reviewer's latest review decides: approved when one approves and none asks for changes.
export function decisionOf(reviewDecision, latestStates = []) {
  if (reviewDecision) return reviewDecision;
  if (latestStates.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';
  return latestStates.includes('APPROVED') ? 'APPROVED' : null;
}

// A pending review counts as an open draft only with something in it: an empty one (no comments, no
// body) has nothing to publish, and is left behind when every comment of a draft is deleted.
export const draftOpen = (pending = []) => pending.some((r) => r.comments.totalCount > 0 || !!r.body?.trim());

export function statusFor(entry, now) {
  if (entry.status === 'running' && now - entry.runStartedAt >= 60 * MIN) {
    const m = Math.floor((now - entry.runStartedAt) / MIN);
    return `slow (${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m)`;
  }
  // Display only: the stored status stays 'reviewed' (runs, needsRun and --once go by it).
  if (entry.status === 'reviewed') return entry.published ? 'published-review' : 'pending-review';
  return entry.status;
}

// ---- The draft: who wrote what, the agent's block, and the mutations it implies.

/**
 * @typedef {{id:string, threadId:string, path:string, line:number|null, side:string,
 *   startLine:number|null, startSide:string|null, originalLine:number|null, subjectType?:'LINE'|'FILE', body:string}} Comment
 *   A `FILE` comment is on the whole file: `line` and `originalLine` are null.
 * @typedef {{id:string, body:string, comments:Comment[]}} Draft
 */

// The bot mark the plugin puts at the top of the AI text it publishes, and the line the review body opens with.
const MARK_TEXT = { agent: '🤖 AI-generated', 'liran-edited': '🤖 AI-generated, edited by Liran' };
const MARK = '(?:\\r?\\n)*<sub>🤖 AI-generated(?:, edited by Liran)?<\\/sub>[ \\t]*(?:\\r?\\n)*';
export const DISCLOSURE = "🤖 This review was written by an AI agent (Claude) and posted automatically from Liran's account. Comments marked 🤖 are AI-generated.";
// The body without its mark, wherever it is (the top now, the foot on comments marked before).
export const stripMark = (body) => (new RegExp(MARK).test(body) ? body.replace(new RegExp(MARK, 'g'), '\n\n').trim() : body);
const hasMark = (body) => new RegExp(MARK).test(body ?? '');
// A comment's body with the mark its origin calls for, on its first line: idempotent, and the other variant is replaced.
// Liran's own comments (`liran-added`) are left exactly as he wrote them.
export function withMark(body, origin) {
  const mark = MARK_TEXT[origin];
  return mark ? `<sub>${mark}</sub>\n\n${stripMark(body).trimEnd()}` : body;
}
// The context an agree in the agent's audit appends under Liran's comment, marked, with his text above it exactly as he wrote it.
const CONTEXT_MARK = '<sub>🤖 AI-added context:</sub>';
const CONTEXT = /(?:\r?\n)*<sub>🤖 AI-added context:<\/sub>[\s\S]*$/;
export const stripContext = (body) => body.replace(CONTEXT, '');
// His comment with this run's context, replacing any earlier one; with none, the earlier one is removed.
export const withContext = (body, context = '') => {
  const his = stripContext(body);
  return context.trim() ? `${his}\n\n${CONTEXT_MARK}\n\n${context.trim()}` : his;
};
// A comment's own text: no bot mark, and no AI-added context. Origins are told, and the agent shown, by this.
export const ownText = (body) => stripContext(stripMark(body));
// The published review's body: the disclosure and the agent's PR summary, when it wrote one, then any body Liran
// started by hand. With neither it is empty: the marked comments and replies say it all.
export const reviewBody = (summary, his = '') => {
  const [s, h] = [summary, his].map((x) => (x ?? '').trim());
  return [...(s ? [DISCLOSURE, s] : []), h].filter(Boolean).join('\n\n');
};

// Tags each live comment by who last wrote it, comparing with what the agent last posted.
// posted.json marks Liran's comments (`liran:true`), so ones the agent kept stay his, and the agent's
// that he edited (`edited:true`), so they stay `liran-edited`. Bodies are compared, and passed on,
// without the bot mark (a publish that failed after marking leaves the draft marked) and without the
// context an audit added. `withContext` is each body with that context kept, for the audit's write;
// it is not shown to the agent. The review body is his alone (the plugin never writes it to the draft),
// so it is passed through untagged.
export function tagOrigins(live, posted) {
  const was = new Map((posted?.comments ?? []).map((c) => [c.id, c]));
  const now = (live?.comments ?? []).map((c) => ({ ...c, body: ownText(c.body) }));
  const liveIds = new Set(now.map((c) => c.id));
  const origin = (c) => {
    const p = was.get(c.id);
    if (!p) return 'liran-added';
    if (p.edited) return 'liran-edited';
    if (p.liran) return 'liran-added';
    return ownText(p.body) !== c.body ? 'liran-edited' : 'agent';
  };
  const raw = new Map((live?.comments ?? []).map((c) => [c.id, c.body]));
  return {
    body: live?.body ?? '',
    comments: now.map((c) => ({ ...c, origin: origin(c), marked: hasMark(raw.get(c.id)) })),
    // A draft the plugin last wrote before it marked at write time: its agent comments carry no mark yet.
    legacy: !posted?.marked,
    deleted: (posted?.comments ?? []).filter((c) => !liveIds.has(c.id)),
    withContext: Object.fromEntries((live?.comments ?? []).map((c) => [c.id, stripMark(c.body)])),
  };
}

// The plan as written to the draft, its AI text marked, so a draft Liran submits on GitHub is marked too:
// the agent's new threads and replies, its edits, and, in a legacy draft, the agent's comments (and the ones
// he edited) that carry no mark yet. In a draft written since, an unmarked one is one he unmarked: it stays
// so unless the agent rewrites it. His own comments stay as he wrote them, the context an audit adds under
// them marked on its own.
export function markAgentText(plan, tagged) {
  const agent = (body) => withMark(body, 'agent');
  const gone = new Set(plan.deletes);
  const edited = new Set(plan.edits.map((x) => x.id));
  const ai = new Map(tagged.comments.filter((c) => c.origin !== 'liran-added' && !gone.has(c.id)).map((c) => [c.id, c]));
  const keep = (c) => tagged.legacy || c.marked; // a mark he did not take off
  const edits = plan.edits.map((x) => {
    const c = ai.get(x.id);
    return c && (c.origin === 'agent' || keep(c)) ? { ...x, body: withMark(x.body, c.origin) } : x;
  });
  const backfill = !tagged.legacy ? [] : [...ai.values()].filter((c) => !c.marked && !edited.has(c.id))
    .map((c) => ({ id: c.id, body: withMark(tagged.withContext?.[c.id] ?? c.body, c.origin) }));
  return { ...plan, edits: [...edits, ...backfill],
    threads: plan.threads.map((t) => ({ ...t, body: agent(t.body) })), replies: plan.replies.map((r) => ({ ...r, body: agent(r.body) })) };
}

export function extractReviewBlock(text) {
  const blocks = [...text.matchAll(/^```json[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm)];
  if (!blocks.length) return null;
  try {
    return JSON.parse(blocks[blocks.length - 1][1]);
  } catch {
    return null;
  }
}

// Lines a review comment may anchor on, per file: RIGHT = added or context, LEFT = removed or context.
// Each side maps line -> hunk index, since a multi-line comment must stay inside one hunk.
export function diffAnchors(patch) {
  const out = new Map();
  let oldPath = null, cur = null, inHunk = false, o = 0, n = 0, h = -1;
  const entry = (p) => out.get(p) ?? out.set(p, { RIGHT: new Map(), LEFT: new Map() }).get(p);
  for (const l of patch.split('\n')) {
    if (l.startsWith('diff --git ')) { oldPath = cur = null; inHunk = false; continue; }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (hunk) { o = +hunk[1]; n = +hunk[2]; h++; inHunk = true; if (cur) entry(cur); continue; }
    if (!inHunk) {
      if (l.startsWith('--- ')) oldPath = l.slice(4).replace(/^a\//, '');
      else if (l.startsWith('+++ ')) cur = l.slice(4) === '/dev/null' ? oldPath : l.slice(4).replace(/^b\//, '');
      continue;
    }
    if (!cur) continue;
    const e = entry(cur);
    if (l.startsWith('+')) e.RIGHT.set(n++, h);
    else if (l.startsWith('-')) e.LEFT.set(o++, h);
    else if (l.startsWith(' ')) { e.RIGHT.set(n++, h); e.LEFT.set(o++, h); }
  }
  return out;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';

// How soon Liran should look at the PR, most urgent first.
export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
// The PR label each priority gets on its first published review: the tab's pill colours, the prompt's scale.
export const PRIORITY_LABELS = {
  P0: { color: 'da3633', description: 'Critical: fixes a security hole, data loss or an outage, unbreaks main, or unblocks waiting work' },
  P1: { color: 'bd561d', description: 'High: core or critical-path work, or a change much depends on (protocol, storage, public API)' },
  P2: { color: 'd29922', description: 'Normal: an ordinary feature, fix or improvement' },
  P3: { color: '9198a1', description: 'Low: docs, tests only, tooling, cosmetics, or a refactor with no behaviour change' },
};

// The agent would approve the PR at the commit it last reviewed, no newer commit waits for a run, and
// Liran has not approved that commit himself. The plugin never approves: this tells him to review and approve it.
export const agentApproved = (e) => e.agentApproved === true && e.agentApprovedSha === e.lastReviewedSha && !e.needsRun
  && !TERMINAL.includes(e.status) && e.myApprovedSha !== e.agentApprovedSha;

// The PRs whose commits `pr` carries: it was branched off them, not off its base, so Liran reviews it
// only once they merge and it is rebased. Each is `{number, commits, open}`, `commits` the shared ones
// in `pr`'s order (oldest first). Of two PRs sharing commits, the one that has all of them, or else the
// older, is the one depended on. One that left `open` (a squash merge) stays while `pr` still carries its
// commits (`prev` is the last poll's list); a merge that put them on the base drops them from `pr`.
export function dependsOn(pr, open, prev = []) {
  const mine = new Set(pr.commits ?? []);
  const shared = (cs) => (pr.commits ?? []).filter((c) => cs.includes(c));
  const live = open.filter((o) => o.number !== pr.number && (o.commits ?? []).some((c) => mine.has(c)))
    .filter((o) => !pr.commits.every((c) => o.commits.includes(c)) && (o.commits.every((c) => mine.has(c)) || o.number < pr.number))
    .map((o) => ({ number: o.number, commits: shared(o.commits), open: true }));
  const gone = prev.filter((d) => !open.some((o) => o.number === d.number))
    .map((d) => ({ ...d, commits: shared(d.commits), open: false })).filter((d) => d.commits.length);
  return [...live, ...gone];
}

// How much focus a review of the PR takes, easiest first: for picking one to fit Liran's mood.
export const EFFORTS = ['easy', 'medium', 'hard'];

export function effortErrors(d) {
  const errs = [];
  if (!EFFORTS.includes(d.effort)) errs.push('the block needs "effort": one of "easy", "medium", "hard"');
  if (!nonEmpty(d.effortWhy)) errs.push('the block needs "effortWhy": one short sentence on what makes it that hard to review');
  return errs;
}

export const labelsErrors = (d) => (Array.isArray(d.labels) && d.labels.every((x) => typeof x === 'string') ? [] : ['"labels" must be an array of label names']);

// The priority pair, in a review block or a rank turn's reply.
export function priorityErrors(d) {
  if (!isObj(d)) return ['the block must be a JSON object'];
  const errs = [];
  if (!PRIORITIES.includes(d.priority)) errs.push('the review block needs "priority": one of "P0", "P1", "P2", "P3"');
  if (!nonEmpty(d.priorityWhy)) errs.push('the review block needs "priorityWhy": one short sentence on why that priority');
  return errs;
}

const VERDICTS = ['agree', 'doubt'];

// Shape problems in the agent's block, worded so the agent can fix it on retry.
function shapeErrors(d, saved) {
  if (!isObj(d)) return ['the review block must be a JSON object'];
  if (!Array.isArray(d.comments)) return ['the review block needs a "comments" array (an empty one deletes all your comments)'];
  const errs = [];
  if (d.body !== undefined && typeof d.body !== 'string') errs.push('"body" must be a string');
  if (!(saved && d.priority === undefined)) errs.push(...priorityErrors(d));
  if (d.labels !== undefined) errs.push(...labelsErrors(d));
  if (d.effort !== undefined || d.effortWhy !== undefined) errs.push(...effortErrors(d)); // a block without it: the rank turn asks
  if (d.agentApproved !== undefined && typeof d.agentApproved !== 'boolean') errs.push('"agentApproved" must be true or false');
  if (d.brief !== undefined && typeof d.brief !== 'string') errs.push('"brief" must be a string');
  else if (!saved && !nonEmpty(d.brief)) errs.push('the review block needs "brief": your summary for Liran, in the sections the prompt names');
  d.comments.forEach((e, i) => {
    const at = `comments[${i}]`;
    if (!isObj(e)) return errs.push(`${at} must be an object`);
    if ('id' in e && 'replyTo' in e) return errs.push(`${at} has both "id" and "replyTo"`);
    if ('id' in e) {
      if (typeof e.id !== 'string') errs.push(`${at}.id must be a string`);
      if (e.body !== undefined && typeof e.body !== 'string') errs.push(`${at}.body must be a string`);
      if (e.reason !== undefined && !nonEmpty(e.reason)) errs.push(`${at}.reason must be a non-empty string`);
      if (e.line !== undefined && !Number.isInteger(e.line)) errs.push(`${at}.line must be an integer`);
    } else if ('replyTo' in e) {
      if (typeof e.replyTo !== 'string') errs.push(`${at}.replyTo must be a string`);
      if (!nonEmpty(e.body)) errs.push(`${at} (reply) needs a non-empty "body"`);
    } else if ('path' in e) {
      if (!nonEmpty(e.path)) errs.push(`${at}.path must be a non-empty string`);
      if (e.line != null && !Number.isInteger(e.line)) errs.push(`${at}.line must be an integer, or left out for a comment on the whole file`);
      if (e.start_line != null && !Number.isInteger(e.start_line)) errs.push(`${at}.start_line must be an integer`);
      if (!nonEmpty(e.body)) errs.push(`${at} (new thread) needs a non-empty "body"`);
    } else errs.push(`${at} must have "id" (existing comment), "replyTo" (reply) or "path" (new thread: with "line" on that line, without it on the whole file)`);
  });
  if (d.removed !== undefined) {
    if (!Array.isArray(d.removed)) errs.push('"removed" must be an array');
    else d.removed.forEach((r, i) => { if (!isObj(r) || typeof r.id !== 'string') errs.push(`removed[${i}] must be an object with a string "id"`); });
  }
  if (d.audit !== undefined && !Array.isArray(d.audit)) errs.push('"audit" must be an array: one entry for each of Liran\'s comments');
  else (d.audit ?? []).forEach((a, i) => {
    const at = `audit[${i}]`;
    if (!isObj(a) || typeof a.id !== 'string') return errs.push(`${at} must be an object with a string "id"`);
    if (!VERDICTS.includes(a.verdict)) errs.push(`${at}.verdict must be "agree" or "doubt"`);
    if (a.why !== undefined && typeof a.why !== 'string') errs.push(`${at}.why must be a string`);
    if (a.context !== undefined && typeof a.context !== 'string') errs.push(`${at}.context must be a string`);
    if (a.verdict === 'doubt' && !nonEmpty(a.why)) errs.push(`${at} is a doubt, so it needs "why": briefly, why you doubt the comment`);
    if (a.verdict === 'doubt' && nonEmpty(a.context)) errs.push(`${at}: "context" goes only on an agree; on a doubt, say why in "why"`);
  });
  return errs;
}

/**
 * Checks the agent's block against the draft and turns it into a plan of mutations.
 * `desired` is `{priority, priorityWhy, brief, body?, comments:[{id,body?,reason?} | {path,line?,side?,start_line?,start_side?,body}
 * | {replyTo,body}], removed?:[{id,reason}]}`. A `path` with no `line` is a comment on the whole file.
 * Neither summary is ever written to GitHub: `body` is the PR summary Liran pastes when he submits (`plan.summary`),
 * `brief` is for him alone (`plan.brief`). A block without one keeps the previous one.
 * `saved` lets a block given earlier (saved, recovered, or from the session) through without a priority or a brief.
 * `audit` (`[{id, verdict:'agree'|'doubt', why?, context?}]`) judges each of Liran's comments: a fresh block has one entry
 * for each it neither edits nor removes. `plan.audit` is the verdicts with their path and line, or null for a block
 * without one (his comments are then not audited). An agree's `context` goes under his text (`withContext`), as an edit;
 * an audit without it removes an earlier one.
 */
// The pr-review skill's severities that block an approval (it writes them as `**Minor**` and so on).
const BLOCKING = /\*\*(?:Critical|Major|Minor)\*\*/;
// A finding rated Minor or worse, as the agent writes it (`⚠️ **Minor** 🟡:`, after any `(line N)`) or as Liran does (`Minor:`).
const RATED = /^\s*(?:\([^)]*\)\s*)?(?:⚠️\s*)?(?:\*\*)?(?:critical|major|minor)\b/i;
// The published findings still waiting on the author: threads from Liran's account, open and on current code, rated
// Minor or worse, that no one else has answered. Not the draft's own (`draftIds`): validateDesired reads those as written.
export const openFindings = (threads, me, draftIds = new Set()) => threads
  .filter((t) => !t.isResolved && !t.isOutdated && t.comments.nodes.length && t.comments.nodes.every((c) => c.author?.login === me)
    && !draftIds.has(t.comments.nodes[0].id) && RATED.test(ownText(t.comments.nodes[0].body)))
  .map((t) => ({ id: t.id, path: t.path, line: t.line ?? t.originalLine }));
// The external comments on a PR: review threads anyone but Liran, a bot or an ignored author took part in, and
// their issue comments and submitted reviews with a body. `issueComments` and `reviews` are REST rows, `threads`
// the GraphQL review threads. Ids are the thread's, or the comment's or review's node id.
export function externalOf({ issueComments = [], reviews = [], threads = [] }, opts) {
  const theirs = (login, type) => !!login && !ignored(login, opts) && !isBot({ author: login, authorType: type });
  const out = [];
  for (const t of threads) {
    const cs = t.comments.nodes;
    const by = cs.find((c) => theirs(c.author?.login));
    if (!by) continue;
    out.push({ id: t.id, kind: 'thread', author: by.author.login, path: t.path, line: t.line ?? t.originalLine ?? null,
      quote: cs.map((c) => `**${c.author?.login ?? 'ghost'}**: ${c.body}`).join('\n'), at: Math.max(...cs.map((c) => Date.parse(c.createdAt))) });
  }
  for (const c of issueComments) {
    if (theirs(c.user?.login, c.user?.type)) out.push({ id: c.node_id, kind: 'issue', author: c.user.login, quote: c.body, at: Date.parse(c.updated_at ?? c.created_at) });
  }
  for (const r of reviews) {
    if (r.state !== 'PENDING' && nonEmpty(r.body) && theirs(r.user?.login, r.user?.type)) out.push({ id: r.node_id, kind: 'review', author: r.user.login, quote: r.body, at: Date.parse(r.submitted_at) });
  }
  return out;
}

const TAKES = ['change', 'no-change'];

// `loop` (loop mode: Liran's own PR with a fixer): `externalIds`, the external comments the reviewer may judge, and
// `externalThreads`, the external reviewers' threads, which it never replies to itself.
export function validateDesired(desired, tagged, threadIds, anchors, previousSummary = '', { saved = false, previousBrief = '', openFindings = [], loop = null } = {}) {
  const shape = shapeErrors(desired, saved);
  if (shape.length) return { ok: false, errors: shape };
  const errors = [];
  if (!loop && desired.external !== undefined) return { ok: false, errors: ['"external" is only for loop mode'] };
  const seen = new Set();
  const once = (id) => (seen.has(id) ? (errors.push(`comment ${id} appears more than once in comments/removed`), false) : seen.add(id));
  const byId = new Map(tagged.comments.map((c) => [c.id, c]));
  const kept = new Set();
  const plan = { summary: '', brief: '', deletes: [], edits: [], threads: [], replies: [], liranChanges: [], audit: null };
  const touched = new Set(); // Liran's comments the block edits or removes: those take no audit entry
  const hunkOf = (path, side, line) => anchors.get(path)?.[side]?.get(line);
  const change = (c, action, reason, after) =>
    plan.liranChanges.push({ id: c.id, path: c.path, line: c.line ?? c.originalLine, action, reason, before: c.body, after });

  for (const [i, e] of desired.comments.entries()) {
    if ('id' in e) {
      if (!once(e.id)) continue;
      const c = byId.get(e.id);
      if (!c) { errors.push(`unknown comment id ${e.id}`); continue; }
      kept.add(e.id);
      if (e.line !== undefined) {
        if (!/^L\d+$/.test(c.id)) { errors.push(`comment ${c.id}: only the loop's own comments can move lines`); continue; }
        const side = e.side ?? c.side ?? 'RIGHT';
        if (hunkOf(c.path, side, e.line) === undefined) { errors.push(`comment ${c.id}: line ${e.line} of ${c.path} is not in diff.patch`); continue; }
        const range = e.start_line != null && e.start_line < e.line && (e.start_side ?? side) === side && hunkOf(c.path, side, e.start_line) === hunkOf(c.path, side, e.line);
        plan.edits.push({ id: c.id, body: e.body ?? c.body, line: e.line, side, startLine: range ? e.start_line : null, startSide: range ? side : null });
        continue;
      }
      if (e.body === undefined || e.body === c.body) continue;
      if (c.origin === 'agent') { plan.edits.push({ id: c.id, body: e.body }); continue; }
      if (!nonEmpty(e.reason)) { errors.push(`editing ${c.origin} comment ${c.id} needs a reason`); continue; }
      touched.add(c.id);
      plan.edits.push({ id: c.id, body: e.body });
      change(c, 'edited', e.reason, e.body);
    } else if ('replyTo' in e) {
      if (loop?.externalThreads.has(e.replyTo)) errors.push(`replyTo ${e.replyTo} is an external reviewer's thread: in loop mode, put your take in "external"`);
      else if (threadIds.has(e.replyTo)) plan.replies.push({ threadId: e.replyTo, body: e.body });
      else errors.push(`unknown thread ${e.replyTo}`);
    } else {
      // ponytail: a file with no hunk (binary, or renamed unchanged) can't take a comment; list such files from the diff if one needs it.
      if (!anchors.has(e.path)) {
        errors.push(`comments[${i}]: ${e.path} is not in diff.patch; put it on the most relevant file in the diff, on a line or as a file-level comment ("path" with no "line")`);
        continue;
      }
      const file = (body) => plan.threads.push({ path: e.path, subjectType: 'FILE', body });
      if (e.line == null) { file(e.body); continue; }
      const side = e.side ?? 'RIGHT';
      const h = hunkOf(e.path, side, e.line);
      // A line not in the diff: the comment goes on its file, saying which line.
      if (h === undefined) {
        const at = e.start_line != null && e.start_line < e.line ? `lines ${e.start_line}-${e.line}` : `line ${e.line}`;
        file(`(${side === 'LEFT' ? 'old ' : ''}${at}) ${e.body}`);
        continue;
      }
      // A range GitHub would reject (backwards, across sides or across hunks) becomes a one-line comment.
      const range = e.start_line != null && e.start_line < e.line && (e.start_side ?? side) === side
        && hunkOf(e.path, side, e.start_line) === h;
      plan.threads.push({ path: e.path, line: e.line, side, body: e.body, startLine: range ? e.start_line : null, startSide: range ? side : null });
    }
  }

  for (const r of desired.removed ?? []) {
    if (!once(r.id)) continue;
    const c = byId.get(r.id);
    if (!c || c.origin === 'agent') errors.push(`removed ${r.id} is not one of Liran's comments`);
    else if (!nonEmpty(r.reason)) errors.push(`removing ${r.id} needs a reason`);
    else { kept.add(r.id); touched.add(r.id); plan.deletes.push(r.id); change(c, 'removed', r.reason, ''); }
  }
  const audit = desired.audit ?? (saved ? null : []);
  if (audit) {
    plan.audit = [];
    const audited = new Set();
    for (const [i, a] of audit.entries()) {
      const c = byId.get(a.id);
      if (!c || c.origin === 'agent') { errors.push(`audit[${i}]: ${a.id} is not one of Liran's comments in pending-review.json`); continue; }
      if (audited.has(a.id)) { errors.push(`audit[${i}]: comment ${a.id} is audited more than once; give it one entry`); continue; }
      audited.add(a.id);
      if (touched.has(a.id)) {
        errors.push(`comment ${a.id} is both audited and edited or removed: to add context, keep his text and put it in the audit's "context"; to change or remove his comment, give a reason and leave it out of "audit"`);
        continue;
      }
      plan.audit.push({ id: c.id, path: c.path, line: c.line ?? c.originalLine, verdict: a.verdict, why: a.why ?? '' });
      // The context goes under his text; each audit replaces the last one's, and a doubt or an agree without one removes it.
      const now = tagged.withContext?.[c.id] ?? c.body;
      const body = withContext(c.body, a.verdict === 'agree' ? a.context : '');
      if (body === now) continue;
      plan.edits.push({ id: c.id, body });
      change({ ...c, body: now }, 'edited', body === c.body ? 'AI-added context removed' : 'AI-added context', body);
    }
    if (!saved) {
      for (const c of tagged.comments) {
        if (c.origin === 'agent' || audited.has(c.id) || touched.has(c.id)) continue;
        errors.push(`"audit" needs an entry for ${c.origin} comment ${c.id} (${c.path}${c.line == null ? '' : `:${c.line}`}): {"id": "${c.id}", "verdict": "agree" or "doubt", ...}`);
      }
    }
  }
  if (loop) {
    if (!Array.isArray(desired.external)) errors.push('loop mode needs "external": one {"id", "take", "note"} for each external comment that still needs a response, [] when none does');
    else {
      plan.external = [];
      const judged = new Set();
      for (const [i, x] of desired.external.entries()) {
        if (!isObj(x) || !loop.externalIds.has(x.id)) { errors.push(`external[${i}]: ${x?.id} is not an external comment in discussion.md`); continue; }
        if (judged.has(x.id)) { errors.push(`external[${i}]: ${x.id} appears more than once`); continue; }
        judged.add(x.id);
        if (!TAKES.includes(x.take)) errors.push(`external[${i}]: "take" must be "change" or "no-change"`);
        if (!nonEmpty(x.note)) errors.push(`external[${i}]: "note" must say what should change, or why no change is needed`);
        plan.external.push({ id: x.id, take: x.take, note: x.note });
      }
    }
  }
  // Omitted agent comments are deleted; omitted liran-* comments are left alone.
  for (const c of tagged.comments) if (c.origin === 'agent' && !kept.has(c.id)) plan.deletes.push(c.id);

  // Approved means nits and suggestions only: a finding the pr-review skill rates Minor or worse, left in the draft, says otherwise.
  if (desired.agentApproved === true) {
    const edits = new Map(plan.edits.map((x) => [x.id, x.body]));
    const draft = [...tagged.comments.filter((c) => (kept.has(c.id) || c.origin !== 'agent') && !plan.deletes.includes(c.id)).map((c) => ({ ...c, body: edits.get(c.id) ?? c.body })),
      ...plan.threads, ...plan.replies.map((r) => ({ ...r, path: `thread ${r.threadId}` }))];
    const open = draft.filter((x) => BLOCKING.test(x.body)).map((x) => `${x.path}${x.line == null ? '' : `:${x.line}`}`);
    if (open.length) errors.push(`"agentApproved" is true, but the draft has a Minor or worse finding (${open.join(', ')}): approved means nits and suggestions only. Set it to false while such a finding stands`);
    const waiting = openFindings.map((t) => `thread ${t.id} at ${t.path}${t.line == null ? '' : `:${t.line}`}`);
    if (waiting.length) errors.push(`"agentApproved" is true, but published findings rated Minor or worse are still open with no answer from the author (${waiting.join(', ')}): set it to false until they are addressed`);
  }
  // A block with no `body` (or `brief`) keeps the last one: sessions briefed before it existed were told to omit it.
  plan.summary = desired.body ?? previousSummary;
  plan.brief = desired.brief ?? previousBrief;

  return errors.length ? { ok: false, errors } : { ok: true, plan };
}

// A saved answer applied later: the comments it edits or removes must still read as they did when the
// agent saw them (`seen`: id -> body), or the answer would overwrite what Liran wrote since.
export function staleEdits(desired, seen, tagged) {
  const live = new Map(tagged.comments.map((c) => [c.id, c.body]));
  // An audited comment too: its verdict was on the text the agent saw.
  const ids = [...desired.comments.filter((x) => 'id' in x && x.body !== undefined).map((x) => x.id), ...(desired.removed ?? []).map((x) => x.id),
    ...(desired.audit ?? []).map((x) => x.id)];
  return ids.filter((id) => live.has(id) && live.get(id) !== seen?.[id]).map((id) => `comment ${id} changed since that answer`);
}

const quote = (s) => s.split('\n').map((l) => `> ${l}`).join('\n');

// What goes in the log: every change to something Liran wrote, with the reason.
export function changeLogSection(plan, at, runLabel) {
  const items = plan.liranChanges.map((c) => ({ ...c, title: `${c.line == null ? `${c.path} (file)` : `${c.path}:${c.line}`} — ${c.action}` }));
  if (!items.length) return '';
  const parts = items.map((c) =>
    [`### ${c.title}`, `Reason: ${c.reason}`, 'Before:', quote(c.before), ...(c.after ? ['After:', quote(c.after)] : [])].join('\n'));
  return `## ${at.toISOString()} — ${runLabel}\n\n${parts.join('\n\n')}\n`;
}

// The one-time release of entries held by the old "update body" bug (GitHub refuses to set the body of a
// pending review that has none): only the review and threads had landed, so a re-run is safe. `rebuildPosted`
// has the next run rebuild a missing posted.json from the first backup (see server.mjs).
export function releaseBodyBug(state) {
  for (const e of Object.values(state.prs)) {
    if (e.status !== 'failed' || !/update body"? failed/.test(e.statusDetail ?? '')) continue;
    Object.assign(e, { statusDetail: 'released after the old "update body" failure; retried on a later poll', needsRun: true, rebuildPosted: true });
  }
  return state;
}

const SECRET_KEY = /TOKEN|KEY|SECRET|PASS|CRED|AUTH|URL|HOST/i;

// [name, value] pairs to scan for. `always` are scanned as given; `named` (env and secretFiles entries)
// only under a secret-looking key name and from 8 characters, so a plain word doesn't block every review.
export const secretsToScan = (always, named) => [
  ...always, ...named.filter(([k, v]) => SECRET_KEY.test(k) && typeof v === 'string' && v.length >= 8),
].filter(([, v]) => typeof v === 'string' && v);

// The name of the first secret whose value is in the text, or null. Never the value.
export const findSecrets = (text, secrets) => secrets.find(([, v]) => text.includes(v))?.[0] ?? null;

// [KEY, VALUE] of `KEY=VALUE` / `export KEY=VALUE` lines in a shell env file, with matching surrounding quotes stripped.
export function envFileEntries(text) {
  return [...text.matchAll(/^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)=(.*)$/gm)]
    .map((m) => [m[1], m[2].trim().replace(/^(["'])(.*)\1$/, '$2')])
    .filter(([, v]) => v);
}
