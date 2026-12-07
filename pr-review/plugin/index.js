/* PR Reviews tab: shows what the pr-review backend (server.mjs) knows. Renders
   GET status every 30 s while mounted; Refresh (POST poll) polls GitHub now, and
   Review now (POST run) queues one PR, and Apply from session (POST apply) writes the
   newest review block from its session, shown inline in the row. Open PRs are grouped per repo; merged and
   closed ones from every repo go last, newest end first. Every string from the
   server goes in via textContent: PR titles and details are written by other people.
   The host calls mount(container, host) on activate, unmount(container) on leave. */

const REFRESH_MS = 30 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const ended = (p) => p.status === 'merged' || p.status === 'closed';
function removal(at) {
  const days = Math.ceil((at - Date.now()) / DAY);
  return days > 1 ? `removed in ${days} days` : days === 1 ? 'removed in 1 day' : 'removed on the next poll';
}

const CSS = `
  :host { display: block; }
  .wrap { padding: 12px 16px; font-size: 13px; color: var(--foreground, inherit); }
  .banner { margin: 0 0 10px; padding: 8px 12px; border-radius: 6px; border: 1px solid var(--destructive, #c0392b);
    background: var(--muted, rgba(127,127,127,.12)); line-height: 1.5; }
  .meta, .err, .empty { color: var(--muted-foreground, #9aa1ac); margin: 0 0 10px; }
  .err { color: var(--destructive, #c0392b); }
  h3 { margin: 16px 0 6px; font-size: 14px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  td { padding: 6px 8px; border-top: 1px solid var(--border, #262a31); vertical-align: top; }
  td.status { white-space: nowrap; font-weight: 600; }
  .sub { color: var(--muted-foreground, #9aa1ac); font-size: 12px; }
  .tag { margin-left: 6px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--border, #262a31); font-size: 11px; }
  a { color: inherit; text-decoration: underline; }
  button.link { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-decoration: underline; }
  button.link:disabled { opacity: .5; cursor: default; text-decoration: none; }
  .meta button { margin-right: 10px; }
  .applied { margin: 4px 0 0; }
  .summary .hint { margin-top: 6px; }
  .summary button { margin-top: 4px; }
  .summary textarea { box-sizing: border-box; width: 100%; height: 240px; resize: vertical; color: inherit; border: 0; }
  pre, .summary textarea { margin: 6px 0 0; padding: 8px 10px; border-radius: 6px; overflow: auto; max-height: 320px;
    background: var(--muted, rgba(127,127,127,.12)); font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; white-space: pre-wrap; }
`;

const pad = (n) => String(n).padStart(2, '0');
// HH:MM local; "Dec 7 HH:MM" when not today.
function fmt(ms) {
  const d = new Date(ms);
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === new Date().toDateString()) return t;
  return `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()} ${t}`;
}

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') n.textContent = v;
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.filter(Boolean));
  return n;
}

function build(root, host) {
  const shadow = root.attachShadow({ mode: 'open' });
  const wrap = el('div', { class: 'wrap' });
  shadow.append(el('style', { text: CSS }), wrap);
  const openLogs = new Map(); // key -> log text, so a refresh keeps panels open
  const openSummaries = new Set();
  const applied = new Map(); // key -> the last Apply from session's result or error, kept across refreshes
  let notice = ''; // the last button's error, shown until the next click

  // A button's RPC, then a re-render. A refusal comes back as `{error}`.
  async function act(button, busy, what, call) {
    button.disabled = true;
    button.textContent = busy;
    notice = '';
    try {
      const r = await call();
      if (r?.error) notice = String(r.error);
    } catch (e) {
      notice = `could not ${what}: ${e?.message || e}`;
    }
    await load();
  }

  function showLog(key, tr, text) {
    tr.querySelector('pre.log')?.remove();
    tr.children[1].append(el('pre', { class: 'log', text: text || '(empty)' }));
    openLogs.set(key, text);
  }

  // The summary never goes to GitHub (it would be dropped on submit): Liran copies it into "Finish your review".
  function showSummary(tr, text) {
    const box = el('textarea', { readonly: '', text }); // a textarea, so it can be selected inside the shadow root
    const copy = el('button', { class: 'link', type: 'button', text: 'Copy' });
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = 'Copied';
      } catch {
        box.select(); // no clipboard (or refused): select it for a manual copy
        copy.textContent = 'Selected: copy it by hand';
      }
    });
    tr.children[1].append(el('div', { class: 'summary' },
      el('div', { class: 'sub hint', text: 'Paste this into "Finish your review" on GitHub when you submit.' }), box, copy));
  }

  function toggleSummary(p, tr) {
    const open = tr.querySelector('.summary');
    if (open) {
      open.remove();
      openSummaries.delete(p.key);
    } else {
      showSummary(tr, p.summary);
      openSummaries.add(p.key);
    }
  }

  async function toggleLog(key, tr) {
    const open = tr.querySelector('pre.log');
    if (open) {
      open.remove();
      openLogs.delete(key);
      return;
    }
    try {
      showLog(key, tr, (await host.rpc('GET', 'log?key=' + encodeURIComponent(key))).text);
    } catch (e) {
      showLog(key, tr, `could not load the log: ${e?.message || e}`);
    }
  }

  function row(p) {
    const title = el('div', {}, el('a', { href: p.prUrl, target: '_blank', rel: 'noopener', text: `#${p.number} ${p.title}` }));
    if (p.draft) title.append(el('span', { class: 'tag', text: 'draft' }));
    if (p.mode === 'default') title.append(el('span', { class: 'tag', text: 'read-only' }));
    if (p.mode === 'auto') title.append(el('span', { class: 'tag', text: 'auto' }));
    if (p.imported) title.append(el('span', { class: 'tag', text: 'imported' }));
    const sub = el('div', { class: 'sub', text: `${ended(p) ? `${p.repo} · ` : ''}by ${p.author}` });
    if (p.lastRunAt) sub.append(` · last run ${fmt(p.lastRunAt)}`);
    if (p.nextRunAt) sub.append(` · next run after ${fmt(p.nextRunAt)}`);
    if (ended(p) && p.removeAt) sub.append(` · ${removal(p.removeAt)}`);
    const main = el('td', {}, title, sub);
    if (p.statusDetail) main.append(el('div', { class: 'sub', text: p.statusDetail }));
    const links = [];
    if (p.sessionId) links.push(el('a', { href: `/session/${encodeURIComponent(p.sessionId)}`, text: 'Open session' }));
    if (p.earlierSessionId) links.push(el('a', { href: `/session/${encodeURIComponent(p.earlierSessionId)}`, text: 'Earlier session' }));
    const tr = el('tr', {}, el('td', { class: 'status', text: p.status }), main);
    const now = el('button', { class: 'link', type: 'button', text: 'Review now' });
    now.disabled = /^(running|slow|merged|closed|skipped|queued)/.test(p.status);
    now.addEventListener('click', () => act(now, 'Review now', 'queue the review', () => host.rpc('POST', 'run', { key: p.key })));
    links.push(now);
    if (p.sessionId && !ended(p)) {
      const b = el('button', { class: 'link', type: 'button', text: 'Apply from session' });
      b.disabled = /^(running|slow|merged|closed|skipped|queued)/.test(p.status);
      b.addEventListener('click', async () => {
        b.disabled = true;
        b.textContent = 'Applying…';
        let r;
        try {
          r = await host.rpc('POST', 'apply', { key: p.key });
        } catch (e) {
          r = { error: `could not apply: ${e?.message || e}` };
        }
        applied.set(p.key, r?.error ? { error: String(r.error) } : { text: String(r?.result ?? '') });
        await load();
      });
      links.push(b);
    }
    if (p.summary) {
      const b = el('button', { class: 'link', type: 'button', text: 'Summary' });
      b.addEventListener('click', () => toggleSummary(p, tr));
      links.push(b);
    }
    if (p.liranChanges > 0) {
      const b = el('button', { class: 'link', type: 'button', text: `${p.liranChanges} of your comments changed` });
      b.addEventListener('click', () => toggleLog(p.key, tr));
      links.push(b);
    }
    const bar = el('div', { class: 'sub' });
    links.forEach((l, i) => bar.append(i ? ' · ' : '', l));
    main.append(bar);
    const a = applied.get(p.key);
    if (a) main.append(el('div', { class: a.error ? 'sub err applied' : 'sub applied', text: a.error ?? a.text }));
    if (p.summary && openSummaries.has(p.key)) showSummary(tr, p.summary);
    if (openLogs.has(p.key)) showLog(p.key, tr, openLogs.get(p.key));
    return tr;
  }

  function render(s) {
    const kids = [];
    const problems = [...(s.config?.ok ? [] : s.config?.problems ?? ['config problem']), ...(s.pollErrors ?? [])];
    if (problems.length || s.autoPatchMissing || s.sessionPatchMissing) {
      const b = el('div', { class: 'banner' });
      for (const t of problems) b.append(el('div', { text: String(t) }));
      if (s.autoPatchMissing) b.append(el('div', { text: 'CloudCLI patch 28 (allows auto permission mode in the Agent API) is missing: trusted PRs cannot run in auto mode.' }));
      if (s.sessionPatchMissing) b.append(el('div', { text: 'CloudCLI patch 29 (archive, move and remove sessions through the Agent API) is missing: run the kit\'s install.sh, then restart CloudCLI. Merged and closed PRs keep their sessions and worktrees until then.' }));
      kids.push(b);
    }
    const meta = [s.running ? `running: ${s.running}` : 'idle'];
    if (s.lastPollAt) meta.push(`last poll ${fmt(s.lastPollAt)}`);
    if (s.nextPollAt) meta.push(`next poll ${fmt(s.nextPollAt)}`);
    const refresh = el('button', { class: 'link', type: 'button', text: s.polling ? 'polling…' : 'Refresh' });
    refresh.disabled = !!s.polling;
    refresh.addEventListener('click', () => act(refresh, 'polling…', 'poll', () => host.rpc('POST', 'poll')));
    kids.push(el('p', { class: 'meta' }, refresh, meta.join(' · ')));
    if (notice) kids.push(el('p', { class: 'err', text: notice }));
    const open = s.prs.filter((p) => !ended(p));
    const repos = [...new Set([...(s.config?.repos ?? []), ...open.map((p) => p.repo)])];
    for (const repo of repos) {
      const prs = open.filter((p) => p.repo === repo);
      const table = el('table');
      if (prs.length) table.append(...prs.map(row));
      else table.append(el('tr', {}, el('td', { class: 'empty', text: 'no open PRs' })));
      kids.push(el('h3', { text: repo }), table);
    }
    const done = s.prs.filter(ended).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    if (done.length) kids.push(el('h3', { text: 'Merged and closed' }), el('table', {}, ...done.map(row)));
    return kids;
  }

  let timer = null;
  async function load() {
    let kids;
    try {
      kids = render(await host.rpc('GET', 'status'));
    } catch (e) {
      kids = [el('p', { class: 'err', text: `could not load status: ${e?.message || e}` })];
    }
    if (timer !== null) wrap.replaceChildren(...kids); // not after unmount
  }
  timer = setInterval(load, REFRESH_MS);
  return { ready: load(), destroy() { clearInterval(timer); timer = null; } };
}

// Parked on the container: the host re-imports this module per mount.
export async function mount(container, host) {
  container.__prReview?.destroy(); // a second mount must not leak the first timer
  const root = document.createElement('div');
  container.replaceChildren(root);
  container.__prReview = build(root, host);
  await container.__prReview.ready;
}

export function unmount(container) {
  container.__prReview?.destroy();
  delete container.__prReview;
  container.replaceChildren();
}
