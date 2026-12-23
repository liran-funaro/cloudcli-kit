/* PR Reviews tab: shows what the pr-review backend (server.mjs) knows. Renders
   GET status every 30 s while mounted; Refresh (POST poll) polls GitHub now, and
   each row's ⋯ menu holds its actions: Review now (POST run) queues one PR, Apply from session (POST apply) writes the
   newest review block from its session, shown inline in the row, and Publish (POST publish)
   submits a PR's open draft, marked as AI-written, after a confirmation. The chevron left of a row opens its
   summary; one at a time. Open PRs are grouped per repo: waiting,
   pending-review, published-review, approved, then drafts, each group by the agent's priority (P0 first,
   none last), then the newest PR first; merged and closed ones from every repo go last, newest end first. Every string from the server goes in via textContent: PR titles and details
   are written by other people.
   The host calls mount(container, host) on activate, unmount(container) on leave. */

const REFRESH_MS = 30 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const ended = (p) => p.status === 'merged' || p.status === 'closed';
function removal(at) {
  const days = Math.ceil((at - Date.now()) / DAY);
  return days > 1 ? `removed in ${days} days` : days === 1 ? 'removed in 1 day' : 'removed on the next poll';
}

// GitHub's Primer dark colours: the state icons' foregrounds, and the pills' emphasis backgrounds
// (white text on each is at least 4.6:1). Everything else is the app's own variables.
const STATE = { open: '#3fb950', draft: '#9198a1', merged: '#ab7df8', closed: '#f85149' };

const CSS = `
  /* The app's colours are bare HSL channels (\`--popover: 0 0% 12%\`, as shadcn/ui writes them), valid only
     inside hsl(): used directly they are invalid, and a background comes out transparent. */
  :host { display: block; --c-fg: hsl(var(--foreground, 0 0% 93%)); --c-muted: hsl(var(--muted, 0 0% 17%));
    --c-muted-fg: hsl(var(--muted-foreground, 213 7% 60%)); --c-border: hsl(var(--border, 0 0% 18%));
    --c-danger: hsl(var(--destructive, 6 63% 46%)); --c-primary: hsl(var(--primary, 197 71% 52%)); --c-popover: hsl(var(--popover, 0 0% 12%)); }
  .wrap { padding: 12px 16px; font-size: 14px; line-height: 1.4; color: var(--c-fg); }
  .banner { margin: 0 0 10px; padding: 8px 12px; border-radius: 6px; border: 1px solid var(--c-danger);
    background: var(--c-muted); line-height: 1.5; }
  .meta, .err, .empty { color: var(--c-muted-fg); margin: 0 0 10px; }
  .err { color: var(--c-danger); }
  section { margin-bottom: 14px; border: 1px solid var(--c-border); border-radius: 6px; }
  h3 { margin: 0; padding: 6px 10px; font-size: 14px; font-weight: 600; background: var(--c-muted); }
  h3 .count { font-weight: 400; color: var(--c-muted-fg); }
  section .empty { margin: 0; padding: 5px 10px; border-top: 1px solid var(--c-border); }
  .wrap { container-type: inline-size; }
  /* GitHub's list: the expand chevron and the state icon in their own columns, the title and pills as flowing
     text, the meta line under them, and the actions in a ⋯ menu on the right. Details and panels go below. */
  .row { padding: 6px 10px 6px 4px; border-top: 1px solid var(--c-border); display: grid;
    grid-template-columns: 18px 16px minmax(0, 1fr) auto; column-gap: 6px; align-items: start; }
  .exp { grid-column: 1; width: 18px; height: 18px; padding: 0; margin-top: 1px; border: 0; border-radius: 4px; background: none;
    color: var(--c-muted-fg); cursor: pointer; display: grid; place-items: center; }
  .exp:hover { color: var(--c-fg); background: var(--c-muted); }
  .exp svg { transition: transform .12s; }
  .exp[aria-expanded="true"] svg { transform: rotate(90deg); }
  span.exp { cursor: default; }
  svg.state { grid-column: 2; margin-top: 2px; }
  .main { grid-column: 3; min-width: 0; }
  .menu { grid-column: 4; position: relative; }
  .menu > summary { list-style: none; cursor: pointer; padding: 0 6px; border-radius: 6px; border: 1px solid transparent; line-height: 20px;
    color: var(--c-muted-fg); font-weight: 700; letter-spacing: 1px; user-select: none; }
  .menu > summary::-webkit-details-marker { display: none; }
  .menu > summary:hover, .menu[open] > summary { border-color: var(--c-border); color: var(--c-fg); }
  .items { position: absolute; right: 0; top: calc(100% + 2px); z-index: 10; min-width: 170px; padding: 4px; display: flex; flex-direction: column;
    background: var(--c-popover); border: 1px solid var(--c-border); border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0,0,0,.4); }
  .items .act { display: block; text-align: left; padding: 4px 8px; white-space: nowrap; }
  .items .act:hover:not(:disabled) { background: var(--c-muted); border-color: transparent; }
  .row > .sub, .row > .summary, .row > pre { grid-column: 3 / -1; }
  @container (max-width: 560px) { .row > .sub, .row > .summary, .row > pre { grid-column: 2 / -1; } }
  /* A PR the tab badge counts: an unread dot before its title, in Primer accent blue. */
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #4493f8; margin: 0 6px 1px 0; vertical-align: middle; }
  a.title { font-weight: 600; text-decoration: none; overflow-wrap: anywhere; margin-right: 4px; }
  a.title:hover { text-decoration: underline; color: var(--c-primary); }
  .head .pill { display: inline-block; vertical-align: 1px; margin: 1px 4px 1px 0; }
  .info { display: block; }
  .info, .sub { font-size: 13px; }
  .info, .sub { color: var(--c-muted-fg); }
  .pill { padding: 0 7px; border-radius: 999px; font-size: 12px; font-weight: 500; line-height: 18px; white-space: nowrap;
    border: 1px solid var(--c-border); color: var(--c-muted-fg); }
  .pill.approved, .pill.draft, .pill.merged, .pill.closed { color: #fff; border-color: transparent; }
  .pill.approved { background: #238636; }
  .pill.draft { background: #656c76; }
  .pill.merged { background: #8957e5; }
  .pill.closed { background: #da3633; }
  .pill.failed { color: #ff7b72; }
  .pill.pending { color: #d29922; } /* Primer attention, 5.7:1 on #2a2a2a */
  .pill.published { color: #4493f8; } /* Primer accent, 4.6:1 on #2a2a2a */
  .pill.busy { color: var(--c-primary); }
  .pill.running { color: #0d1117; background: #39c5cf; border-color: transparent; font-weight: 600; } /* cyan, 9.6:1 */
  /* The agent's priority: P0 and P1 filled (white on each is 4.6:1), P2 in attention yellow, P3 muted. */
  .pill.prio { font-weight: 600; cursor: help; }
  .pill.unranked { font-weight: 500; border-style: dashed; }
  .pill.p0, .pill.p1 { color: #fff; border-color: transparent; }
  .pill.p0 { background: #da3633; }
  .pill.p1 { background: #bd561d; }
  .pill.p2 { color: #d29922; }
  .pill.effort { cursor: help; }
  .pill.effort.easy { color: #3fb950; } /* Primer success, 5.9:1 on #2a2a2a */
  .pill.effort.hard { color: #d2a8ff; } /* Primer done, 8:1 on #2a2a2a */
  .pill.conflict { color: #ff7b72; } /* 5.7:1 on #2a2a2a */
  .pill.agentok { color: #3fb950; border-color: #238636; } /* Primer success, 5.9:1 on #2a2a2a */
  .act { font: inherit; font-size: 13px; padding: 0 6px; border-radius: 6px; border: 1px solid transparent; background: none;
    color: var(--c-muted-fg); cursor: pointer; text-decoration: none; }
  .act:hover:not(:disabled) { border-color: var(--c-border); color: var(--c-fg); }
  .act:disabled { opacity: .5; cursor: default; }
  a { color: inherit; }
  button.link { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-decoration: underline; }
  button.link:disabled { opacity: .5; cursor: default; text-decoration: none; }
  .meta button { margin-right: 10px; }
  /* The settings panel, in place of the list while it is open. */
  .settings fieldset { margin: 0 0 12px; padding: 6px 12px 10px; border: 1px solid var(--c-border); border-radius: 6px; }
  .settings legend { padding: 0 4px; font-weight: 600; }
  .settings .field { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; margin: 6px 0 0; }
  .settings .field > .name { min-width: 15em; }
  .settings .hint { flex-basis: 100%; color: var(--c-muted-fg); font-size: 12px; }
  .settings input[type="text"], .settings input[type="number"] { font: inherit; color: inherit; background: var(--c-muted);
    border: 1px solid var(--c-border); border-radius: 6px; padding: 1px 6px; }
  .settings input[type="text"] { width: min(100%, 28em); }
  .settings input[type="number"] { width: 6em; }
  .settings .checks { display: flex; flex-wrap: wrap; gap: 4px 14px; }
  .settings code { overflow-wrap: anywhere; }
  .settings .buttons { display: flex; gap: 8px; }
  .settings .buttons button { font: inherit; padding: 2px 12px; border-radius: 6px; border: 1px solid var(--c-border); background: var(--c-muted); color: inherit; cursor: pointer; }
  .settings .buttons button[type="submit"] { border-color: var(--c-primary); }
  .settings .buttons button:disabled { opacity: .5; cursor: default; }
  .applied { margin: 2px 0 0; }
  .summary .hint { margin-top: 6px; }
  .summary .doubts { margin: 4px 0 0; padding-left: 20px; overflow-wrap: anywhere; }
  .summary .part { margin-top: 10px; font-weight: 600; }
  .summary button { margin-top: 4px; }
  .summary textarea { box-sizing: border-box; width: 100%; height: 240px; resize: vertical; color: inherit; border: 0; }
  @supports (field-sizing: content) { .summary textarea { field-sizing: content; height: auto; min-height: 4lh; } } /* as tall as its text, up to max-height */
  pre, .summary textarea { margin: 6px 0 0; padding: 8px 10px; border-radius: 6px; overflow: auto; max-height: 320px;
    background: var(--c-muted); font-family: ui-monospace, SFMono-Regular, monospace; font-size: 13px; white-space: pre-wrap; }
`;

// 16px state glyphs drawn for this tab, stroked in the state colour: [element, attributes].
const GLYPH = {
  open: [['circle', { cx: 8, cy: 8, r: 6 }], ['circle', { cx: 8, cy: 8, r: 2, fill: 'currentColor' }]],
  draft: [['circle', { cx: 8, cy: 8, r: 6, 'stroke-dasharray': '3 2.3' }]],
  merged: [['circle', { cx: 4.5, cy: 3.5, r: 1.75 }], ['circle', { cx: 4.5, cy: 12.5, r: 1.75 }], ['circle', { cx: 11.5, cy: 8, r: 1.75 }],
    ['path', { d: 'M4.5 5.25v5.5M4.5 5.25C4.5 8 7 8 9.75 8' }]],
  closed: [['circle', { cx: 8, cy: 8, r: 6 }], ['path', { d: 'M5.75 5.75l4.5 4.5M10.25 5.75l-4.5 4.5' }]],
};
function svg(tag, attrs) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}
function stateIcon(state) {
  const i = svg('svg', { class: 'state', width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
    'stroke-linecap': 'round', color: STATE[state], 'data-state': state, role: 'img', 'aria-label': state });
  i.append(...GLYPH[state].map(([t, a]) => svg(t, a)));
  return i;
}
// GitHub's mergeStateStatus, where it needs Liran to know: CLEAN, DRAFT, HAS_HOOKS and UNKNOWN show nothing.
const MERGE = {
  DIRTY: ['needs rebase', 'conflict', 'Conflicts with the base branch: the author needs to rebase'],
  BEHIND: ['behind base', 'pending', 'Behind the base branch, which must be up to date to merge'],
  UNSTABLE: ['checks failing', 'pending', 'Mergeable, but some status checks are failing'],
  BLOCKED: ['blocked', '', 'Not mergeable yet: a required review or check is missing'],
};
const runClass = (st) => (/^(merged|closed)$/.test(st) ? st : st === 'failed' ? 'failed' : /^(running|slow)/.test(st) ? 'running' : /^queued/.test(st) ? 'busy'
  : st === 'pending-review' ? 'pending' : st === 'published-review' ? 'published' : '');
// The order inside a repo: waiting (anything not reviewed), pending-review, published-review (and reviewed, with nothing to publish), approved, drafts.
const rank = (p) => (p.draft || p.dependsOn?.length ? 4 : p.approved ? 3 : p.status === 'published-review' || p.status === 'reviewed' ? 2 : p.status === 'pending-review' ? 1 : 0);
// Inside a group: P0 first, a PR with no priority yet last.
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const EFFORTS = ['easy', 'medium', 'hard'];
const prio = (p) => (PRIORITIES.includes(p.priority) ? PRIORITIES.indexOf(p.priority) : PRIORITIES.length);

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

// Opens a session in the app without a reload, as a click on one of CloudCLI's notifications does: the message its
// service worker posts switches to the chat tab and routes to the session. On an address with no service worker
// (plain http other than localhost), the session is routed to through the history API, which the app's router
// follows, and the tab bar's first tab, Chat, is clicked. If the app does not take the message (the page is not at
// a session a moment later), the link loads the page. A modified or middle click keeps the browser's new tab.
function openInApp(ev, id) {
  if (ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  ev.preventDefault();
  const href = ev.currentTarget.getAttribute('href');
  const sw = navigator.serviceWorker;
  if (sw) {
    sw.dispatchEvent(new MessageEvent('message', { data: { type: 'notification:navigate', sessionId: id } }));
    setTimeout(() => { if (!location.pathname.startsWith('/session/')) location.assign(href); }, 300);
    return;
  }
  // The state React Router keeps on each entry, so its back and forward still count right.
  history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx: (history.state?.idx ?? 0) + 1 }, '', href);
  dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  document.querySelector('[role="tablist"] [role="tab"][aria-label^="PR Reviews"]')?.closest('[role="tablist"]')
    ?.querySelector('[role="tab"]')?.click();
}

function build(root, host) {
  const shadow = root.attachShadow({ mode: 'open' });
  const wrap = el('div', { class: 'wrap' });
  shadow.append(el('style', { text: CSS }), wrap);
  const openLogs = new Map(); // key -> log text, so a refresh keeps panels open
  let expanded = null; // the one PR whose summary is open
  let openMenu = null; // the PR whose ⋯ menu is open, kept across refreshes
  let last = null; // the last status, to re-render without a fetch
  let picking = null; // {key, sessions}: the fixer picker open in a row's menu, kept across refreshes
  const applied = new Map(); // key -> the last Apply from session's result or error, kept across refreshes
  let notice = ''; // the last button's error, shown until the next click
  let info = ''; // the last button's result, as notice is its error
  let settings = null; // the settings panel's data while it is open (GET settings); the list waits under it
  let settingsError = '';

  // A button's RPC, then a re-render. A refusal comes back as `{error}`.
  async function act(button, busy, what, call) {
    openMenu = null; // the re-render closes the menu
    button.disabled = true;
    button.textContent = busy;
    notice = info = '';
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
    tr.append(el('pre', { class: 'log', text: text || '(empty)' }));
    openLogs.set(key, text);
  }

  // The agent's doubts on Liran's own pending comments come first: they hold the review. The brief is Liran's own and
  // never goes to GitHub. The PR summary is the review body when the review is published, under the AI disclosure
  // line; an empty one means the comments say it all.
  function showSummary(tr, p) {
    const doubts = p.doubts ?? [];
    const pending = p.pending ?? [];
    const at = (x) => `${x.path}${x.line == null ? '' : `:${x.line}`}`;
    const panel = el('div', { class: 'summary' }, ...(doubts.length ? [el('div', { class: 'part', text: 'Doubts on your comments' }),
      el('ul', { class: 'doubts' }, ...doubts.map((d) => el('li', { text: `${d.path}${d.line == null ? '' : `:${d.line}`}: ${d.why}` })))] : []),
      ...(pending.length ? [el('div', { class: 'part', text: 'In your pending review' }),
      el('ul', { class: 'pending' }, ...pending.map((x) => el('li', { text: `${at(x)} · ${x.who === 'you' ? 'yours' : 'the agent\'s'}: ${x.text}` })))] : []),
      el('div', { class: 'part', text: 'For you' }),
      p.brief ? el('textarea', { class: 'brief', readonly: '', text: p.brief }) // a textarea, so it can be selected inside the shadow root
        : el('div', { class: 'sub hint', text: 'No brief yet: the next review writes one.' }),
      el('div', { class: 'part', text: 'For the PR' }));
    tr.append(panel);
    if (!p.summary) return panel.append(el('div', { class: 'sub hint', text: 'No PR summary needed: the comments say it all' }));
    const box = el('textarea', { class: 'body', readonly: '', text: p.summary });
    const copy = el('button', { class: 'link', type: 'button', text: 'Copy' });
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(p.summary);
        copy.textContent = 'Copied';
      } catch {
        box.select(); // no clipboard (or refused): select it for a manual copy
        copy.textContent = 'Selected: copy it by hand';
      }
    });
    panel.append(el('div', { class: 'sub hint', text: 'Posted as the review body, under the AI disclosure line, when the review is published.' }), box, copy);
  }

  // One summary open at a time: opening one closes the other.
  function toggleSummary(p) {
    expanded = expanded === p.key ? null : p.key;
    if (last) wrap.replaceChildren(...render(last));
  }

  const chevron = () => {
    const i = svg('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    i.append(svg('path', { d: 'M6 3.5l4.5 4.5L6 12.5' }));
    return i;
  };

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

  // A small action: a link or a button, with its full name as tooltip and accessible label.
  const action = (tag, text, label, props = {}) => el(tag, { class: 'act', title: label, 'aria-label': label, text, ...props });

  // GitHub's compact list: the state icon, then the title with its pills and the meta line under it, the actions on the right
  // The status detail, a result and any open panel go below it.
  function row(p) {
    const tr = el('div', { class: 'row' });
    const line = el('div', { class: 'head' });
    if (p.needsYou) line.append(el('span', { class: 'dot', role: 'img', title: 'Needs you: counted in the tab badge', 'aria-label': 'Needs you' }));
    line.append(el('a', { class: 'title', href: p.prUrl, target: '_blank', rel: 'noopener', text: p.title }));
    const info = el('span', { class: 'info' }, el('span', { class: 'num', text: `#${p.number}` }),
      ` · ${ended(p) ? `${p.repo} · ` : ''}by ${p.author}`);
    if (p.fixer) info.append(` · fixer: ${p.fixer.name}`);
    if (p.lastRunAt) info.append(` · last run ${fmt(p.lastRunAt)}`);
    if (p.nextRunAt) info.append(` · next run after ${fmt(p.nextRunAt)}`);
    if (ended(p) && p.removeAt) info.append(` · ${removal(p.removeAt)}`);
    // Every open PR shows its priority, or P? until it has one; the reason is its tooltip and label.
    const ranked = PRIORITIES.includes(p.priority);
    const why = ranked ? p.priorityWhy || '' : `Not ranked yet: the agent ranks it ${p.rankSoon ? 'shortly' : 'on its next review'}`;
    if (ranked || !ended(p)) {
      const text = ranked ? p.priority : 'P?';
      line.append(el('span', { class: `pill prio ${ranked ? p.priority.toLowerCase() : 'unranked'}`, text, title: why, 'aria-label': why ? `${text}: ${why}` : text }));
    }
    // How much focus the review takes, its reason as tooltip; none until the agent judges it.
    if (EFFORTS.includes(p.effort) && !ended(p)) {
      const label = `Review effort: ${p.effort}${p.effortWhy ? `. ${p.effortWhy}` : ''}`;
      line.append(el('span', { class: `pill effort ${p.effort}`, text: p.effort, title: label, 'aria-label': label }));
    }
    if (p.approved) line.append(el('span', { class: 'pill approved', text: 'Approved' }));
    if (p.agentApproved) line.append(el('span', { class: 'pill agentok', text: 'agent-approved', title: 'The agent would approve it as it stands. Review it yourself before you approve: the plugin never approves.' }));
    const merge = !ended(p) && MERGE[p.mergeState];
    if (merge) line.append(el('span', { class: `pill merge ${merge[1]}`.trim(), text: merge[0], title: merge[2] }));
    if (p.draft) line.append(el('span', { class: 'pill tag draft', text: 'draft' }));
    // Not ready for Liran: built on another PR. The agent reviews only its own commits.
    if (!ended(p)) for (const d of p.dependsOn ?? []) {
      const tip = d.open ? `Not ready: it carries the commits of #${d.number}, which is not merged. The agent reviews only this PR's own commits; review it yourself once #${d.number} merges and this PR is rebased.`
        : `Not ready: #${d.number} is no longer open, but this PR still carries its commits. Review it yourself once it is rebased.`;
      line.append(el('a', { class: 'pill tag draft', href: `https://github.com/${p.repo}/pull/${d.number}`, target: '_blank', rel: 'noopener',
        text: d.open ? `depends on #${d.number}` : `rebase after #${d.number}`, title: tip, 'aria-label': tip }));
    }
    if (p.mode === 'default') line.append(el('span', { class: 'pill tag', text: 'read-only' }));
    if (p.mode === 'auto') line.append(el('span', { class: 'pill tag', text: 'auto' }));
    if (p.imported) line.append(el('span', { class: 'pill tag', text: 'imported' }));
    line.append(el('span', { class: `pill run ${runClass(p.status)}`.trim(), text: p.status }));
    // The summary behind a chevron, the actions behind ⋯.
    const hasSummary = !!(p.summary || p.brief || p.doubts?.length || p.pending?.length);
    let exp = el('span', { class: 'exp' });
    if (hasSummary) {
      const label = expanded === p.key ? 'Hide summary' : 'Show summary';
      exp = el('button', { class: 'exp', type: 'button', title: label, 'aria-label': label, 'aria-expanded': String(expanded === p.key) }, chevron());
      exp.addEventListener('click', () => toggleSummary(p));
    }
    const acts = el('div', { class: 'items' });
    const menu = el('details', { class: 'menu' }, el('summary', { title: 'Actions', 'aria-label': `Actions for #${p.number}` }, '⋯'), acts);
    if (openMenu === p.key) menu.open = true;
    menu.addEventListener('toggle', () => {
      if (menu.open) {
        openMenu = p.key;
        for (const m of wrap.querySelectorAll('details.menu[open]')) if (m !== menu) m.open = false;
      } else if (openMenu === p.key) openMenu = null;
    });
    const session = (label, id) => {
      const a = action('a', label, label, { href: `/session/${encodeURIComponent(id)}` });
      a.addEventListener('click', (ev) => openInApp(ev, id));
      return a;
    };
    if (p.sessionId) acts.append(session('Open session', p.sessionId));
    if (p.earlierSessionId) acts.append(session('Earlier session', p.earlierSessionId));
    if (p.liranChanges > 0) {
      const label = `${p.liranChanges} of your comments changed`;
      const b = action('button', `Log: ${label}`, label, { type: 'button' });
      b.addEventListener('click', () => { menu.open = false; toggleLog(p.key, tr); });
      acts.append(b);
    }
    if (p.sessionId && !ended(p)) {
      const b = action('button', 'Apply from session', 'Apply from session', { type: 'button' });
      b.disabled = /^(running|slow|merged|closed|skipped|queued)/.test(p.status);
      b.addEventListener('click', async () => {
        openMenu = null;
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
      acts.append(b);
    }
    if (p.publishable && !ended(p)) {
      // The open draft goes out under Liran's account, so he confirms it, naming the PR.
      const pub = action('button', 'Publish to GitHub', 'Publish to GitHub', { type: 'button' });
      pub.disabled = /^(running|slow|queued)/.test(p.status);
      pub.addEventListener('click', () => {
        if (!confirm(`${p.repo}#${p.number}: ${p.title}\n\nPublish this review to GitHub from your account, with the bot marks?`)) return;
        act(pub, 'Publishing…', 'publish', () => host.rpc('POST', 'publish', { key: p.key }));
      });
      acts.append(pub);
    }
    if (p.authorBlocked) {
      // Neither trusted nor allowed: no agent work until Liran allows the author, and then for all their PRs.
      const allow = action('button', `Allow ${p.author}`, `Allow ${p.author} and review`, { type: 'button' });
      allow.disabled = /^(merged|closed)/.test(p.status);
      allow.addEventListener('click', () => {
        if (!confirm(`${p.author} is ${p.association} in ${p.repo}, so their PRs start no review.\n\nAllow them? This PR and their other PRs are reviewed from now on, read-only and held for your Publish. Settings > Lists has the allowed authors.`)) return;
        act(allow, `Allow ${p.author}`, 'allow the author', () => host.rpc('POST', 'run', { key: p.key }));
      });
      acts.append(allow);
    } else if (p.status === 'skipped') {
      // Rule 2 skipped it: its own Claude files would load in the session. Liran may allow them as they are now.
      const files = p.statusDetail.replace(/^PR changes Claude settings: /, '');
      const any = action('button', 'Review anyway', 'Review anyway', { type: 'button' }); // the dialog names the files
      any.addEventListener('click', () => {
        if (!confirm(`This PR changes Claude's own files: ${files}\n\nThe review session would load the PR's versions (instructions, and any hooks or permissions in them). Allow them as they are now and review it? Later commits run without asking while these files stay as they are.`)) return;
        act(any, 'Review anyway', 'queue the review', () => host.rpc('POST', 'run', { key: p.key, allowClaude: true }));
      });
      acts.append(any);
    } else {
      const now = action('button', 'Review now', 'Review now', { type: 'button' });
      now.disabled = /^(running|slow|merged|closed|queued)/.test(p.status);
      now.addEventListener('click', () => act(now, 'Review now', 'queue the review', () => host.rpc('POST', 'run', { key: p.key })));
      acts.append(now);
    }
    // The fix loop, on his own PRs: a session of his gets the review's comments, and its hand-off starts the next review.
    if (p.mine && !ended(p)) {
      const label = p.fixer ? 'Change fixer…' : 'Assign fixer…';
      const pickB = action('button', label, label, { type: 'button' });
      pickB.addEventListener('click', async () => {
        let r;
        try {
          r = await host.rpc('GET', `sessions?key=${encodeURIComponent(p.key)}`);
        } catch (e) {
          r = { error: `could not list your sessions: ${e?.message || e}` };
        }
        if (r?.error) notice = String(r.error);
        picking = r?.error ? null : { key: p.key, sessions: r?.sessions ?? [] };
        openMenu = p.key;
        if (last) wrap.replaceChildren(...render(last));
      });
      acts.append(pickB);
      if (picking?.key === p.key) {
        for (const x of picking.sessions) {
          const b = action('button', '', `Assign ${x.name}`, { type: 'button' });
          b.append(el('span', { text: x.name }), el('span', { class: 'meta', text: ` ${x.folder}` }));
          b.addEventListener('click', () => { picking = null; act(b, 'Assigning…', 'assign the fixer', () => host.rpc('POST', 'fixer', { key: p.key, sessionId: x.sessionId })); });
          acts.append(b);
        }
        if (!picking.sessions.length) acts.append(el('span', { class: 'meta', text: 'no sessions of yours' }));
      }
      if (p.fixer) {
        const un = action('button', 'Unassign fixer', 'Unassign fixer', { type: 'button' });
        un.addEventListener('click', () => {
          if (!confirm(`Stop the fix loop on #${p.number}? ${p.fixer.name} gets no more requests; its pending comments stay as they are.`)) return;
          act(un, 'Unassigning…', 'unassign the fixer', () => host.rpc('POST', 'fixer', { key: p.key, sessionId: null }));
        });
        acts.append(un);
      }
      if (p.fixReplies > 0) {
        const pub = action('button', `Publish replies (${p.fixReplies})`, 'Publish replies to external reviewers', { type: 'button' });
        pub.addEventListener('click', () => act(pub, 'Publishing…', 'publish the replies', () => host.rpc('POST', 'publish-replies', { key: p.key })));
        acts.append(pub);
      }
      if (p.fixState === 'paused') {
        const go = action('button', 'Continue fix loop', 'Continue fix loop', { type: 'button' });
        go.addEventListener('click', () => act(go, 'Continuing…', 'continue the fix loop', () => host.rpc('POST', 'fix-continue', { key: p.key })));
        acts.append(go);
      }
    }
    tr.append(exp, stateIcon(ended(p) ? p.status : p.draft ? 'draft' : 'open'), el('div', { class: 'main' }, line, info), menu);
    if (p.statusDetail) tr.append(el('div', { class: 'sub', text: p.statusDetail }));
    const a = applied.get(p.key);
    if (a) tr.append(el('div', { class: a.error ? 'sub err applied' : 'sub applied', text: a.error ?? a.text }));
    if (hasSummary && expanded === p.key) showSummary(tr, p);
    if (openLogs.has(p.key)) showLog(p.key, tr, openLogs.get(p.key));
    return tr;
  }

  const group = (name, counts, rows) => el('section', {}, el('h3', {}, name, el('span', { class: 'count', text: counts.map((c) => ` · ${c}`).join('') })),
    ...(rows.length ? rows : [el('p', { class: 'empty', text: 'no open PRs' })]));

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
    const gear = el('button', { class: 'link', type: 'button', text: 'Settings' });
    gear.addEventListener('click', () => openSettings(gear));
    kids.push(el('p', { class: 'meta' }, refresh, gear, meta.join(' · ')));
    if (notice) kids.push(el('p', { class: 'err', text: notice }));
    if (info) kids.push(el('p', { class: 'meta', text: info }));
    const open = s.prs.filter((p) => !ended(p));
    const repos = [...new Set([...(s.config?.repos ?? []), ...open.map((p) => p.repo)])];
    for (const repo of repos) {
      const prs = open.filter((p) => p.repo === repo);
      const n = (what, f) => { const k = prs.filter(f).length; return k ? [`${k} ${what}`] : []; };
      const counts = [`${prs.length} open`, ...n('pending', (p) => p.status === 'pending-review'),
        ...n('published', (p) => p.status === 'published-review'), ...n('approved', (p) => p.approved)];
      kids.push(group(repo, counts, prs.sort((a, b) => rank(a) - rank(b) || prio(a) - prio(b) || b.number - a.number).map(row))); // newest first, as GitHub lists
    }
    const done = s.prs.filter(ended).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    if (done.length) kids.push(group('Merged and closed', [done.length], done.map(row)));
    return kids;
  }

  // The settings panel: what the config file holds, the API key and the repos aside, which stay in the file.
  const ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'NONE'];
  async function openSettings(button) {
    button.disabled = true;
    notice = info = settingsError = '';
    try {
      settings = await host.rpc('GET', 'settings');
    } catch (e) {
      notice = `could not load the settings: ${e?.message || e}`;
    }
    if (settings) wrap.replaceChildren(...settingsPanel(settings));
    else await load();
  }
  function settingsPanel(d) {
    const s = d.settings;
    const input = (props, value) => { const i = el('input', props); i.value = value; return i; };
    const check = (label, on) => { const i = el('input', { type: 'checkbox' }); i.checked = on; return [i, el('label', {}, i, ` ${label}`)]; };
    const field = (name, control, hint) => el('label', { class: 'field' }, el('span', { class: 'name', text: name }), control, hint && el('span', { class: 'hint', text: hint }));
    const set = (legend, ...kids) => el('fieldset', {}, el('legend', { text: legend }), ...kids);
    const list = (v) => input({ type: 'text' }, v.join(', '));
    const repos = Object.keys(d.repos);
    const skills = repos.map((r) => {
      const from = s.skillsFrom?.[r] ?? 'base';
      const base = el('input', { type: 'radio', name: `skills-${r}`, value: 'base' });
      const pr = el('input', { type: 'radio', name: `skills-${r}`, value: 'pr' });
      const num = input({ type: 'number', min: '1', 'aria-label': `${r}: PR number` }, from === 'base' ? '' : String(from));
      (from === 'base' ? base : pr).checked = true;
      num.addEventListener('input', () => { pr.checked = true; });
      return { r, pr, num, el: el('div', { class: 'field' }, el('span', { class: 'name', text: r }),
        el('label', {}, base, ' its base branch'), el('label', {}, pr, ' open PR #'), num) };
    });
    const [auto, autoLabel] = check('publish a review when it ends', s.autoPublish);
    const poll = input({ type: 'number', min: '1' }, String(s.pollMinutes));
    const perPr = input({ type: 'number', min: '1' }, String(s.perPrMinMinutes));
    const trusted = ASSOCIATIONS.map((a) => [a, ...check(a, s.trustedAssociations.includes(a))]);
    const allowed = list(s.allowAuthors), ignore = list(s.ignoreAuthors), skip = list(s.skipLabels), required = list(s.requiredSkills);
    const save = el('button', { type: 'submit', text: 'Save' });
    const cancel = el('button', { type: 'button', text: 'Cancel' });
    const names = (i) => i.value.split(/[\s,]+/).filter(Boolean);
    const form = el('form', { class: 'settings' },
      el('p', { class: 'meta', text: 'PR Reviews settings' }),
      settingsError && el('p', { class: 'err', text: settingsError }),
      set('Review skills', el('p', { class: 'hint', text: 'Where each repo\'s review skills come from. A PR that is no longer open falls back to the base branch.' }), ...skills.map((x) => x.el)),
      set('Publishing', autoLabel, el('p', { class: 'hint', text: 'Off: every review waits for Publish. A review of your own PR always does.' })),
      set('Schedule', field('Poll every (minutes)', poll), field('At most one run per PR every (minutes)', perPr)),
      set('Trusted authors', el('p', { class: 'hint', text: 'A PR by one of these runs in auto mode: it may build and run tests. Any other runs read-only, and one by an author with no commit in the repo yet is not reviewed until you allow them.' }),
        el('div', { class: 'checks' }, ...trusted.map((t) => t[2]))),
      set('Lists', field('Allowed authors', allowed, 'Not trusted, but allowed: their PRs are reviewed read-only. Allow adds one from a PR\'s row.'),
        field('Ignored authors', ignore, 'Their PRs are not reviewed, and their comments start no run.'),
        field('Skipped labels', skip, 'Repo labels the agent never picks.'),
        field('Required skills', required, 'The skills a run checks the agent invoked. Empty turns the check off.')),
      set('In the config file', el('p', {}, 'Repos: ', ...repos.flatMap((r, i) => [i ? ', ' : '', el('code', { text: `${r} → ${d.repos[r]}` })])),
        el('p', { text: `API key: ${d.apiKeySet ? 'set' : 'not set: create one in Settings > API & Tokens'}.` }),
        el('p', {}, 'These are changed in ', el('code', { text: d.file }), '.')),
      el('div', { class: 'buttons' }, save, cancel));
    cancel.addEventListener('click', () => { settings = null; settingsError = ''; load(); });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      save.disabled = true;
      const given = {
        skillsFrom: Object.fromEntries(skills.map((x) => [x.r, x.pr.checked ? Number(x.num.value) : 'base'])),
        autoPublish: auto.checked, pollMinutes: Number(poll.value), perPrMinMinutes: Number(perPr.value),
        trustedAssociations: trusted.filter((t) => t[1].checked).map((t) => t[0]),
        allowAuthors: names(allowed), ignoreAuthors: names(ignore), skipLabels: names(skip), requiredSkills: names(required),
      };
      let r;
      try {
        r = await host.rpc('POST', 'settings', { settings: given });
      } catch (e) {
        r = { error: `could not save: ${e?.message || e}` };
      }
      if (r?.error) {
        settingsError = String(r.error);
        settings = { ...d, settings: given }; // what he typed stays
        wrap.replaceChildren(...settingsPanel(settings));
        return;
      }
      settings = null;
      settingsError = '';
      info = 'Settings saved.';
      await load();
    });
    return [form];
  }

  let timer = null;
  async function load() {
    if (settings) return; // the open panel keeps what he typed: the list refreshes once it closes
    let kids;
    try {
      last = await host.rpc('GET', 'status');
      kids = render(last);
    } catch (e) {
      kids = [el('p', { class: 'err', text: `could not load status: ${e?.message || e}` })];
    }
    if (timer !== null && !settings) wrap.replaceChildren(...kids); // not after unmount, nor over a panel opened meanwhile
  }
  // A click outside the open ⋯ menu, or Esc, closes it.
  const onClick = (e) => {
    const m = wrap.querySelector('details.menu[open]');
    if (m && !e.composedPath().includes(m)) m.open = false;
  };
  const onKey = (e) => {
    const m = wrap.querySelector('details.menu[open]');
    if (e.key === 'Escape' && m) { m.open = false; m.querySelector('summary').focus(); }
  };
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);
  timer = setInterval(load, REFRESH_MS);
  return { ready: load(), destroy() {
    clearInterval(timer);
    timer = null;
    document.removeEventListener('click', onClick);
    document.removeEventListener('keydown', onKey);
  } };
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
