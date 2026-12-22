// KIT: the agents pill under the composer, and the map it opens.
//
// Served as /ide-agents.js and linked into index.html by cloudcli-start. The
// pill counts the session's agents and background jobs. Clicking it opens a
// panel listing the jobs (status, type, runtime) and the agents as a tree of
// who spawned whom (model, context tokens, runtime). A job opens its output,
// the tail while it runs and in full on request. An agent opens what it did.
//
// Data comes from /api/kit/agents (agents/kit-agents.js). Every value from the
// transcript is set as text, never as markup: transcript content is untrusted.
(() => {
  'use strict';
  if (window.__kitAgents) return;
  window.__kitAgents = true;

  const POLL_MS = 3000;
  const MAX_DONE = 50;
  // A finished job stays listed this long after it ends, then leaves. (The VS
  // Code extension drops one the moment it ends; a while longer lets you look.)
  const RECENT_MS = 15 * 60 * 1000;
  const state = { sessionId: null, map: null, open: false, view: null, timer: null, viewTimer: null };

  const css = `
.kit-ag-pill,.kit-ag-chip{display:inline-flex;flex:none;align-items:center;gap:6px;height:32px;padding:0 10px;border-radius:8px;
  border:1px solid hsl(var(--border)/.7);background:hsl(var(--background)/.7);color:hsl(var(--muted-foreground));
  box-shadow:0 1px 2px rgba(0,0,0,.05);font-size:12px;white-space:nowrap;cursor:pointer;user-select:none}
.kit-ag-pill:hover,.kit-ag-chip:hover{color:hsl(var(--foreground));border-color:hsl(var(--primary)/.25)}
.kit-ag-pill.kit-ag-alone{margin:6px 0 0 4px}
.kit-ag-dot{width:7px;height:7px;border-radius:50%;background:#9ca3af;flex:none}
.kit-ag-dot.run{background:#22c55e;box-shadow:0 0 0 2px rgba(34,197,94,.25)}
.kit-ag-dot.fail{background:#ef4444}
.kit-ag-panel{position:fixed;z-index:60;width:min(560px,calc(100vw - 32px));max-height:min(60vh,520px);overflow:auto;
  border:1px solid hsl(var(--border));border-radius:10px;background:hsl(var(--popover));color:hsl(var(--popover-foreground));
  box-shadow:0 10px 30px rgba(0,0,0,.18);font-size:13px}
.kit-ag-h{position:sticky;top:0;display:flex;align-items:center;gap:8px;padding:8px 12px;background:hsl(var(--popover));
  border-bottom:1px solid hsl(var(--border));font-weight:600}
.kit-ag-h button{margin-left:auto;background:none;border:0;color:hsl(var(--muted-foreground));cursor:pointer;font-size:12px}
.kit-ag-sec{padding:6px 12px 2px;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:hsl(var(--muted-foreground))}
.kit-ag-row{display:flex;align-items:center;gap:8px;padding:5px 12px;cursor:pointer}
.kit-ag-row:hover{background:hsl(var(--accent))}
.kit-ag-row.static{cursor:default}.kit-ag-row.static:hover{background:none}
.kit-ag-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kit-ag-meta{color:hsl(var(--muted-foreground));font-size:12px;white-space:nowrap}
.kit-ag-tree{color:hsl(var(--muted-foreground));font-family:ui-monospace,monospace;white-space:pre}
.kit-ag-empty{padding:10px 12px;color:hsl(var(--muted-foreground))}
.kit-ag-pre{margin:0;padding:10px 12px;white-space:pre-wrap;word-break:break-word;font:12px/1.45 ui-monospace,monospace}
.kit-ag-act{padding:4px 12px;border-bottom:1px dashed hsl(var(--border))}
.kit-ag-act .t{font-family:ui-monospace,monospace;font-size:12px}
.kit-ag-act .e{color:#ef4444}
.kit-ag-bar{display:flex;gap:8px;padding:8px 12px}
.kit-ag-bar button{border:1px solid hsl(var(--border));background:hsl(var(--card));color:hsl(var(--foreground));
  border-radius:6px;padding:2px 10px;cursor:pointer;font-size:12px}
.kit-ag-stop{flex:none;border:0;background:none;color:hsl(var(--muted-foreground));cursor:pointer;font-size:12px;padding:0 4px;border-radius:4px}
.kit-ag-stop:hover{color:#ef4444;background:hsl(var(--accent))}
.kit-ag-bar .kit-ag-stop.big{border:1px solid #ef4444;color:#ef4444;padding:2px 10px}
.kit-ag-note{padding:6px 12px;color:#ef4444;font-size:12px}
.kit-ag-hold{padding:6px 12px;font-size:12px;color:hsl(var(--muted-foreground));border-bottom:1px solid hsl(var(--border))}
/* The map replaces upstream's background-tasks strip (the purple chips at the top
   of the transcript); the export menu beside it stays. */
.chat-messages-pane > div.sticky > div:first-child > [role="status"]{display:none!important}
/* The steer card, while the turn is blocked in a call: why it waits, and a way out. */
[data-kit-steer-wait]{display:none!important}
.kit-steer-int,.kit-queue-send{margin-top:6px;border:1px solid hsl(var(--primary)/.4);background:hsl(var(--background)/.7);color:hsl(var(--primary));
  border-radius:6px;padding:2px 10px;font-size:12px;cursor:pointer}
.kit-steer-int:hover,.kit-queue-send:hover{background:hsl(var(--primary)/.1)}
.kit-steer-int:disabled,.kit-queue-send:disabled{opacity:.6;cursor:default}
.kit-steer-int:focus-visible,.kit-queue-send:focus-visible{outline:2px solid hsl(var(--primary));outline-offset:2px}
/* The folder chip: where the next turn runs. */
.kit-cwd{position:relative;flex:none;margin-left:6px}
.kit-cwd.kit-cwd-head{margin:0}
/* A session's header: the line under the title (the checkout's name) goes from the
   first paint, and the title block is a row the chip joins, so nothing moves when
   the chip loads. */
.scrollbar-hide .min-w-0>div.truncate.leading-tight.text-muted-foreground[class~="text-[11px]"]{display:none!important}
.scrollbar-hide .min-w-0:has(>div.truncate.leading-tight.text-muted-foreground[class~="text-[11px]"]){display:flex;align-items:center;gap:8px}
.scrollbar-hide .min-w-0:has(>div[class~="text-[11px]"])>h2,.scrollbar-hide .min-w-0:has(>div[class~="text-[11px]"])>input{flex:0 1 auto;min-width:0}
.kit-cwd-head .kit-ag-chip{height:20px;padding:0 6px;border-radius:6px;font-size:11px;box-shadow:none}
.kit-cwd>summary{list-style:none}.kit-cwd>summary::-webkit-details-marker{display:none}
.kit-cwd-now::before{content:"\\1F4C1";margin-right:2px}
.kit-cwd-now:focus-visible{outline:2px solid hsl(var(--primary));outline-offset:2px}
.kit-cwd-missing .kit-cwd-now{color:#d97706;text-decoration:line-through}
.kit-cwd-pending{color:#d97706;font-size:11px}
.kit-cwd-menu{position:fixed;z-index:60;width:min(460px,calc(100vw - 32px));max-height:min(60vh,420px);overflow:auto;padding:6px 0;
  border:1px solid hsl(var(--border));border-radius:10px;background:hsl(var(--popover));color:hsl(var(--popover-foreground));
  box-shadow:0 10px 30px rgba(0,0,0,.18);font-size:13px}
.kit-cwd-list button{display:flex;width:100%;gap:12px;padding:5px 12px;border:0;background:none;color:inherit;text-align:left;cursor:pointer}
.kit-cwd-list button:hover,.kit-cwd-list button:focus-visible{background:hsl(var(--accent))}
.kit-cwd-list button.now{font-weight:600}
.kit-cwd-list .l{flex:0 0 40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kit-cwd-list .b{flex:1;min-width:0;color:hsl(var(--muted-foreground));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kit-cwd-path{display:block;width:calc(100% - 24px);margin:6px 12px 2px;padding:4px 8px;border:1px solid hsl(var(--border));
  border-radius:6px;background:hsl(var(--background));color:hsl(var(--foreground));font:12px ui-monospace,monospace}
.kit-tabs-icons [role="tab"][aria-selected="false"]>span.truncate{display:none!important}
@media (min-width:640px){
  [class~="sm:flex-[1_1_18rem]"]{flex:1 1 0%!important;min-width:12rem!important;max-width:none!important}
  [class~="sm:flex-1"]:has(>div>div.overflow-x-auto>[role="tablist"]){flex:0 1 auto!important}
}`;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  };
  const token = () => { try { return localStorage.getItem('auth-token'); } catch { return null; } };
  const api = async (path, options = {}, sessionId = state.sessionId) => {
    const res = await fetch(`/api/kit/agents/${encodeURIComponent(sessionId)}${path}`, {
      ...options,
      headers: token() ? { Authorization: `Bearer ${token()}` } : {},
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw Object.assign(new Error(body.error || `${res.status}`), { status: res.status });
    }
    return res.json();
  };

  // A stop goes through the runtime's own stop. A 409 means the task is not
  // running any more (claudecodeui#1656: its end never reached the page), so the
  // map is just redrawn: nothing to report, and nothing left to click.
  const stopping = new Set();
  async function stop(kind, id) {
    const key = `${kind}:${id}`;
    if (stopping.has(key)) return;
    stopping.add(key);
    render();
    try {
      await api(`/${kind === 'task' ? 'tasks' : 'agents'}/${encodeURIComponent(id)}/stop`, { method: 'POST' });
    } catch (error) {
      if (error.status !== 409) state.notice = 'The stop did not take. It may have finished already.';
    }
    stopping.delete(key);
    await tick();
    render();
  }
  const stopButton = (kind, item, big) => {
    const busy = stopping.has(`${kind}:${item.id}`);
    const b = el('button', big ? 'kit-ag-stop big' : 'kit-ag-stop', busy ? 'Stopping…' : big ? 'Stop' : '✕');
    b.title = `Stop this ${kind === 'task' ? 'job' : 'agent'}`;
    b.disabled = busy;
    b.addEventListener('click', (e) => { e.stopPropagation(); stop(kind, item.id); });
    return b;
  };
  const dur = (a, b) => {
    if (!a) return '';
    const s = Math.max(0, Math.round(((b ?? Date.now()) - a) / 1000));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  };
  // Time left until a deadline, on the server's clock (the map's `now`).
  const left = (until, m) => dur(m.now, until).replace(/ 0s$/, '');
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  /** What the pill says about time while work runs: the hold first, since it ends the work. */
  function deadline(m, active) {
    if (m.hold) return { text: `${left(m.hold.until, m)} left`, title: `held open until ${clock(m.hold.until)}; then the CLI is let go, and its background work with it` };
    const soon = active.map((t) => t.expiresAt).filter(Boolean).sort((a, b) => a - b)[0];
    return soon ? { text: `ends in ${left(soon, m)}`, title: `a monitor expires at ${clock(soon)}` } : null;
  }
  const toks = (n) => (n == null ? '' : n >= 1000 ? `${Math.round(n / 1000)}k ctx` : `${n} ctx`);
  const shortModel = (m) => (m ? String(m).replace(/^claude-/, '').replace(/^(aws|bedrock)\//, '') : '');
  const dotClass = (status) => `kit-ag-dot${status === 'running' ? ' run' : status === 'failed' ? ' fail' : ''}`;

  /** Running jobs, and the ones that ended recently, newest first. Ages use the server's clock. */
  function jobs(m) {
    const active = m.tasks.filter((t) => t.status === 'running');
    const recent = m.tasks
      .filter((t) => t.status !== 'running' && t.endedAt && m.now - t.endedAt < RECENT_MS)
      .sort((a, b) => b.endedAt - a.endedAt);
    return { active, recent };
  }
  // Working first, then failed, then finished newest first, as the VS Code map sorts them.
  const RANK = { running: 0, failed: 1 };
  const byState = (a, b) => (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2)
    || (a.status === 'running' ? (a.startedAt ?? 0) - (b.startedAt ?? 0) : (b.endedAt ?? 0) - (a.endedAt ?? 0));

  // ------------------------------------------------------------- the pill
  // Beside the token-count pill: upstream's TokenUsageSummary, a button whose
  // first child is its icon badge. Its labels are translated, so it is found by
  // shape. Without one (no token reading yet), the pill sits under the composer.
  const tokenPill = (shell) => [...shell.querySelectorAll('button')]
    .find((b) => b.querySelector(':scope > span[class~="bg-primary/10"] > svg'));

  function pill() {
    const shell = document.querySelector('.chat-composer-shell');
    if (!shell) return null;
    let p = shell.querySelector('.kit-ag-pill');
    if (!p) {
      p = el('div', 'kit-ag-pill');
      p.setAttribute('role', 'button');
      p.tabIndex = 0;
      p.addEventListener('click', toggle);
      p.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    }
    const tok = tokenPill(shell);
    if (tok) {
      if (p.previousElementSibling !== tok) tok.after(p);
      p.classList.remove('kit-ag-alone');
    } else if (p.parentElement !== shell) {
      shell.appendChild(p);
      p.classList.add('kit-ag-alone');
    }
    return p;
  }

  function drawPill() {
    const p = pill();
    if (!p) return;
    const m = state.map;
    const j = m ? jobs(m) : { active: [], recent: [] };
    const agents = m?.agents ?? [];
    p.style.display = agents.length || j.active.length || j.recent.length ? '' : 'none';
    if (!m) return;
    const workingAgents = agents.filter((a) => a.status === 'running').length;
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    // While anything runs, the pill counts what runs; idle, how many agents the session had.
    const running = workingAgents + j.active.length;
    const label = running
      ? [workingAgents && plural(workingAgents, 'agent'), j.active.length && plural(j.active.length, 'job')].filter(Boolean).join(' · ')
      : agents.length ? plural(agents.length, 'agent') : plural(j.recent.length, 'finished job');
    const failed = agents.some((a) => a.status === 'failed') && !running;
    const due = running ? deadline(m, j.active) : null;
    p.title = running ? `Agents or jobs are working${due ? ` · ${due.title}` : ''} · click for the agent map` : 'Click for the agent map';
    p.replaceChildren(el('span', dotClass(running ? 'running' : failed ? 'failed' : 'done')), el('span', null, due ? `${label} · ${due.text}` : label));
  }

  // ------------------------------------------------------------- the panel
  let panel = null;
  function place() {
    const p = pill();
    if (!panel || !p) return;
    const r = p.getBoundingClientRect();
    panel.style.left = `${Math.max(16, Math.min(r.left, window.innerWidth - panel.offsetWidth - 16))}px`;
    panel.style.bottom = `${Math.max(16, window.innerHeight - r.top + 6)}px`;
  }

  function header(title, back) {
    const h = el('div', 'kit-ag-h');
    if (back) {
      const b = el('button', null, '‹ Back');
      b.style.marginLeft = '0';
      b.addEventListener('click', () => { state.view = null; render(); });
      h.append(b);
    }
    h.append(el('span', null, title));
    const x = el('button', null, '✕');
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', close);
    h.append(x);
    return h;
  }

  function renderMap() {
    const m = state.map;
    const out = [header('Agents and background jobs')];
    if (state.notice) { out.push(el('div', 'kit-ag-note', state.notice)); state.notice = null; }
    if (m?.hold) {
      out.push(el('div', 'kit-ag-hold', `Held open for background work · ${left(m.hold.until, m)} left, until ${clock(m.hold.until)}. `
        + 'Then the CLI is let go, and anything still running with it.'));
    }
    const j = m ? jobs(m) : { active: [], recent: [] };
    if (!m || (!m.agents.length && !j.active.length && !j.recent.length)) {
      out.push(el('div', 'kit-ag-empty', 'No agents or background jobs in this session.'));
      return out;
    }
    if (m.agents.length) {
      out.push(el('div', 'kit-ag-sec', 'Agents'));
      const main = el('div', 'kit-ag-row static');
      main.append(el('span', dotClass(m.main.running ? 'running' : 'done')), el('span', 'kit-ag-name', 'Main session'),
        el('span', 'kit-ag-meta', shortModel(m.main.model)), el('span', 'kit-ag-meta', toks(m.main.contextTokens)));
      out.push(main);
      const kids = new Map();
      for (const a of m.agents) {
        const key = m.agents.some((b) => b.id === a.parentId) ? a.parentId : 'main';
        if (!kids.has(key)) kids.set(key, []);
        kids.get(key).push(a);
      }
      for (const list of kids.values()) list.sort(byState);
      const walk = (parent, prefix) => {
        const list = kids.get(parent) ?? [];
        list.forEach((a, i) => {
          const last = i === list.length - 1;
          const row = el('div', 'kit-ag-row');
          row.title = `${a.type} · ${a.toolCalls} tool calls${a.background ? ' · background' : ''}`;
          row.append(el('span', 'kit-ag-tree', `${prefix}${last ? '└─' : '├─'}`), el('span', dotClass(a.status)),
            el('span', 'kit-ag-name', a.name), el('span', 'kit-ag-meta', shortModel(a.model)),
            el('span', 'kit-ag-meta', toks(a.contextTokens)),
            el('span', 'kit-ag-meta', dur(a.startedAt, a.status === 'running' ? null : a.endedAt)));
          if (a.stoppable) row.append(stopButton('agent', a));
          row.addEventListener('click', () => { state.view = { kind: 'agent', id: a.id, name: a.name }; render(); });
          out.push(row);
          walk(a.id, `${prefix}${last ? '   ' : '│  '}`);
        });
      };
      walk('main', '');
    }
    const jobRow = (t) => {
      const row = el('div', 'kit-ag-row');
      row.title = t.summary || t.name;
      row.append(el('span', dotClass(t.status)), el('span', 'kit-ag-name', t.name || t.id),
        el('span', 'kit-ag-meta', t.type), el('span', 'kit-ag-meta', dur(t.startedAt, t.status === 'running' ? null : t.endedAt)));
      if (t.expiresAt) row.append(el('span', 'kit-ag-meta', `ends in ${left(t.expiresAt, m)}`));
      if (t.stoppable) row.append(stopButton('task', t));
      row.addEventListener('click', () => { state.view = { kind: 'task', id: t.id, name: t.name, full: false }; render(); });
      return row;
    };
    if (j.active.length) {
      out.push(el('div', 'kit-ag-sec', `Active jobs · ${j.active.length}`));
      for (const t of j.active) out.push(jobRow(t));
    }
    if (j.recent.length) {
      out.push(el('div', 'kit-ag-sec', `Recently finished · ${j.recent.length}`));
      for (const t of j.recent.slice(0, MAX_DONE)) out.push(jobRow(t));
      if (j.recent.length > MAX_DONE) out.push(el('div', 'kit-ag-empty', `+ ${j.recent.length - MAX_DONE} more`));
    }
    return out;
  }

  async function renderView(v) {
    if (v.kind === 'task') {
      const task = state.map?.tasks.find((t) => t.id === v.id);
      const out = [header(v.name || v.id, true)];
      if (task?.stoppable) { const bar = el('div', 'kit-ag-bar'); bar.append(stopButton('task', task, true)); out.push(bar); }
      try {
        const o = await api(`/tasks/${encodeURIComponent(v.id)}/output${v.full ? '?full=1' : ''}`);
        if (o.truncated) {
          const bar = el('div', 'kit-ag-bar');
          const b = el('button', null, v.full ? `Showing the last 4 MB of ${Math.round(o.size / 1024)} KB` : `Load full output (${Math.round(o.size / 1024)} KB)`);
          if (!v.full) b.addEventListener('click', () => { state.view = { ...v, full: true }; render(); });
          bar.append(b);
          out.push(bar);
        }
        out.push(el('pre', 'kit-ag-pre', o.missing ? '(the output file is gone)' : o.text || '(no output yet)'));
      } catch {
        out.push(el('div', 'kit-ag-empty', task?.summary || 'No output was recorded for this job.'));
      }
      return { out, live: task?.status === 'running' && !v.full };
    }
    const agent = state.map?.agents.find((a) => a.id === v.id);
    const out = [header(v.name || v.id, true)];
    if (agent?.stoppable) { const bar = el('div', 'kit-ag-bar'); bar.append(stopButton('agent', agent, true)); out.push(bar); }
    try {
      const a = await api(`/agents/${encodeURIComponent(v.id)}`);
      for (const e of a.activity) {
        const row = el('div', 'kit-ag-act');
        if (e.kind === 'tool') row.append(el('span', `t${e.error ? ' e' : ''}`, `${e.name}  `), el('span', null, e.summary));
        else row.append(el('span', null, e.text));
        out.push(row);
      }
      if (a.activityCount > a.activity.length) out.push(el('div', 'kit-ag-empty', `… ${a.activityCount - a.activity.length} more entries not shown`));
      if (a.result) { out.push(el('div', 'kit-ag-sec', 'Result')); out.push(el('pre', 'kit-ag-pre', a.result)); }
      if (!a.activity.length && !a.result) out.push(el('div', 'kit-ag-empty', 'Nothing recorded yet.'));
    } catch {
      out.push(el('div', 'kit-ag-empty', 'This agent left no transcript.'));
    }
    return { out, live: agent?.status === 'running' };
  }

  let rendering = 0;
  async function render() {
    if (!state.open) return;
    const ticket = ++rendering;
    clearTimeout(state.viewTimer);
    if (!panel) {
      panel = el('div', 'kit-ag-panel');
      panel.setAttribute('role', 'dialog');
      document.body.append(panel);
    }
    if (!state.view) {
      panel.replaceChildren(...renderMap());
    } else {
      const pre = panel.querySelector('.kit-ag-pre');
      const atBottom = pre ? panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 8 : true;
      const { out, live } = await renderView(state.view);
      if (ticket !== rendering || !state.open) return;
      panel.replaceChildren(...out);
      if (atBottom && state.view.kind === 'task') panel.scrollTop = panel.scrollHeight;
      if (live) state.viewTimer = setTimeout(render, POLL_MS);
    }
    place();
  }

  function toggle() { state.open ? close() : openPanel(); }
  function openPanel() { state.open = true; state.view = null; render(); }
  function close() {
    state.open = false;
    state.view = null;
    clearTimeout(state.viewTimer);
    panel?.remove();
    panel = null;
  }

  // Escape closes the panel and goes no further: in the chat, Escape stops a turn.
  document.addEventListener('keydown', (e) => {
    if (state.open && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (state.open && panel && !panel.contains(e.target) && !e.target.closest?.('.kit-ag-pill')) close();
  }, true);
  window.addEventListener('resize', place);
  window.addEventListener('popstate', () => tick());

  // ------------------------------------------------------------- the steer card
  // A steer is read at the next tool-call boundary, so while the turn is blocked
  // in a long call (a foreground wait on a job) it sits on its card saying "reads
  // it at its next tool call". The card then says which call it waits for. While
  // the turn runs, blocked or not, it offers Interrupt and send: the server stops
  // the turn, and the CLI runs the steer next, in the same process. Upstream's card is React's, so it is only
  // annotated: its own status is hidden by an attribute, the kit's line and
  // button sit beside it, and each pass puts back what a re-render took away.
  const steerCards = () => [...document.querySelectorAll('div[class*="rounded-t-none"][class*="border-primary/30"] span[role="status"]')];
  let interrupting = null; // the session an interrupt was sent for
  let interruptFailedAt = 0;
  function decorateSteer() {
    const waiting = state.map?.main?.waitingOn;
    const running = Boolean(state.map?.main?.interruptible);
    const cards = steerCards();
    // The steer runs in the interrupted process, so the turn goes on: the
    // interrupt is over once its card is gone (read) or no turn runs.
    if (!running || !cards.length) interrupting = null;
    for (const status of cards) {
      const row = status.parentElement;
      const column = row?.parentElement;
      if (!row || !column) continue;
      let line = row.querySelector('.kit-steer-why');
      let button = column.querySelector(':scope > .kit-steer-int');
      const sending = /…|\.\.\./.test(status.textContent || '');
      if (!running || sending) {
        status.removeAttribute('data-kit-steer-wait');
        line?.remove();
        button?.remove();
        continue;
      }
      if (waiting) {
        const text = `· waiting for ${waiting.name} to finish · running ${dur(waiting.since, state.map.now)}`;
        if (!line) { line = el('span', 'kit-steer-why normal-case text-muted-foreground/70'); row.append(line); }
        if (line.textContent !== text) line.textContent = text;
        line.title = `${waiting.label || waiting.name}. The message is read when this call returns.`;
        if (!status.hasAttribute('data-kit-steer-wait')) status.setAttribute('data-kit-steer-wait', '');
      } else {
        status.removeAttribute('data-kit-steer-wait');
        line?.remove();
      }
      if (!button) {
        button = el('button', 'kit-steer-int', 'Interrupt and send');
        button.type = 'button';
        button.addEventListener('click', () => interrupt());
        column.append(button);
      }
      button.title = waiting ? `Stops ${waiting.name} and sends the message now. Background jobs keep running.`
        : 'Stops the turn and sends the message now. Background jobs keep running.';
      const busy = interrupting === state.sessionId;
      button.disabled = busy;
      const label = busy ? 'Interrupting…'
        : Date.now() - interruptFailedAt < 5000 ? 'The interrupt did not take' : 'Interrupt and send';
      if (button.textContent !== label) button.textContent = label;
    }
    decorateQueue();
  }

  // Send now, on the Queued card. Upstream's queue sends "when this finishes",
  // and a turn that ended with background work running counts as unfinished
  // until that work ends, however long it runs. A held process takes a message
  // without stopping the work (patch 10), so the card can send it now.
  const queueCards = () => [...document.querySelectorAll('div[class*="rounded-t-none"][class*="border-dashed"][class*="border-primary/25"]')];
  let queueSending = null; // the session a send was asked for
  let queueFailed = { at: 0, why: '' };
  function decorateQueue() {
    const held = Boolean(state.map?.hold);
    const cards = queueCards();
    if (!held || !cards.length) queueSending = null;
    for (const card of cards) {
      const column = card.querySelector('.min-w-0.flex-1');
      if (!column) continue;
      let button = column.querySelector(':scope > .kit-queue-send');
      if (!held) { button?.remove(); continue; }
      // Files only go in a new run, which stops the work: the send says so,
      // and asks the server for exactly that.
      const files = [...column.querySelectorAll(':scope > p')].some((p) => /^\d+ files? attached$/.test(p.textContent.trim()));
      if (!button) {
        button = el('button', 'kit-queue-send', 'Send now');
        button.type = 'button';
        button.addEventListener('click', () => sendQueued(button.dataset.stop === '1'));
        column.append(button);
      }
      button.dataset.stop = files ? '1' : '';
      const failed = Date.now() - queueFailed.at < 5000;
      button.title = failed ? `Not sent: ${queueFailed.why}.`
        : files ? 'Sends it now as a new turn. Files cannot go into the running session, so this stops its background work.'
          : 'Sends it into the session now, without waiting for its background work. Background jobs keep running.';
      const busy = queueSending === state.sessionId;
      button.disabled = busy;
      const label = busy ? 'Sending…' : failed ? 'Not sent' : files ? 'Send now · stops the background work' : 'Send now';
      if (button.textContent !== label) button.textContent = label;
    }
  }
  async function sendQueued(stop = false) {
    if (queueSending) return;
    const id = state.sessionId;
    queueSending = id;
    decorateQueue();
    try {
      await api(stop ? '/send-queued?stop=1' : '/send-queued', { method: 'POST' }, id);
    } catch (error) {
      queueSending = null;
      queueFailed = { at: Date.now(), why: error.message };
    }
    await tick();
  }
  async function interrupt() {
    if (interrupting) return;
    const id = state.sessionId;
    interrupting = id;
    decorateSteer();
    try {
      await api('/interrupt', { method: 'POST' }, id);
    } catch (error) {
      interrupting = null;
      // 409: the turn ended meanwhile, so the steer is being read anyway.
      if (error.status !== 409) interruptFailedAt = Date.now();
    }
    await tick();
  }

  // ------------------------------------------------------------- the folder chip
  // Where the session's next turn runs, beside the agents pill. A move changes
  // only that and which project files the session (kit-agents.js); nothing on
  // disk moves. A move to another repository reloads the page, so the sidebar is
  // rebuilt with the row under its new project rather than left in both.
  const cwd = { sessionId: null, info: null, error: null, errorTimer: null, loading: null, ticks: 0 };
  const baseName = (p) => p.replace(/\/+$/, '').split('/').pop() || p;
  const wtOf = (info) => info.worktrees.find((w) => w.path === info.folder);
  // The folder's name, as the header line it replaces said, and its branch.
  const cwdLabel = (info) => {
    const w = wtOf(info);
    return `${baseName(info.folder)}${w?.branch ? ` · ${w.branch}` : ''}`;
  };
  // Where it goes: in the chat header, in place of the checkout's name under the
  // title (upstream's line; patch 18 names the checkout there). Beside the agents
  // pill when there is no such header.
  const headerLine = () => document.querySelector('.scrollbar-hide .min-w-0 > div.truncate.leading-tight.text-muted-foreground[class~="text-[11px]"]');
  const cwdAnchor = () => headerLine() ?? document.querySelector('.chat-composer-shell .kit-ag-pill');
  const authHeaders = () => (token() ? { Authorization: `Bearer ${token()}` } : {});

  // Re-read on a switch, every poll while there is nothing to show or a move is
  // pending, and every tenth poll otherwise (a folder deleted meanwhile).
  async function loadCwd(id) {
    if (cwd.loading === id) return;
    cwd.loading = id;
    try {
      const info = await api('/cwd', {}, id);
      if (id === state.sessionId && Array.isArray(info?.worktrees) && typeof info.folder === 'string') cwd.info = info;
    } catch {
      // No transcript yet, a Claude-only refusal, or a restart: no chip for now.
    } finally {
      if (cwd.loading === id) cwd.loading = null;
    }
    drawCwd();
  }

  async function moveTo(folder) {
    const id = state.sessionId;
    let res, body;
    try {
      res = await fetch(`/api/kit/agents/${encodeURIComponent(id)}/cwd`, {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder }),
      });
      body = await res.json();
    } catch (error) {
      res = { ok: false };
      body = { error: error?.message };
    }
    if (id !== state.sessionId) return;
    if (!res.ok) {
      cwd.error = body?.error || 'the move did not take';
      clearTimeout(cwd.errorTimer);
      cwd.errorTimer = setTimeout(() => { cwd.error = null; drawCwd(); }, 5000);
      drawCwd();
      return;
    }
    if (!body.sameRepo) { location.reload(); return; }
    cwd.info = { ...cwd.info, folder: body.folder, exists: true, pending: Boolean(body.pending) };
    drawCwd();
  }

  // Completion for a typed folder: the parent's subfolders, from upstream's own
  // folder browser.
  let completeTimer = null;
  function complete(input, list) {
    clearTimeout(completeTimer);
    completeTimer = setTimeout(async () => {
      const typed = input.value;
      if (!typed.startsWith('/')) return;
      const parent = typed.endsWith('/') ? typed : typed.slice(0, typed.lastIndexOf('/') + 1);
      try {
        const res = await fetch(`/api/file-tree/browse-filesystem?path=${encodeURIComponent(parent)}`, { headers: authHeaders() });
        const { suggestions = [] } = res.ok ? await res.json() : {};
        list.replaceChildren(...suggestions.filter((d) => d.path?.startsWith(typed)).slice(0, 50)
          .map((d) => { const o = el('option'); o.value = d.path; return o; }));
      } catch {
        // No completion: the field still takes a typed path.
      }
    }, 200);
  }

  function buildCwd() {
    const d = el('details', 'kit-cwd');
    const now = el('summary', 'kit-ag-chip kit-cwd-now');
    const menu = el('div', 'kit-cwd-menu');
    const rows = el('div', 'kit-cwd-list');
    const input = el('input', 'kit-cwd-path');
    const list = el('datalist');
    list.id = 'kit-cwd-dl';
    input.setAttribute('list', list.id);
    input.placeholder = 'Another folder, e.g. /home/you/repo';
    input.setAttribute('aria-label', 'Run this session in another folder');
    input.addEventListener('input', () => complete(input, list));
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      e.preventDefault();
      d.open = false;
      moveTo(input.value.trim());
    });
    // On the page body above the chip, as the agents panel is: the composer box is
    // blurred (so it, not the page, places a fixed child) and overflow-hidden (so it
    // clips one). Attached while open, removed on close.
    const place = () => {
      const r = now.getBoundingClientRect();
      menu.style.left = `${Math.max(16, Math.min(r.left, window.innerWidth - menu.offsetWidth - 16))}px`;
      // Below a chip in the top half of the page (the header), above one lower down.
      const below = r.top < window.innerHeight / 2;
      menu.style.top = below ? `${Math.round(r.bottom + 6)}px` : '';
      menu.style.bottom = below ? '' : `${Math.max(16, Math.round(window.innerHeight - r.top + 6))}px`;
    };
    d.addEventListener('toggle', () => {
      if (!d.open) { menu.remove(); return; }
      input.value = '';
      document.body.append(menu);
      drawCwd();
      place();
    });
    menu.append(rows, input, list);
    d.append(now);
    d._kitMenu = menu;
    return d;
  }

  function drawCwd() {
    let d = document.querySelector('.kit-cwd');
    // A list left open by a chip a re-render took away goes with it.
    document.querySelectorAll('body > .kit-cwd-menu').forEach((m) => { if (m !== d?._kitMenu) m.remove(); });
    const anchor = cwdAnchor();
    if (!state.sessionId || !cwd.info || cwd.sessionId !== state.sessionId || !anchor) {
      d?._kitMenu?.remove();
      d?.remove();
      return;
    }
    if (!d) d = buildCwd();
    const inHeader = anchor === headerLine();
    d.classList.toggle('kit-cwd-head', inHeader);
    if (anchor.nextElementSibling !== d) anchor.after(d);
    const { info } = cwd;
    d.classList.toggle('kit-cwd-missing', !info.exists);
    const now = d.querySelector('.kit-cwd-now');
    // A live process (a running turn, or one held for background work) keeps the
    // folder it started in; the server says when the move is still waiting on one.
    const pending = info.pending ? el('span', 'kit-cwd-pending', 'after the current process') : null;
    now.replaceChildren(cwdLabel(info), ...(pending ? [' ', pending] : []));
    now.title = cwd.error || (info.exists ? info.folder
      : `${info.folder} no longer exists. Pick another folder for the next turn.`);
    const rows = d._kitMenu.querySelector('.kit-cwd-list');
    // Rebuilt only when what it lists changes: a poll must not pull a focused row out.
    const key = JSON.stringify([info.folder, info.worktrees]);
    if (rows.dataset.key === key) return;
    rows.dataset.key = key;
    rows.replaceChildren(...info.worktrees.map((w) => {
      const b = el('button', w.path === info.folder ? 'now' : '');
      b.type = 'button';
      b.dataset.path = w.path;
      b.title = w.path;
      b.append(el('span', 'l', w.label), el('span', 'b', w.branch ?? 'detached'));
      b.addEventListener('click', () => { d.open = false; if (w.path !== info.folder) moveTo(w.path); });
      return b;
    }));
  }

  // <details> does not close when you click elsewhere.
  document.addEventListener('click', (e) => {
    const d = document.querySelector('details.kit-cwd[open]');
    if (d && !d.contains(e.target) && !d._kitMenu?.contains(e.target)) d.open = false;
  });

  // ------------------------------------------------------------- the view tabs
  // From 1024px up, upstream shows every tab's label and scrolls the strip when
  // they don't fit, so plugin tabs fall off a small screen. When they don't fit,
  // show what upstream shows below 1024px: the icons, and the active tab's label.
  // Before that, the header gives them room (the 640px rules in `css`): upstream
  // grows the title side to a third of the header and the tabs get only the rest.
  // Now the tabs take what their labels need and the title truncates, down to 12rem.
  const tabList = () => document.querySelector('.overflow-x-auto > [role="tablist"]');
  function fitTabs() {
    const list = tabList();
    if (!list) return;
    // Both in one task, so the page never paints the measuring state.
    list.classList.remove('kit-tabs-icons');
    if (list.parentElement.scrollWidth > list.parentElement.clientWidth + 1) list.classList.add('kit-tabs-icons');
  }
  // The list resizes when the active tab changes, the strip when the header does.
  const tabSizes = window.ResizeObserver && new ResizeObserver(fitTabs);
  let watchedTabs = null;
  function watchTabs() {
    const list = tabList();
    if (list === watchedTabs) return;
    watchedTabs = list;
    fitTabs();
    if (tabSizes && list) { tabSizes.disconnect(); tabSizes.observe(list); tabSizes.observe(list.parentElement); }
  }
  window.addEventListener('resize', fitTabs);

  // ------------------------------------------------------------- polling
  const sessionFromUrl = () => location.pathname.match(/\/session\/([^/?#]+)/)?.[1] ?? null;
  // One poll at a time per session: a first read of a large transcript can
  // outlast the interval, and a second request would only race the first.
  let inflight = null;
  async function tick() {
    const id = sessionFromUrl();
    if (id !== state.sessionId) {
      // Another session: the last one's map goes at once, not at the next poll.
      state.sessionId = id;
      state.map = null;
      close();
      drawPill();
      cwd.sessionId = id;
      cwd.info = null;
      cwd.error = null;
      cwd.ticks = 0;
      drawCwd();
    }
    if (id && inflight !== id && document.visibilityState === 'visible' && token()) {
      inflight = id;
      try {
        const map = await api('', {}, id);
        if (id === state.sessionId) state.map = map;
      } catch {
        // A failed poll keeps what was last read: a server restart, or a session
        // whose transcript is not indexed yet, is not "no agents".
      } finally {
        if (inflight === id) inflight = null;
      }
      if (id !== state.sessionId) return; // answered for a session no longer shown
      if (state.open && !state.view) render();
    }
    drawPill();
    decorateSteer();
    drawCwd();
    fitTabs(); // room the title side gives back resizes neither observed box
    if (id && token() && document.visibilityState === 'visible'
      && (!cwd.info || cwd.info.pending || ++cwd.ticks % 10 === 0)) loadCwd(id);
  }

  const style = el('style');
  style.textContent = css;
  document.head.append(style);
  setInterval(tick, POLL_MS);
  // The composer is re-created on navigation; put the pill back as soon as it is.
  // The composer row re-renders often: put the pill back beside the token pill
  // whenever it has lost its place.
  new MutationObserver(() => {
    // Navigation re-renders the page before the next poll: notice a switch here.
    watchTabs();
    if (sessionFromUrl() !== state.sessionId) { tick(); return; }
    // The header and the composer re-render: put the chip back where it belongs.
    const anchor = cwdAnchor();
    if (cwd.info && anchor && anchor.nextElementSibling?.classList.contains('kit-cwd') !== true) drawCwd();
    if (!state.map) return;
    decorateSteer();
    const p = document.querySelector('.chat-composer-shell .kit-ag-pill');
    const shell = document.querySelector('.chat-composer-shell');
    const tok = shell && tokenPill(shell);
    if (!p || (tok && p.previousElementSibling !== tok)) drawPill();
  })
    .observe(document.body, { childList: true, subtree: true });
  tick();
})();
