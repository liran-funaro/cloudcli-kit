// Every side effect of the PR review plugin: GitHub, git, the Agent API, the session database, files.
// Node built-ins only. Failures throw an Error carrying the command's stderr.
//
// GraphQL fields used (confirmed by introspection):
//   PullRequest: id, reviews(states, author, first, last){totalCount, nodes{submittedAt}}, reviewThreads(first)
//   PullRequestReview: id, body, comments(first)
//   PullRequestReviewComment: id, body, path, line, originalLine, startLine, subjectType
//     (no thread id and no diff side on the comment: both come from the thread)
//   PullRequestReviewThread: id, diffSide, startDiffSide, subjectType, comments(first){id}
//   PullRequestReviewThreadSubjectType: LINE or FILE. A FILE comment has null line, originalLine and startLine
//     (its thread says line 1 and diffSide RIGHT, which mean nothing for a file).
//   Repository.pullRequests(states, first, after){number, reviewDecision}: APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or null
//   Inputs: AddPullRequestReviewInput{pullRequestId, commitOID},
//     DeletePullRequestReviewCommentInput{id}, UpdatePullRequestReviewCommentInput{pullRequestReviewCommentId, body},
//     AddPullRequestReviewThreadInput{pullRequestReviewId, path, line, side, startLine, startSide, subjectType, body}
//       (subjectType FILE takes no line or side),
//     AddPullRequestReviewThreadReplyInput{pullRequestReviewId, pullRequestReviewThreadId, body},
//     SubmitPullRequestReviewInput{pullRequestReviewId, pullRequestId, event (non-null PullRequestReviewEvent:
//       COMMENT, APPROVE, REQUEST_CHANGES, DISMISS), body}; its payload has pullRequestReview{id}
import { execFile } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { decisionOf, draftOpen, DISCLOSURE, externalOf, PRIORITIES, PRIORITY_LABELS } from './logic.mjs';

// Hide only the node:sqlite ExperimentalWarning.
const emit = process.emitWarning;
process.emitWarning = (w, ...a) => (/SQLite/i.test(String(w?.message ?? w)) ? undefined : emit.call(process, w, ...a));

export function run(cmd, args, { cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile(cmd, args, { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${cmd} ${args.join(' ')} failed: ${(stderr || err.message).trim()}`));
      resolve(stdout);
    });
    if (input !== undefined) p.stdin.end(input);
  });
}

// ---- GitHub

export const ghJson = async (args) => JSON.parse(await run('gh', args));
export const me = async () => (await run('gh', ['api', 'user', '--jq', '.login'])).trim();
export const ghToken = async () => (await run('gh', ['auth', 'token'])).trim();

// A read that hit a GitHub 5xx (a timeout, a bad gateway) is tried once more after a pause, so one slow
// reply doesn't cost a repo its poll. A write is never retried: a write that got a 5xx may have landed.
export async function retry5xx(f, waitMs = 3000) {
  try {
    return await f();
  } catch (e) {
    if (!/\(HTTP 5\d\d\)/.test(e.message)) throw e;
    await new Promise((r) => setTimeout(r, waitMs));
    return f();
  }
}

// Paginated REST list as one flat array.
const rest = (endpoint) => retry5xx(async () => (await ghJson(['api', endpoint, '--paginate', '--slurp'])).flat());

async function gql(query, variables = {}) {
  const call = () => run('gh', ['api', 'graphql', '--input', '-'], { input: JSON.stringify({ query, variables }) });
  const out = JSON.parse(await (/^\s*mutation/.test(query) ? call() : retry5xx(call)));
  if (out.errors?.length) throw new Error(`graphql failed: ${out.errors.map((e) => e.message).join('; ')}`);
  return out.data;
}

const DECISIONS_Q = `query($owner:String!,$name:String!,$me:String!,$after:String){repository(owner:$owner,name:$name){
  pullRequests(states:OPEN,first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{number mergeStateStatus reviewDecision latestReviews(first:100){nodes{state}}
    pending:reviews(author:$me,states:PENDING,first:1){nodes{body comments{totalCount}}}
    submitted:reviews(author:$me,states:[COMMENTED,CHANGES_REQUESTED,APPROVED],last:1){nodes{submittedAt}}
    approved:reviews(author:$me,states:APPROVED,last:1){nodes{commit{oid}}}
    commits(first:100){nodes{commit{oid}}}}}}}`; // ponytail: a PR's first 100 commits, page them if a stack ever runs longer

// Read-only: each open PR's reviewDecision, and whether `login` has a pending review on it and when they
// last submitted one (ms or null), and its mergeStateStatus, by number. REST carries neither; a pending review is visible to its author only.
export async function reviewDecisions(repo, login) {
  const [owner, name] = repo.split('/');
  const out = new Map();
  for (let after = null; ;) {
    const p = (await gql(DECISIONS_Q, { owner, name, me: login, after })).repository.pullRequests;
    for (const n of p.nodes) {
      const at = n.submitted.nodes[0]?.submittedAt;
      out.set(n.number, { decision: decisionOf(n.reviewDecision, n.latestReviews.nodes.map((r) => r.state)), myPending: draftOpen(n.pending.nodes), mySubmittedAt: at ? Date.parse(at) : null,
        myApprovedSha: n.approved.nodes[0]?.commit?.oid ?? null, mergeState: n.mergeStateStatus, commits: n.commits.nodes.map((c) => c.commit.oid) });
    }
    if (!p.pageInfo.hasNextPage) return out;
    after = p.pageInfo.endCursor;
  }
}

// `login` is whose pending and submitted reviews are looked up: the plugin's own `me`.
export async function listOpenPRs(repo, login) {
  const [prs, decisions] = await Promise.all([rest(`repos/${repo}/pulls?state=open&per_page=100`), reviewDecisions(repo, login)]);
  return prs.map((p) => {
    const d = decisions.get(p.number);
    return {
      repo, number: p.number, nodeId: p.node_id, title: p.title, author: p.user.login, authorType: p.user.type,
      association: p.author_association, draft: p.draft, headSha: p.head.sha, headRef: p.head.ref, baseRef: p.base.ref, baseSha: p.base.sha,
      body: p.body ?? '', labels: (p.labels ?? []).map((l) => l.name), approved: d?.decision === 'APPROVED',
      myPending: !!d?.myPending, mySubmittedAt: d?.mySubmittedAt ?? null, myApprovedSha: d?.myApprovedSha ?? null,
      mergeState: d?.mergeState ?? 'UNKNOWN', commits: d?.commits ?? [], // oldest first
    };
  });
}

// Read-only: whether a PR that left the open list was merged.
export const prHead = async (repo, number) => (await run('gh', ['api', `repos/${repo}/pulls/${number}`, '--jq', '.head.sha'])).trim();
export const prMerged = async (repo, number) => (await run('gh', ['api', `repos/${repo}/pulls/${number}`, '--jq', '.merged'])).trim() === 'true';

export async function listEvents(repo, number) {
  const [ic, rv, rc] = await Promise.all([
    rest(`repos/${repo}/issues/${number}/comments?per_page=100`),
    rest(`repos/${repo}/pulls/${number}/reviews?per_page=100`),
    rest(`repos/${repo}/pulls/${number}/comments?per_page=100`),
  ]);
  const t = (s) => Date.parse(s);
  return [
    ...ic.map((c) => ({ kind: 'issue_comment', author: c.user.login, authorType: c.user.type, at: Math.max(t(c.created_at), t(c.updated_at)) })),
    ...rv.filter((r) => r.state !== 'PENDING').map((r) => ({ kind: 'review', author: r.user.login, authorType: r.user.type, at: t(r.submitted_at) })),
    ...rc.map((c) => ({ kind: 'review_comment', author: c.user.login, authorType: c.user.type, at: Math.max(t(c.created_at), t(c.updated_at)) })),
  ];
}

const THREADS_Q = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){
  reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{id path line originalLine isResolved isOutdated diffSide startDiffSide subjectType
    comments(first:100){nodes{id body createdAt author{login}}}}}}}}`;

// All review threads, paged (oldest first, so the newest are on the last page).
async function threads(repo, number) {
  const [owner, name] = repo.split('/');
  const all = [];
  for (let after = null; ;) {
    const t = (await gql(THREADS_Q, { owner, name, number, after })).repository.pullRequest.reviewThreads;
    all.push(...t.nodes);
    if (!t.pageInfo.hasNextPage) return all;
    after = t.pageInfo.endCursor;
  }
}

export const reviewThreads = threads;
export async function threadIds(repo, number) {
  return new Set((await threads(repo, number)).map((t) => t.id));
}

export async function discussion(repo, number, sinceMs = 0) {
  const [ic, rv, th] = await Promise.all([
    rest(`repos/${repo}/issues/${number}/comments?per_page=100`),
    rest(`repos/${repo}/pulls/${number}/reviews?per_page=100`),
    threads(repo, number),
  ]);
  const mark = (at) => (Date.parse(at) > sinceMs ? ' **new**' : '');
  const quote = (s) => (s || '').split('\n').map((l) => `> ${l}`).join('\n');
  const out = [`# Discussion on ${repo}#${number}`, '', '## Issue comments', ''];
  for (const c of ic) out.push(`### ${c.user.login}, ${c.created_at} (id ${c.node_id})${mark(c.updated_at)}`, quote(c.body), '');
  out.push('## Reviews', '');
  for (const r of rv.filter((x) => x.state !== 'PENDING')) {
    out.push(`### ${r.user.login}, ${r.state}, ${r.submitted_at} (id ${r.node_id})${mark(r.submitted_at)}`, quote(r.body), '');
  }
  out.push('## Review threads', '');
  for (const t of th) {
    out.push(`### Thread ${t.id} — ${t.subjectType === 'FILE' ? `${t.path} (file)` : `${t.path}:${t.line ?? t.originalLine ?? '?'}`}${t.isResolved ? ' (resolved)' : ''}${t.isOutdated ? ' (outdated)' : ''}`);
    for (const c of t.comments.nodes) out.push(`**${c.author?.login ?? 'ghost'}**, ${c.createdAt}${mark(c.createdAt)}`, quote(c.body), '');
  }
  return out.join('\n');
}

// The PR's external comments (logic.mjs externalOf), from the same three sources as discussion().
export async function externalComments(repo, number, opts) {
  const [issueComments, reviews, th] = await Promise.all([
    rest(`repos/${repo}/issues/${number}/comments?per_page=100`),
    rest(`repos/${repo}/pulls/${number}/reviews?per_page=100`),
    threads(repo, number),
  ]);
  return externalOf({ issueComments, reviews, threads: th }, opts);
}

const PENDING_Q = `query($owner:String!,$name:String!,$number:Int!,$me:String!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  reviews(states:PENDING,first:10,author:$me){nodes{id body author{login}
    comments(first:100){nodes{id body path line originalLine startLine subjectType}}}}}}}`;

export async function pendingReview(repo, number, login) {
  const [owner, name] = repo.split('/');
  const pr = (await gql(PENDING_Q, { owner, name, number, me: login })).repository.pullRequest;
  const r = pr.reviews.nodes.find((n) => n.author?.login === login);
  if (!r) return null;
  const byComment = new Map();
  for (const t of await threads(repo, number)) for (const c of t.comments.nodes) byComment.set(c.id, t);
  return {
    id: r.id,
    body: r.body,
    comments: r.comments.nodes.map((c) => {
      const t = byComment.get(c.id);
      if (!t) throw new Error(`pending comment ${c.id} on ${repo}#${number} matches no review thread`);
      return {
        id: c.id, threadId: t.id, path: c.path, line: c.line ?? null, side: t.diffSide,
        startLine: c.startLine ?? null, startSide: c.startLine == null ? null : (t.startDiffSide ?? t.diffSide),
        originalLine: c.originalLine ?? null, subjectType: c.subjectType, body: c.body,
      };
    }),
  };
}

export async function latestSubmittedReviewSha(repo, number, login) {
  const mine = (await rest(`repos/${repo}/pulls/${number}/reviews?per_page=100`))
    .filter((r) => r.user.login === login && r.state !== 'PENDING')
    .sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at));
  return mine.length ? mine.at(-1).commit_id : null;
}

export class PartialWriteError extends Error {
  constructor(message, done, step) {
    super(message);
    this.name = 'PartialWriteError';
    this.done = done;
    this.step = step;
  }
}

// The draft's writes (publishReview below is the other). Additive first, destructive last, so a failure part-way loses nothing:
// review, new threads, replies, edits, deletes. `done` labels are
// `create review`, `thread <path>:<line>` (`thread <path>` on a whole file), `reply <thread>`, `edit <id>`, `delete <id>`.
// The review body is never written: GitHub refuses to set the body of a pending review that has none, and
// drops an API-set body on submit, so the summary stays in the plugin's record for Liran to paste.
// No review is created for a plan with nothing to put in it. `send` is the GraphQL call (check.mjs passes a fake).
export async function applyPlan({ prNodeId, reviewId, headSha, plan, send = gql }) {
  const done = [];
  const step = async (what, query, input) => {
    try {
      const d = await send(query, { input });
      done.push(what);
      return d;
    } catch (e) {
      throw new PartialWriteError(`${what} failed after ${done.length} successful mutation(s): ${e.message}`, done, what);
    }
  };
  if (!reviewId) {
    if (!plan.threads.length && !plan.replies.length) return null;
    const d = await step('create review',
      'mutation($input:AddPullRequestReviewInput!){addPullRequestReview(input:$input){pullRequestReview{id}}}',
      { pullRequestId: prNodeId, commitOID: headSha });
    reviewId = d.addPullRequestReview.pullRequestReview.id;
  }
  for (const t of plan.threads) {
    const file = t.subjectType === 'FILE';
    const input = { pullRequestReviewId: reviewId, path: t.path, body: t.body, ...(file ? { subjectType: 'FILE' } : { line: t.line, side: t.side }) };
    if (!file && t.startLine != null) Object.assign(input, { startLine: t.startLine, startSide: t.startSide });
    const d = await step(file ? `thread ${t.path}` : `thread ${t.path}:${t.line}`,
      'mutation($input:AddPullRequestReviewThreadInput!){addPullRequestReviewThread(input:$input){thread{comments(first:1){nodes{id}}}}}', input);
    t.createdId = d?.addPullRequestReviewThread?.thread?.comments?.nodes?.[0]?.id; // the fix loop's id map (loop.mjs)
  }
  for (const r of plan.replies) {
    const d = await step(`reply ${r.threadId}`, 'mutation($input:AddPullRequestReviewThreadReplyInput!){addPullRequestReviewThreadReply(input:$input){comment{id}}}',
      { pullRequestReviewId: reviewId, pullRequestReviewThreadId: r.threadId, body: r.body });
    r.createdId = d?.addPullRequestReviewThreadReply?.comment?.id;
  }
  for (const e of plan.edits) {
    await step(`edit ${e.id}`, 'mutation($input:UpdatePullRequestReviewCommentInput!){updatePullRequestReviewComment(input:$input){clientMutationId}}',
      { pullRequestReviewCommentId: e.id, body: e.body });
  }
  for (const id of plan.deletes) {
    await step(`delete ${id}`, 'mutation($input:DeletePullRequestReviewCommentInput!){deletePullRequestReviewComment(input:$input){clientMutationId}}', { id });
  }
  return reviewId;
}

// The publish: the bot marks first (each an edit of one comment's body), then the submit, always as a
// COMMENT review with the disclosure body. A mark that lands before a failed submit is harmless: the marks
// are idempotent and the draft stays pending. `send` is the GraphQL call (check.mjs passes a fake).
export async function publishReview({ reviewId, marks, body, send = gql }) {
  for (const m of marks) {
    await send('mutation($input:UpdatePullRequestReviewCommentInput!){updatePullRequestReviewComment(input:$input){clientMutationId}}',
      { input: { pullRequestReviewCommentId: m.id, body: m.body } });
  }
  const submit = (b) => send('mutation($input:SubmitPullRequestReviewInput!){submitPullRequestReview(input:$input){pullRequestReview{id}}}',
    { input: { pullRequestReviewId: reviewId, event: 'COMMENT', ...(b ? { body: b } : {}) } });
  let d;
  try {
    d = await submit(body); // no body when there is no PR summary
  } catch (e) {
    if (body || !/body/i.test(e.message)) throw e;
    d = await submit(DISCLOSURE); // should GitHub want one after all
  }
  return d?.submitPullRequestReview?.pullRequestReview?.id ?? reviewId;
}

// The repo's labels, `[{name, description}]`, for the agent to choose from.
export const repoLabels = async (repo) => (await rest(`repos/${repo}/labels?per_page=100`)).map((l) => ({ name: l.name, description: l.description ?? '' }));

// Adds the priority label unless the PR has one (Liran's or anyone's choice stands), creating it in the repo
// when it is missing, and each of `labels` the PR lacks. It never removes a label. Returns `{ added, kept }`:
// the names added, and the priority label the PR already had (or null). `gh` runs a gh command (check.mjs passes a fake).
export async function labelPR(repo, number, priority, labels = [], gh = (args) => run('gh', args)) {
  const have = JSON.parse(await gh(['api', `repos/${repo}/issues/${number}/labels`, '--jq', '[.[].name]']));
  const has = new Set(have.map((n) => n.toLowerCase()));
  const kept = have.find((n) => PRIORITIES.includes(n.toUpperCase())) ?? null;
  const add = [...new Set([...(kept || !priority ? [] : [priority]), ...labels])]
    .filter((n) => !has.has(n.toLowerCase()) && !(PRIORITIES.includes(n.toUpperCase()) && n !== priority));
  if (!add.length) return { added: [], kept };
  if (add.includes(priority)) {
    const { color, description } = PRIORITY_LABELS[priority];
    try {
      await gh(['api', '-X', 'POST', `repos/${repo}/labels`, '-f', `name=${priority}`, '-f', `color=${color}`, '-f', `description=${description}`]);
    } catch (err) {
      if (!/\(HTTP 422\)/.test(err.message)) throw err; // it exists: gh prints only "Validation Failed (HTTP 422)"
    }
  }
  await gh(['api', '-X', 'POST', `repos/${repo}/issues/${number}/labels`, ...add.flatMap((n) => ['-f', `labels[]=${n}`])]);
  return { added: add, kept };
}

// ---- git

const git = (clone, args, o = {}) => run('git', ['-C', clone, ...args], o);

// With `baseRef`, the base branch's tip comes too (as refs/pr-review/<N>-base), so the merge base exists in a stale clone.
const GH_CREDENTIALS = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'];
export async function fetchHead(clone, repo, number, baseRef) {
  await git(clone, [...GH_CREDENTIALS, 'fetch', '--quiet', '--no-write-fetch-head',
    `https://github.com/${repo}.git`, `+pull/${number}/head:refs/pr-review/${number}`,
    ...(baseRef ? [`+refs/heads/${baseRef}:refs/pr-review/${number}-base`] : [])]);
  return (await git(clone, ['rev-parse', `refs/pr-review/${number}`])).trim();
}

// The org's other repos, for a review that needs to read them. An owner that is a user, not an org, has none here.
export const orgRepos = async (org) =>
  (await rest(`orgs/${org}/repos?per_page=100`)).filter((r) => !r.archived).map((r) => ({ repo: r.full_name, branch: r.default_branch }));

// A plugin-owned copy of `repo` at `branch`'s tip, never one of Liran's checkouts. Shallow, and put back
// exactly on every refresh, so whatever a run changed in it is gone by the next.
export async function refCopy(dir, repo, branch) {
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, '.git'))) await git(dir, ['init', '--quiet']);
  await git(dir, [...GH_CREDENTIALS, 'fetch', '--quiet', '--depth', '1', `https://github.com/${repo}.git`, `refs/heads/${branch}`]);
  await git(dir, ['checkout', '--quiet', '--force', '--detach', 'FETCH_HEAD']);
  await git(dir, ['clean', '-fdxq']);
  return (await git(dir, ['rev-parse', 'HEAD'])).trim();
}

const worktreeOf = (clone, number) => `${clone}.pr-review.${number}`; // matchSession accepts project paths of the form clone + '.'

// Never touch a directory that is not this clone's worktree (Liran has hand-made `<clone>.pr-N` ones).
// A listed worktree whose directory was deleted (prunable) has no realpath; skip it, don't fail.
async function assertWorktreeOf(clone, wt) {
  const listed = (await git(clone, ['worktree', 'list', '--porcelain'])).split('\n\n').flatMap((b) => {
    const p = /^worktree (.*)$/m.exec(b)?.[1];
    if (!p || /^prunable/m.test(b)) return [];
    try { return [fs.realpathSync.native(p)]; } catch { return []; }
  });
  if (!listed.includes(fs.realpathSync.native(wt))) throw new Error(`${wt} exists but is not a worktree of ${clone}`);
}
const trackedChanges = async (wt) => (await git(wt, ['status', '--porcelain', '--untracked-files=no'])).trim() !== '';

export async function ensureWorktree(clone, number, sha) {
  const wt = worktreeOf(clone, number);
  if (!fs.existsSync(wt)) {
    await git(clone, ['worktree', 'add', '--detach', wt, sha]);
    return { path: wt, moved: true, dirty: false };
  }
  await assertWorktreeOf(clone, wt);
  if (await trackedChanges(wt)) return { path: wt, moved: false, dirty: true };
  const was = (await git(wt, ['rev-parse', 'HEAD'])).trim();
  await git(wt, ['checkout', '--detach', sha]);
  return { path: wt, moved: was !== sha, dirty: false };
}

// Removes the plugin's own worktree of PR `number`, unless it holds uncommitted work: tracked changes, or
// untracked files other than the plugin's `.pr-review/` and `.claude/settings.local.json`. Answers
// 'removed', 'kept' (uncommitted work), or 'gone' (there was none). The refs stay: deleteRefs.
export async function removeWorktree(clone, number) {
  const wt = worktreeOf(clone, number);
  if (!fs.existsSync(wt)) return 'gone';
  await assertWorktreeOf(clone, wt);
  const untracked = (await git(wt, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0')
    .filter((f) => f && !f.startsWith('.pr-review/') && f !== '.claude/settings.local.json');
  if (untracked.length || (await trackedChanges(wt))) return 'kept';
  await git(clone, ['worktree', 'remove', '--force', wt]); // --force: the plugin's own untracked files go with it
  return 'removed';
}

// The refs fetchHead wrote for PR `number`; a missing one is no error.
export async function deleteRefs(clone, number) {
  for (const ref of [`refs/pr-review/${number}`, `refs/pr-review/${number}-base`]) await git(clone, ['update-ref', '-d', ref]);
}

export async function ensureExclude(clone, lines) {
  const common = (await git(clone, ['rev-parse', '--git-common-dir'])).trim();
  const file = path.join(path.resolve(clone, common), 'info', 'exclude');
  const have = readText(file, '');
  const missing = lines.filter((l) => !have.split('\n').includes(l));
  if (!missing.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, (have && !have.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n');
}

export const mergeBase = async (clone, a, b) => (await git(clone, ['merge-base', a, b])).trim();

// Paths the commit checked out in `worktree` changes against its merge base with `baseRef`: what the
// session will actually load, which may be behind the PR head when the worktree is dirty.
export async function changedFiles(worktree, baseRef) {
  const base = await mergeBase(worktree, baseRef, 'HEAD');
  const out = await git(worktree, ['diff', '--name-only', '-z', '--no-renames', '--no-relative', base, 'HEAD']);
  return out.split('\0').filter(Boolean);
}
// What each path is at `rev` (the commit checked out in `worktree` by default): "<mode> <object id>" (a symlink or a
// directory has its own mode), or 'deleted'. Equal states are equal files, whatever commit holds them.
export async function fileStates(worktree, paths, rev = 'HEAD') {
  const out = paths.length ? await git(worktree, ['ls-tree', '-z', '--full-tree', rev, '--', ...paths]) : '';
  const at = new Map(out.split('\0').filter(Boolean).map((l) => {
    const [meta, p] = l.split('\t');
    const [mode, , oid] = meta.split(' ');
    return [p, `${mode} ${oid}`];
  }));
  return Object.fromEntries(paths.map((p) => [p, at.get(p) ?? 'deleted']));
}
// The review skills: every skill directory `rev` has, each with its tree id.
export async function skillTrees(worktree, rev) {
  const out = await git(worktree, ['ls-tree', '-z', rev, '--', '.claude/skills/']);
  return out.split('\0').filter(Boolean).map((l) => l.split('\t')).filter(([meta]) => meta.split(' ')[1] === 'tree')
    .map(([meta, dir]) => ({ dir, tree: meta.split(' ')[2] }));
}

// Each of `trees` (from skillTrees) replaces the PR's own copy in `worktree`, in the index too, so the
// session loads the skills Liran chose rather than the PR's. A `.claude` or `.claude/skills` that is a
// symlink is refused: the writes would land outside the worktree. A `.claude/skills` symlink the PR's commit
// tracks (older branches link it to `.bob/skills`) is fine: git swaps the link itself, and restoreSkills puts it back.
export async function overlaySkills(worktree, rev, trees) {
  if (lstat(worktree, '.claude')?.isSymbolicLink()) throw new Error(`.claude is a symlink in ${worktree}`);
  if (lstat(worktree, SKILLS)?.isSymbolicLink() && !(await git(worktree, ['ls-files', '-s', '--', SKILLS])).startsWith('120000 ')) {
    throw new Error(`${SKILLS} is a symlink in ${worktree}`);
  }
  for (const { dir } of trees) {
    await git(worktree, ['rm', '-rfq', '--ignore-unmatch', '--', dir]);
    await git(worktree, ['checkout', rev, '--', dir]);
  }
  return trees;
}

// Undoes overlaySkills: those directories as the commit checked out has them, in the index and on disk.
export async function restoreSkills(worktree, dirs) {
  if (!dirs?.length || !fs.existsSync(worktree)) return;
  await git(worktree, ['reset', '-q', '--', ...dirs]);
  const atHead = (await git(worktree, ['ls-tree', '-z', '--name-only', 'HEAD', '--', ...dirs])).split('\0').filter(Boolean);
  if (atHead.length) await git(worktree, ['checkout', 'HEAD', '--', ...atHead]);
  await git(worktree, ['clean', '-fdq', '--', ...dirs]);
  if (await linkAtHead(worktree) && lstat(worktree, SKILLS)?.isDirectory()) {
    fs.rmSync(path.join(worktree, SKILLS), { recursive: true, force: true }); // what overlaySkills put there: the link's files live elsewhere
    await git(worktree, ['reset', '-q', '--', SKILLS]);
    await git(worktree, ['checkout', 'HEAD', '--', SKILLS]);
  }
}
const SKILLS = '.claude/skills';
const lstat = (worktree, p) => fs.lstatSync(path.join(worktree, p), { throwIfNoEntry: false });
const linkAtHead = async (worktree) => (await git(worktree, ['ls-tree', 'HEAD', '--', SKILLS])).startsWith('120000 ');

export const diff = (clone, from, to) => git(clone, ['diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', from, to]);

export async function reachable(clone, sha) {
  try {
    await git(clone, ['cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

// ---- Agent API

// ponytail: no timeout by design (runs last hours); the caller owns cancellation via the session.
export function runAgent({ url, apiKey, projectPath, sessionId, message, mode, model }) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ projectPath, sessionId, message, permissionMode: mode, model, unattended: true, stream: false });
    const req = http.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-api-key': apiKey },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (e) => resolve({ status: res.statusCode, error: e.message }));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(raw); } catch { /* not JSON */ }
        if (res.statusCode >= 300) return resolve({ status: res.statusCode, error: j?.error ?? j?.message ?? raw });
        const str = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((b) => (typeof b === 'string' ? b : b?.text ?? '')).join('') : '');
        const text = (j?.messages ?? []).map((m) => (typeof m === 'string' ? m : str(m.content) || str(m.text))).join('\n');
        resolve({ status: res.statusCode, sessionId: j?.sessionId, text, aborted: j?.aborted === true });
      });
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.end(body);
  });
}

// Launcher patch 29's session routes: archive or restore, move (the folder chip's move), and remove (the
// sidebar's Delete, transcripts included). `code` is the route's own SESSION_NOT_FOUND on a 404; a 404
// without it, or a 501, means the route isn't there.
function sessionCall({ url, apiKey, sessionId }, method, suffix, payload) {
  return new Promise((resolve) => {
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const req = http.request(`${url}/api/agent/sessions/${encodeURIComponent(sessionId)}${suffix}`, {
      method,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-api-key': apiKey },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (e) => resolve({ status: res.statusCode, error: e.message }));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(raw); } catch { /* not JSON: Express's own 404 page */ }
        resolve({ status: res.statusCode, code: j?.code, error: j?.error ?? raw });
      });
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.end(body);
  });
}
export const archiveSession = (a) => sessionCall(a, 'POST', '/archive', { archived: a.archived });
export const moveSession = (a) => sessionCall(a, 'POST', '/cwd', { folder: a.folder });
export const removeSession = (a) => sessionCall(a, 'DELETE', '');

// ---- Sessions

export async function sessionRows(dbPath = path.join(os.homedir(), '.cloudcli', 'auth.db')) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT session_id, custom_name, project_path, jsonl_path, created_at, updated_at FROM sessions WHERE isArchived = 0 OR isArchived IS NULL').all();
  } finally {
    db.close();
  }
}

// ---- Files

export function readText(p, fallback) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return fallback; }
}
export function readJson(p, fallback) {
  let s;
  try { s = fs.readFileSync(p, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
  return JSON.parse(s);
}
// `mode` for a file only its owner may read (the config holds an API key): the new file has it from the start.
export function writeJsonAtomic(p, obj, mode) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', mode ? { mode } : {});
  fs.renameSync(tmp, p);
}
