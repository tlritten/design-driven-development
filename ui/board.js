// The board app: renders a project's flows, screens and states as live frames sized to each state's
// device (phone, tablet, desktop or laptop browser window, or a custom size), the focus
// view where the author draws marks (pin, box, ellipse, arrow, pen, note) over a state (also full screen,
// with a floating toolbar the author can drag), the sidebar
// (every flow and screen, the one in view highlighted), the Whole app panel (design direction and
// requests for the whole app, a flow or a screen), and the Claude controls (Send, Ask, Activity, and
// Export, which sends an export request).
// Talks to lib/server.mjs (/api/project, /api/notes,
// /api/send, /api/ask, SSE /api/stream). With a <script id="ddd-data"> in the page (the exported
// spec) it runs read-only from that data, with no server. No framework, no build step.

(() => {
  'use strict';

  // Each state's device comes from the server (/api/project "devices", resolved by lib/devices.mjs) or the
  // exported data; a board without them (an older export) is all phones.
  const PHONE = { name: 'phone', label: 'Phone', width: 390, height: 844, kind: 'phone' };
  // On the board a frame fits a box of zoom × (BOX_W × BOX_H): a phone at the zoom, wider devices smaller.
  const BOX_W = 900;
  const BOX_H = 844;
  const THUMB_W = 240;
  const THUMB_H = 169;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const DATA = document.getElementById('ddd-data');
  const READ_ONLY = !!DATA;
  const CLIENT = Math.random().toString(36).slice(2, 10);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const SHAPES = { pin: 'Pin', box: 'Box', ellipse: 'Ellipse', arrow: 'Arrow', pen: 'Pen', note: 'Note', remove: 'Remove' };
  const TRASH = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v3.5M9 7v3.5"/></svg>';
  const TOOL_KEYS = { v: 'select', n: 'pin', d: 'draw', b: 'box', e: 'ellipse', w: 'arrow', p: 'pen' };

  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem('ddd:' + k);
        return v == null ? d : JSON.parse(v);
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem('ddd:' + k, JSON.stringify(v));
      } catch {}
    },
  };

  const S = {
    project: null,
    board: { flows: [] },
    devices: null, // { default, states: { "<screen>/<state>": { name, label, width, height, kind } } }
    notes: { general: '', app: { note: '' }, screens: {}, asks: [] },
    jobs: [],
    claude: { connected: false, phase: 'idle', message: '' },
    zoom: clampZoom(store.get('zoom', 0.55)),
    versions: {}, // { "<screen>--<state>": [{ n, at, job }] } beyond version 1 (lib/review.mjs)
    focus: null, // { screen, state }
    viewV: null, // the past version in view, or null: the latest
    fresh: false, // the state in view has a version the author hadn't seen before this visit
    round: false, // the list of notes beside the mock is open
    compare: false, // the past version in view is shown against the latest, either side of a handle
    draw: store.get('draw', 'box'), // the Draw tool's last shape
    dock: store.get('dockV', null), // where the author left the toolbar ({ x, y }), or null: docked
    tool: 'select',
    hot: null, // selected mark id
    sig: '',
    side: store.get('side', true), // the sidebar is open
    folded: new Set(store.get('folded', [])), // flows folded in the sidebar
    current: null, // the screen in view (board) or in focus
    filter: '',
  };

  function clampZoom(z) {
    const n = Number(z);
    return Number.isFinite(n) ? Math.min(1, Math.max(0.35, Math.round(n * 100) / 100)) : 0.55;
  }
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids) if (kid != null) e.append(kid);
    return e;
  };
  const svg = (tag, attrs = {}) => {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
    return e;
  };
  const r1 = (v) => Math.round(v * 10) / 10;

  // ---------- data ----------

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json', 'x-ddd-client': CLIENT },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error((await res.text()) || res.statusText);
    return res.status === 204 ? null : res.json();
  }

  async function load() {
    if (READ_ONLY) {
      const d = JSON.parse(DATA.textContent);
      Object.assign(S, { project: d.project, board: d.board, devices: d.devices || null, notes: normNotes(d.notes), jobs: d.jobs || [], versions: d.versions || {} });
      return;
    }
    const d = await api('GET', 'api/project');
    Object.assign(S, { project: d.project, board: d.board, devices: d.devices || null, notes: normNotes(d.notes), jobs: d.jobs, versions: d.versions || {}, claude: d.claude });
  }

  function normNotes(n) {
    const notes = n && typeof n === 'object' ? n : {};
    notes.general = notes.general || '';
    notes.screens = notes.screens || {};
    notes.asks = notes.asks || [];
    notes.app = notes.app && typeof notes.app === 'object' ? notes.app : { note: '' };
    notes.app.note = notes.app.note || '';
    return notes;
  }

  // ---------- devices ----------

  const defaultDevice = () => S.devices?.default || PHONE;
  const deviceOf = (screen, state) => S.devices?.states?.[`${screen}/${state}`] || defaultDevice();
  const sameDevice = (a, b) => a.name === b.name && a.width === b.width && a.height === b.height;
  const deviceText = (d) => `${d.label} · ${d.width}×${d.height}`;
  const DEVICE_ICONS = {
    phone: '<rect x="4.5" y="1.5" width="7" height="13" rx="1.8"/><path d="M7 12.5h2"/>',
    tablet: '<rect x="2.5" y="1.5" width="11" height="13" rx="1.8"/><path d="M7 12.5h2"/>',
    desktop: '<rect x="1.5" y="2.5" width="13" height="8.5" rx="1.2"/><path d="M6 14h4M8 11v3"/>',
    laptop: '<rect x="3" y="3" width="10" height="7.5" rx="1"/><path d="M1.5 13h13"/>',
    custom: '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5" stroke-dasharray="2 1.6"/>',
  };
  const deviceIcon = (d) => {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = DEVICE_ICONS[d.name] || DEVICE_ICONS.custom;
    return s;
  };
  /** A frame's scale on the board: the zoom, smaller for devices wider or taller than the board's box. */
  const boardScale = (d) => S.zoom * Math.min(1, BOX_W / d.width, BOX_H / d.height);
  const thumbScale = (d) => Math.min(THUMB_W / d.width, THUMB_H / d.height);
  /** The browser window's title bar height at scale z (desktop and laptop frames); 0 for other frames. */
  const chromeHeight = (d, z, fixed) => (d.kind !== 'browser' ? 0 : fixed || Math.round(Math.max(8, Math.min(30, 40 * z))));

  const screenNotes = (screen) => S.notes.screens[screen] || null;
  const stateNotes = (screen, state) => S.notes.screens[screen]?.states?.[state] || null;
  const marksOf = (screen, state) => stateNotes(screen, state)?.marks || [];
  function ensureState(screen, state) {
    const s = (S.notes.screens[screen] ||= { note: '', states: {} });
    s.states ||= {};
    return (s.states[state] ||= { note: '', marks: [] });
  }
  const openMarks = (screen, state) => marksOf(screen, state).filter((m) => (m.status || 'open') === 'open');
  const screenOpenCount = (screen) => {
    const states = screenNotes(screen)?.states || {};
    let n = Object.keys(states).reduce((t, st) => t + openMarks(screen, st).length, 0);
    n += S.notes.asks.filter((a) => a.screen === screen && (a.status || 'open') === 'open').length;
    return n;
  };
  const totalOpen = () => {
    let n = 0;
    for (const [screen, s] of Object.entries(S.notes.screens)) for (const st of Object.keys(s.states || {})) n += openMarks(screen, st).length;
    return n + S.notes.asks.filter((a) => (a.status || 'open') === 'open').length;
  };
  function findScreen(id) {
    for (const flow of S.board.flows) for (const screen of flow.screens || []) if (screen.id === id) return { flow, screen };
    return null;
  }
  const findFlow = (id) => S.board.flows.find((f) => f.id === id) || null;
  const allScreenIds = () => S.board.flows.flatMap((f) => (f.screens || []).map((s) => s.id));
  /** The screens a job may change (as the server's jobCoverage): every screen, a flow's, one, or none (a loose ask, an export). */
  function jobScreens(j) {
    if (j.kind === 'app') return allScreenIds();
    if (j.kind === 'flow') return (findFlow(j.flow)?.screens || []).map((s) => s.id);
    return j.screen ? [j.screen, ...(j.covers || [])] : []; // and the screens sharing a component its marks are on
  }
  const isActive = (j) => j.status === 'running' || j.status === 'offered';
  const scopeOf = (a) => (['app', 'flow', 'screen', 'export'].includes(a.scope) ? a.scope : a.screen ? 'screen' : null);
  // ---------- flagged for removal ----------
  // The author flags a state (or a whole screen) they don't need: a mark with shape "remove" on the state
  // (on every state, with whole: true, for a screen). It's sent with the screen's other marks, and the
  // worker removes it from the board.
  const removeMark = (screen, state) => marksOf(screen, state).find((m) => m.shape === 'remove' && m.status !== 'done') || null;
  const screenFlagged = (screen) => {
    const states = findScreen(screen)?.screen.states || [];
    return states.length > 0 && states.every((st) => removeMark(screen, st.id)?.whole);
  };
  function newMark(screen, state, fields) {
    const st = ensureState(screen, state);
    const m = {
      id: 'm_' + Math.random().toString(36).slice(2, 8),
      n: nextN(screen, state),
      shape: fields.shape,
      x: r1(fields.x || 0),
      y: r1(fields.y || 0),
      w: r1(fields.w || 0),
      h: r1(fields.h || 0),
      points: (fields.points || []).map(([a, b]) => [r1(a), r1(b)]),
      text: fields.text || '',
      target: null,
      status: 'open',
      job: null,
      version: latestV(screen, state), // the version it is written on (the server's to keep)
      thread: [],
      createdAt: new Date().toISOString(),
    };
    if (fields.whole) m.whole = true;
    st.marks.push(m);
    return m;
  }
  /** Flag a state for removal, or take the flag back (only while it hasn't been sent). */
  function flagState(screen, state) {
    if (READ_ONLY) return;
    const had = removeMark(screen, state);
    if (had?.status === 'sent') return toast('Already with Claude');
    const st = ensureState(screen, state);
    if (had) st.marks = st.marks.filter((m) => m !== had);
    else newMark(screen, state, { shape: 'remove', text: 'Remove this state: I don’t need it.' });
    afterFlag();
  }
  /** Flag a whole screen (every state) for removal, or take it back. */
  function flagScreen(screen) {
    if (READ_ONLY) return;
    const states = findScreen(screen)?.screen.states || [];
    if (states.some((st) => removeMark(screen, st.id)?.status === 'sent')) return toast('Already with Claude');
    const on = !screenFlagged(screen);
    for (const st of states) {
      const n = ensureState(screen, st.id);
      n.marks = n.marks.filter((m) => !(m.shape === 'remove' && m.status !== 'done'));
      if (on) newMark(screen, st.id, { shape: 'remove', whole: true, text: 'Remove this whole screen: I don’t need it.' });
    }
    afterFlag();
  }
  function afterFlag() {
    save();
    if (S.focus) renderMarks();
    paintRemoval();
    paintCounts();
  }
  /** Frames and screens flagged for removal look it; the buttons say what they'll do. */
  function paintRemoval() {
    for (const f of frames) f.el.classList.toggle('removing', !!removeMark(f.screen, f.state));
    $$('#board .screen[data-screen]').forEach((sc) => {
      const on = screenFlagged(sc.dataset.screen);
      sc.classList.toggle('removing', on);
      const b = $('.screen-remove', sc);
      if (b) {
        b.setAttribute('aria-pressed', String(on));
        b.lastChild.textContent = on ? 'Keep screen' : 'Remove screen';
        b.title = on ? 'Take back the flag: keep this screen' : 'Flag this whole screen for removal (sent with your marks)';
      }
    });
    $$('#board .state-remove').forEach((b) => {
      const on = !!removeMark(b.dataset.screen, b.dataset.state);
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? 'Take back the flag: keep this state' : 'Flag this state for removal (sent with your marks)';
    });
    if (S.focus) {
      const { screen, state } = S.focus;
      const st = !!removeMark(screen, state);
      const sc = screenFlagged(screen);
      $('#flag-state').setAttribute('aria-pressed', String(st));
      $('#flag-state').lastChild.textContent = st ? 'Keep this state' : 'Remove this state';
      $('#flag-screen').setAttribute('aria-pressed', String(sc));
      $('#flag-screen').lastChild.textContent = sc ? 'Keep this screen' : 'Remove this screen';
    }
  }

  /** The board's progress: how many states are approved, which have something new from Claude. */
  function paintReview() {
    const all = allStates();
    const done = all.filter((x) => isApproved(x.screen.id, x.state.id)).length;
    const b = $('#progress');
    b.hidden = !all.length || !!S.focus;
    b.textContent = READ_ONLY ? `${done} of ${all.length} approved` : done === all.length ? `All ${all.length} approved` : done ? `Continue review · ${done} of ${all.length} approved` : `Start review · ${plural(all.length, 'state')}`;
    const all_ = done === all.length;
    if (all_) b.textContent = READ_ONLY ? 'What was decided' : `✓ All ${all.length} approved · See what was decided →`;
    b.disabled = READ_ONLY && !all_;
    for (const f of frames) {
      if (!f.el.closest('#board')) continue;
      f.el.classList.toggle('approved', isApproved(f.screen, f.state));
      f.el.classList.toggle('fresh', latestV(f.screen, f.state) > (stateNotes(f.screen, f.state)?.seen || 1));
    }
  }
  function startReview() {
    const next = allStates().find((x) => !isApproved(x.screen.id, x.state.id));
    if (next) openFocus(next.screen.id, next.state.id);
    else openDecided();
  }

  /** The wrap-up: every note Claude answered, as a sentence the author can reword or leave for the build. */
  function openDecided() {
    const items = allStates().flatMap((x) => marksOf(x.screen.id, x.state.id).filter(lastReply).map((m) => ({ m, x })));
    const row = ({ m, x }) => {
      const r = lastReply(m);
      const t = el('textarea', { rows: '2', 'aria-label': 'What was decided', text: m.decision ?? ((m.thread || []).findLast((y) => y.from === 'you')?.text || m.text || '') });
      t.readOnly = READ_ONLY;
      t.addEventListener('input', () => {
        m.decision = t.value;
        save();
      });
      const li = el('li', {}, t, el('p', { class: 'muted small', text: `${x.screen.title} · ${x.state.title || x.state.id} · V${markV(m)} · ${OUTCOME[r.outcome] || ''}: ${r.text}` }));
      if (!READ_ONLY) {
        li.append(el('button', { class: 'link', type: 'button', text: m.leave ? 'Decide now' : 'Leave for the build', onclick: () => {
          m.leave = !m.leave;
          save();
          openDecided();
        } }));
      }
      return li;
    };
    const group = (title, list) => (list.length ? [el('h2', { text: `${title} · ${list.length}` }), el('ol', {}, ...list.map(row))] : []);
    $('#decided-lede').textContent = items.length ? (READ_ONLY ? 'What the review settled.' : 'This is what the spec will say. Edit anything.') : 'No notes were needed: every state was approved as Claude wrote it.';
    $('#decided-body').replaceChildren(...group('Decided', items.filter((i) => !i.m.leave)), ...group('Still open', items.filter((i) => i.m.leave)));
    $('#decided-dest').textContent = S.project?.repo ? `Writes to ${S.project.repo}/docs/design/${S.project.slug}/` : '';
    $('#decided').hidden = false;
  }
  function closeDecided() {
    flush();
    $('#decided').hidden = true;
  }

  const allStates = () => S.board.flows.flatMap((f) => (f.screens || []).flatMap((s) => (s.states || []).map((st) => ({ flow: f, screen: s, state: st }))));

  // ---------- saving notes ----------

  let saveTimer = null;
  let inflight = null;
  const dirty = () => !!saveTimer || !!inflight;
  function save() {
    if (READ_ONLY) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 400);
    paintCounts();
  }
  async function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (READ_ONLY) return;
    if (inflight) await inflight.catch(() => {});
    inflight = api('PUT', 'api/notes', S.notes)
      .catch((err) => toast(`Couldn’t save your notes: ${err.message}`))
      .finally(() => (inflight = null));
    return inflight;
  }
  // Leaving with a save pending: send it with keepalive so it outlives the page.
  addEventListener('pagehide', () => {
    if (!saveTimer || READ_ONLY) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    fetch('api/notes', { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json', 'x-ddd-client': CLIENT }, body: JSON.stringify(S.notes) }).catch(() => {});
  });

  /** Notes changed on the server (Send, a job done, another tab): take its statuses, keep our edits. */
  function mergeIncoming(incoming) {
    incoming = normNotes(incoming);
    if (!dirty()) S.notes = incoming;
    else {
      const marks = new Map();
      for (const s of Object.values(incoming.screens)) for (const st of Object.values(s.states || {})) for (const m of st.marks || []) marks.set(m.id, m);
      for (const s of Object.values(S.notes.screens)) for (const st of Object.values(s.states || {})) for (const m of st.marks || []) {
        const inc = marks.get(m.id);
        if (inc) Object.assign(m, { status: inc.status, job: inc.job, thread: inc.thread || [], version: inc.version });
      }
      for (const a of incoming.asks) {
        const mine = S.notes.asks.find((x) => x.id === a.id);
        if (mine) Object.assign(mine, { status: a.status, job: a.job });
        else S.notes.asks.push(a);
      }
    }
    paintCounts();
    paintBoardNotes();
    if (S.focus) {
      renderMarks();
      paintPanelNotes(false);
      paintFocus();
    }
    if (appOpen()) paintApp(false);
  }

  // ---------- frames ----------

  const frames = new Set(); // { file, el, iframe, screen, state, dev, cap? }

  /**
   * A frame showing one state's mock at scale z, in its device's chrome: a phone's rounded screen, a tablet's
   * squarer one, a browser window (title bar, three dots, an address bar with the state's title) for
   * desktop and laptop, a plain rounded frame for a custom size. The iframe is the device's size in CSS
   * pixels, scaled with a transform so it stays crisp. chrome: a fixed title bar height (the focus view).
   */
  function frame(screen, state, z, { interactive = false, register = true, chrome = 0 } = {}) {
    const dev = deviceOf(screen.id, state.id);
    const p = el('div', { class: `frame k-${dev.kind}`, 'data-screen': screen.id, 'data-state': state.id, 'data-device': dev.name });
    if (dev.kind === 'browser') {
      p.append(
        el(
          'div',
          { class: 'chrome', 'aria-hidden': 'true' },
          el('span', { class: 'dots' }, el('i'), el('i'), el('i')),
          el('span', { class: 'addr' }, el('span', { class: 'addr-text', 'data-t': `state:${screen.id}:${state.id}:title`, text: state.title || state.id })),
        ),
      );
    }
    const box = el('div', { class: 'screenbox' });
    const iframe = el('iframe', {
      src: state.file,
      title: `${screen.title}: ${state.title}`,
      loading: interactive ? null : 'lazy',
      tabindex: interactive ? null : '-1',
      scrolling: interactive ? null : 'no',
    });
    iframe.style.width = `${dev.width}px`;
    iframe.style.height = `${dev.height}px`;
    box.append(iframe, el('div', { class: 'working' }, el('span', { class: 'working-label' })), el('div', { class: 'removal' }, el('span', { text: 'Flagged for removal' })));
    if (!interactive) box.append(el('div', { class: 'catch' }));
    p.append(box, el('span', { class: 'badge', hidden: true }));
    const rec = { file: state.file, el: p, iframe, screen: screen.id, state: state.id, dev, chrome };
    sizeFrame(rec, z);
    if (register) frames.add(rec);
    return { el: p, iframe, box, rec };
  }

  function sizeFrame(rec, z) {
    const { el: p, dev } = rec;
    const ch = chromeHeight(dev, z, rec.chrome);
    rec.z = z;
    p.style.setProperty('--z', z);
    p.style.setProperty('--ch', `${ch}px`);
    p.style.width = `${dev.width * z}px`;
    p.style.height = `${dev.height * z + ch}px`;
    const box = p.querySelector('.screenbox');
    box.style.top = `${ch}px`;
    box.style.height = `${dev.height * z}px`;
    p.querySelector('.chrome')?.classList.toggle('tiny', ch < 18);
    rec.iframe.style.transform = `scale(${z})`;
    const o = p.querySelector('.overlay');
    if (o) o.style.transform = `scale(${z})`;
    if (rec.cap) rec.cap.style.width = `${Math.max(dev.width * z, 150)}px`;
  }

  function reloadFrame(rec) {
    const { iframe, el: p } = rec;
    let sx = 0, sy = 0;
    try {
      sx = iframe.contentWindow.scrollX;
      sy = iframe.contentWindow.scrollY;
    } catch {}
    iframe.addEventListener(
      'load',
      () => {
        try {
          iframe.contentWindow.scrollTo(sx, sy);
        } catch {}
        p.classList.add('flash');
        setTimeout(() => p.classList.remove('flash'), 900);
      },
      { once: true },
    );
    try {
      iframe.contentWindow.location.reload();
    } catch {
      iframe.src = iframe.src;
    }
  }

  function pruneFrames() {
    for (const f of frames) if (!f.el.isConnected) frames.delete(f);
  }

  // ---------- the board ----------

  const signature = () =>
    JSON.stringify(
      S.board.flows.map((f) => [f.id, (f.screens || []).map((s) => [s.id, (s.states || []).map((st) => [st.id, st.file, deviceText(deviceOf(s.id, st.id))])])]),
    ) + deviceText(defaultDevice());

  function renderBoard() {
    S.sig = signature();
    const inner = $('#board-inner');
    inner.textContent = '';
    for (const flow of S.board.flows) {
      const screens = el('div', { class: 'screens' });
      inner.append(
        el(
          'section',
          { class: 'flow', 'data-flow': flow.id },
          el(
            'div',
            { class: 'flow-head' },
            el(
              'div',
              { class: 'flow-title-row' },
              el('h2', { class: 'flow-title', 'data-t': `flow:${flow.id}:title` }),
              READ_ONLY ? null : el('button', { class: 'btn small ghost flow-ask', type: 'button', text: 'Ask about this flow…', onclick: () => openApp(`flow:${flow.id}`) }),
            ),
            el('p', { class: 'flow-intent', 'data-t': `flow:${flow.id}:intent` }),
          ),
          screens,
        ),
      );
      for (const screen of flow.screens || []) {
        const states = el('div', { class: 'states' });
        const flagBtn = (cls, data, label) => {
          const b = el('button', { class: `btn small ghost ${cls}`, type: 'button', 'aria-pressed': 'false', ...data });
          b.innerHTML = TRASH;
          b.append(el('span', { text: label }));
          return b;
        };
        const head = el(
          'div',
          { class: 'screen-head' },
          el(
            'div',
            { class: 'screen-title-row' },
            el('h3', { class: 'screen-title', 'data-t': `screen:${screen.id}:title` }),
            READ_ONLY
              ? null
              : el(
                  'div',
                  { class: 'screen-actions' },
                  el('button', { class: 'btn small ghost screen-ask', type: 'button', text: 'Ask about this screen…', title: 'Ask Claude for a change to this screen (all its states)', onclick: () => openApp(`screen:${screen.id}`) }),
                  (() => {
                    const b = flagBtn('screen-remove', {}, 'Remove screen');
                    b.addEventListener('click', () => flagScreen(screen.id));
                    return b;
                  })(),
                ),
          ),
          el('p', { class: 'screen-intent', 'data-t': `screen:${screen.id}:intent` }),
          el('p', { class: 'author-note', 'data-note': screen.id, hidden: true }),
        );
        screens.append(el('div', { class: 'screen', 'data-screen': screen.id }, head, states));
        for (const state of screen.states || []) {
          const dev = deviceOf(screen.id, state.id);
          const other = !sameDevice(dev, defaultDevice());
          let rm = null;
          if (!READ_ONLY) {
            rm = el('button', { class: 'icon-btn small state-remove', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Flag this state for removal', 'data-screen': screen.id, 'data-state': state.id });
            rm.innerHTML = TRASH;
            rm.addEventListener('click', () => flagState(screen.id, state.id));
          }
          const cap = el(
            'div',
            { class: 'caption' },
            el('div', { class: 'caption-row' }, el('p', { class: 'caption-title', 'data-t': `state:${screen.id}:${state.id}:title` }), rm),
            other ? el('p', { class: 'caption-device', title: 'Designed for this device (the project default is ' + deviceText(defaultDevice()) + ')' }, deviceIcon(dev), deviceText(dev)) : null,
            el('p', { class: 'caption-intent', 'data-t': `state:${screen.id}:${state.id}:intent` }),
          );
          const fr = frame(screen, state, boardScale(dev));
          fr.rec.cap = cap;
          sizeFrame(fr.rec, fr.rec.z);
          fr.el.addEventListener('click', () => openFocus(screen.id, state.id));
          states.append(el('div', { class: 'state' }, fr.el, cap));
        }
      }
    }
    pruneFrames();
    paintTexts();
    paintBoardNotes();
    paintCounts();
    paintWorking();
    paintRemoval();
    $('#empty').hidden = allStates().length > 0 || S.board.flows.length > 0;
    renderSide();
    spy();
  }

  /** Titles and intents, updated in place (so a board.json change doesn't reload every frame). */
  function paintTexts() {
    const put = (key, v) => $$(`[data-t="${CSS.escape(key)}"]`).forEach((e) => (e.textContent = v || ''));
    for (const f of S.board.flows) {
      put(`flow:${f.id}:title`, f.title || f.id);
      put(`flow:${f.id}:intent`, f.intent);
      for (const s of f.screens || []) {
        put(`screen:${s.id}:title`, s.title || s.id);
        put(`screen:${s.id}:intent`, s.intent);
        for (const st of s.states || []) {
          put(`state:${s.id}:${st.id}:title`, st.title || st.id);
          put(`state:${s.id}:${st.id}:intent`, st.intent);
        }
      }
    }
    $$('.flow-intent, .screen-intent, .caption-intent').forEach((e) => (e.hidden = !e.textContent));
    $('#project-name').textContent = S.project?.name || 'Untitled';
    $('#side-project').textContent = S.project?.name || 'Untitled';
    $('#side-goal').textContent = S.project?.goal || '';
    $('#side-goal').hidden = !S.project?.goal;
    document.title = `${S.project?.name || 'Board'} · design-driven-development`;
    if (S.focus) paintFocus();
  }

  function paintBoardNotes() {
    $$('.author-note[data-note]').forEach((p) => {
      const n = screenNotes(p.dataset.note)?.note || '';
      p.textContent = n;
      p.hidden = !n.trim();
    });
  }

  function paintCounts() {
    for (const f of frames) {
      const b = f.el.querySelector('.badge');
      if (!b) continue;
      const marks = marksOf(f.screen, f.state);
      const open = marks.filter((m) => (m.status || 'open') === 'open').length;
      const sent = marks.filter((m) => m.status === 'sent').length;
      b.hidden = !(open || sent);
      b.textContent = open || sent;
      b.classList.toggle('sent', !open && !!sent);
      b.title = open ? `${open} open mark${open === 1 ? '' : 's'}` : `${sent} with Claude`;
    }
    for (const b of $$('#side-tree .s-badge')) {
      const k = screenOpenCount(b.dataset.screen);
      b.hidden = !k;
      b.textContent = k;
      b.title = `${k} open mark${k === 1 ? '' : 's'} or request${k === 1 ? '' : 's'}`;
    }
    paintPrimary();
    paintReview();
    if (READ_ONLY) return;
    const n = totalOpen();
    $('#send-count').textContent = n;
    $('#send-btn').disabled = n === 0;
  }

  /** Screens with a job: a shimmer while Claude works on them, a label while they wait. */
  function paintWorking() {
    const by = new Map();
    // A whole-app or flow job shimmers on every screen it covers; a waiting one only shows in the sidebar.
    for (const j of S.jobs) if (isActive(j)) for (const id of jobScreens(j)) by.set(id, 'updating');
    for (const j of S.jobs) if (j.status === 'queued' && j.screen && !by.has(j.screen)) by.set(j.screen, 'queued');
    paintSideWorking(by);
    for (const f of frames) {
      const st = by.get(f.screen);
      f.el.classList.toggle('updating', st === 'updating');
      f.el.classList.toggle('queued', st === 'queued');
      const label = f.el.querySelector('.working-label');
      if (label) label.textContent = st === 'updating' ? 'Claude is updating' : st === 'queued' ? 'Waiting for Claude' : '';
    }
  }

  function setZoom(z) {
    S.zoom = clampZoom(z);
    store.set('zoom', S.zoom);
    $('#zoom-range').value = S.zoom;
    $('#zoom-val').textContent = `${Math.round(S.zoom * 100)}%`;
    for (const f of frames) if (f.el.closest('#board')) sizeFrame(f, boardScale(f.dev));
  }

  // ---------- Claude: pill, activity ----------

  function paintClaude() {
    if (READ_ONLY) return;
    const pill = $('#claude-pill');
    const active = S.jobs.filter((j) => j.status === 'running' || j.status === 'offered');
    const waiting = S.jobs.filter((j) => j.status === 'queued').length;
    // An export changes no screen: it's "Exporting the spec" unless screens are being updated too.
    const changing = active.filter((j) => j.kind !== 'export');
    const screens = new Set(changing.flatMap((j) => (jobScreens(j).length ? jobScreens(j) : [j.id]))).size;
    let state = 'offline';
    let text = waiting ? `Claude offline · ${waiting} waiting` : 'Claude offline';
    let title = `No Claude session is listening. In Claude Code, say "connect to the ${S.project?.slug || ''} design" (or run /design-driven-development). What you send waits until then.`;
    if (S.claude.connected) {
      title = 'A Claude Code session is listening and works on what you send.';
      if (active.length) {
        state = 'working';
        text = screens ? `Updating ${screens} screen${screens === 1 ? '' : 's'}` : 'Exporting the spec';
      } else if (S.claude.phase === 'error') {
        state = 'error';
        text = S.claude.message || 'Claude hit a problem';
      } else if (S.claude.phase === 'working') {
        state = 'working';
        text = S.claude.message || 'Claude is working';
      } else {
        state = 'connected';
        text = waiting ? `Claude connected · ${waiting} waiting` : 'Claude connected';
      }
    }
    pill.dataset.state = state;
    pill.title = title;
    $('.pill-text', pill).textContent = text;
    $('#claude-dot').hidden = !S.claude.connected;
    const n = S.jobs.filter((j) => ['queued', 'offered', 'running'].includes(j.status)).length;
    $('#activity-count').hidden = !n;
    $('#activity-count').textContent = n;
    if (!$('#activity').hidden) renderActivity();
    if (appOpen()) renderAsks();
  }

  const ago = (iso) => {
    if (!iso) return '';
    const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString();
  };
  const STATUS_LABEL = { queued: 'Waiting for Claude', offered: 'Claude is starting', running: 'Claude is working', done: 'Done', failed: 'Failed' };

  function renderActivity() {
    const box = $('#activity');
    box.textContent = '';
    const jobs = [...S.jobs].reverse();
    if (!jobs.length) {
      box.append(el('p', { class: 'a-empty muted', text: 'Nothing sent to Claude yet. Mark up a state and press Send to Claude.' }));
      return;
    }
    for (const j of jobs) {
      const said = `“${(j.asks[0]?.text || '').slice(0, 80)}”`;
      const title =
        j.kind === 'app' ? `Whole app · ${said}` : j.kind === 'export' ? `Export · ${said}` : j.kind === 'flow' ? `${findFlow(j.flow)?.title || j.flow} · ${said}` : j.screen ? findScreen(j.screen)?.screen.title || j.screen : said;
      const parts = [];
      if (j.marks?.length) parts.push(`${j.marks.length} mark${j.marks.length === 1 ? '' : 's'}`);
      if (j.asks?.length && j.screen) parts.push(`${j.asks.length} ask${j.asks.length === 1 ? '' : 's'}`);
      const when = ago(j.doneAt || j.startedAt || j.createdAt);
      box.append(
        el(
          'div',
          { class: 'job', 'data-status': j.status },
          el('span', { class: 's-dot' }),
          el('span', { class: 'job-title', text: title }),
          el('span', { class: 'job-meta', text: [STATUS_LABEL[j.status] || j.status, ...parts, when].filter(Boolean).join(' · ') }),
          j.summary || j.error ? el('span', { class: 'job-text', text: j.summary || j.error }) : null,
        ),
      );
    }
  }

  // ---------- focus view ----------

  let stage = null; // { el, iframe, overlay, svg, scroller, marksG, previewG, z, sx, sy, rec, dev }
  const STAGE_CHROME = 30; // the browser title bar in the focus view, whatever the scale

  function openFocus(screen, state) {
    const hit = findScreen(screen);
    if (!hit) return;
    const st = (hit.screen.states || []).find((s) => s.id === state) || hit.screen.states?.[0];
    if (!st) return;
    S.focus = { screen, state: st.id };
    S.hot = null;
    S.viewV = null;
    // New from Claude: a version the author hasn't opened yet. Its dot and the replies stay for this visit.
    const latest = latestV(screen, st.id);
    S.fresh = !READ_ONLY && latest > 1 && (stateNotes(screen, st.id)?.seen || 1) < latest;
    if (S.fresh) {
      ensureState(screen, st.id).seen = latest;
      save();
    }
    S.round = S.fresh;
    history.replaceState(null, '', `#${screen}/${st.id}`);
    document.body.classList.add('in-focus');
    $('#focus').hidden = false;
    $('#board').hidden = true;
    $('#zoom').hidden = true;
    $('#back').hidden = false;
    closeFloats();
    setTool('select');
    setCurrent(screen, true);
    renderStage();
    paintRemoval();
  }

  function closeFocus() {
    if (!S.focus) return;
    flush();
    const { screen } = S.focus;
    S.focus = null;
    S.hot = null;
    stage = null;
    $('#stage-frame').textContent = '';
    $('#note-pop').hidden = true;
    pruneFrames();
    document.body.classList.remove('in-focus');
    $('#focus').hidden = true;
    $('#board').hidden = false;
    $('#zoom').hidden = false;
    $('#back').hidden = true;
    $('#pager').hidden = true;
    $('#primary').hidden = true;
    $('#crumb-rest').textContent = '';
    history.replaceState(null, '', location.pathname + location.search);
    paintReview();
    $(`.screen[data-screen="${CSS.escape(screen)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#board').focus({ preventScroll: true });
    spyNow();
  }

  function step(dir) {
    if (!S.focus) return;
    const states = findScreen(S.focus.screen)?.screen.states || [];
    const i = states.findIndex((s) => s.id === S.focus.state);
    const next = states[i + dir];
    if (next) openFocus(S.focus.screen, next.id);
  }
  function stepScreen(dir) {
    if (!S.focus) return;
    const screens = S.board.flows.flatMap((f) => f.screens || []).filter((s) => (s.states || []).length);
    const i = screens.findIndex((s) => s.id === S.focus.screen);
    const next = screens[i + dir];
    if (next) openFocus(next.id, next.states[0].id);
  }

  const focusData = () => {
    const hit = findScreen(S.focus.screen);
    const state = hit?.screen.states.find((s) => s.id === S.focus.state);
    return hit && state ? { ...hit, state } : null;
  };

  function stageFit(dev) {
    const body = $('#stage-body');
    const ch = chromeHeight(dev, 1, STAGE_CHROME);
    return Math.max(0.1, Math.min(1, (body.clientHeight - 4 - ch) / dev.height, (body.clientWidth - 4) / dev.width));
  }

  /** The workspace always fits the mock: there is no zoom to manage. */
  function stageZoom(dev) {
    return stageFit(dev);
  }


  function renderStage() {
    const d = focusData();
    if (!d) return closeFocus();
    paintFocus(); // first: the list and the bar above the mock change the room the frame is fitted into
    pruneFrames();
    const holder = $('#stage-frame');
    holder.textContent = '';
    const dev = deviceOf(d.screen.id, d.state.id);
    const z = stageZoom(dev);
    // A past version is the snapshot the server kept; it never reloads.
    const shown = isPast() ? { ...d.state, file: `versions/${vkey(d.screen.id, d.state.id)}/${viewV()}.html` } : d.state;
    const fr = frame(d.screen, shown, z, { interactive: true, chrome: dev.kind === 'browser' ? STAGE_CHROME : 0 });
    fr.el.querySelector('.badge')?.remove();
    // The marks layer: an SVG in the mock's own CSS pixels (its device's size), scaled with the iframe, shifted by its scroll.
    const { width: W, height: H } = dev;
    const overlay = el('div', { class: 'overlay' });
    overlay.style.width = `${W}px`;
    overlay.style.height = `${H}px`;
    overlay.style.transform = `scale(${z})`;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    const catcher = svg('rect', { class: 'catcher', width: W, height: H });
    const scroller = svg('g');
    const marksG = svg('g');
    const previewG = svg('g');
    scroller.append(marksG, previewG);
    s.append(catcher, scroller);
    overlay.append(s);
    fr.box.append(overlay);
    if (S.compare) {
      // The latest version lies over the old one, cut at the handle. The handle is a range input over the
      // whole mock. ponytail: neither mock scrolls while comparing; sync their scroll if long mocks need it.
      const now = el('iframe', { class: 'cmp-new', src: d.state.file, title: 'The latest version', tabindex: '-1', scrolling: 'no' });
      now.style.cssText = fr.iframe.style.cssText;
      const cut = el('input', { class: 'cmp', type: 'range', min: '0', max: '100', value: '50', 'aria-label': 'Where the old version ends and the new one begins' });
      cut.addEventListener('input', () => fr.box.style.setProperty('--cut', `${cut.value}%`));
      fr.box.append(now, el('span', { class: 'cmp-tag', text: `V${viewV()}` }), el('span', { class: 'cmp-tag new', text: `V${latestV(d.screen.id, d.state.id)}` }), cut, el('span', { class: 'cmp-line' }));
    }
    holder.append(fr.el);
    stage = { el: fr.el, iframe: fr.iframe, overlay, svg: s, scroller, marksG, previewG, z, sx: 0, sy: 0, rec: fr.rec, dev };
    fr.iframe.addEventListener('load', () => attachFrame(fr.iframe));
    wireDrawing(overlay, s);
    paintWorking();
    renderMarks();
    setTool(S.tool);
  }

  /** Follow the mock's scroll so marks stay on what they mark; pass keys up to the board. */
  function attachFrame(iframe) {
    if (!stage || stage.iframe !== iframe) return;
    let win;
    try {
      win = iframe.contentWindow;
      void win.document; // throws when the mock isn't same-origin (an exported spec opened from disk)
    } catch {
      stage.overlay.hidden = true; // can't follow its scroll: don't draw marks in the wrong place
      return;
    }
    stage.overlay.hidden = false;
    const sync = () => {
      if (!stage || stage.iframe !== iframe) return;
      stage.sx = win.scrollX;
      stage.sy = win.scrollY;
      stage.scroller.setAttribute('transform', `translate(${-stage.sx} ${-stage.sy})`);
    };
    win.addEventListener('scroll', sync, { passive: true });
    win.addEventListener('resize', sync);
    win.document.addEventListener('keydown', onKey);
    sync();
  }

  // ---------- the workspace around the mock: top bar, the line under it, versions, the one button ----------

  const vkey = (screen, state) => `${screen}--${state}`;
  /** A state's versions, oldest first (as lib/review.mjs): version 1 always exists. */
  const versOf = (screen, state) => [{ n: 1, at: null, job: null }, ...(S.versions[vkey(screen, state)] || [])];
  const latestV = (screen, state) => versOf(screen, state).at(-1).n;
  const viewV = () => (S.focus ? S.viewV || latestV(S.focus.screen, S.focus.state) : 1);
  const isPast = () => !!S.focus && viewV() !== latestV(S.focus.screen, S.focus.state);
  const markV = (m) => m.version || 1;
  const isApproved = (screen, state) => stateNotes(screen, state)?.approved?.version === latestV(screen, state);
  const lastEntry = (m) => (m.thread || []).at(-1) || null;
  const lastReply = (m) => [...(m.thread || [])].reverse().find((t) => t.from === 'claude') || null;
  /** Claude decided against a note and the author hasn't said "leave it" or "do it anyway". */
  const needsYou = (m) => lastEntry(m)?.from === 'claude' && lastEntry(m).outcome === 'declined' && !m.ack;
  const OUTCOME = { answered: 'Answered', changed: 'Changed', kept: 'Kept', declined: 'Didn’t change' };
  const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  const busyOn = (screen) => S.jobs.some((j) => ['queued', 'offered', 'running'].includes(j.status) && jobScreens(j).includes(screen));

  /** The notes drawn on the mock: those written on the version in view. */
  function shownMarks() {
    if (!S.focus) return [];
    const { screen, state } = S.focus;
    return marksOf(screen, state)
      .filter((m) => m.shape !== 'remove' && (READ_ONLY || markV(m) === viewV()))
      .sort((a, b) => (a.n || 0) - (b.n || 0));
  }
  /** The list beside the mock: this version's notes, and (a new version arrives clean) the notes it came from. */
  function roundMarks() {
    if (!S.focus) return [];
    const { screen, state } = S.focus;
    const v = versOf(screen, state).find((x) => x.n === viewV());
    const own = shownMarks();
    const from = v?.job ? marksOf(screen, state).filter((m) => m.shape !== 'remove' && !own.includes(m) && (m.thread || []).some((t) => t.job === v.job)) : [];
    return [...from, ...own].sort((a, b) => (a.n || 0) - (b.n || 0));
  }

  function paintFocus() {
    const d = focusData();
    if (!d) return;
    const states = d.screen.states || [];
    const i = states.findIndex((s) => s.id === d.state.id);
    $('#crumb-rest').replaceChildren(`${d.screen.title || d.screen.id} · `, el('b', { text: d.state.title || d.state.id }));
    $('#back').title = `Back to the board${S.project?.name ? `, ${S.project.name}` : ''} (Esc)`;
    $('#pager').hidden = states.length < 2;
    $('#pager-pos').textContent = `${i + 1} of ${states.length}`;
    $('#prev-state').disabled = i <= 0;
    $('#next-state').disabled = i >= states.length - 1;
    $('#p-flow').textContent = d.flow.title || d.flow.id;
    $('#p-screen').textContent = d.screen.title || d.screen.id;
    $('#p-screen-intent').textContent = d.screen.intent || '';
    $('#p-state-name').textContent = `· ${d.state.title || d.state.id} · ${deviceText(deviceOf(d.screen.id, d.state.id))}`;
    $('#p-state-intent').textContent = d.state.intent || '';
    const past = isPast();
    const listed = S.round && roundMarks().length > 0;
    $('#focus').classList.toggle('with-round', listed);
    $('#round').hidden = !listed;
    if (!past) S.compare = false;
    $('#stage').classList.toggle('past', past);
    $('#stage').classList.toggle('comparing', S.compare);
    $('#dock').hidden = past;
    $('#viewing-bar').hidden = !past;
    if (past) {
      const v = versOf(d.screen.id, d.state.id).find((x) => x.n === viewV());
      const until = versOf(d.screen.id, d.state.id).find((x) => x.n === viewV() + 1);
      const last = latestV(d.screen.id, d.state.id);
      if (S.compare) $('#viewing-text').replaceChildren('Comparing ', el('b', { text: `V${v.n}` }), ' and ', el('b', { text: `V${last}` }), el('span', { class: 'muted', text: ' · drag the handle' }));
      else $('#viewing-text').replaceChildren('You’re looking at ', el('b', { text: `V${v.n}` }), el('span', { class: 'muted', text: `${until?.at ? ` · replaced ${clock(until.at)}` : ''} · the mock is read-only` }));
      $('#viewing-compare').hidden = S.compare;
      $('#viewing-compare').textContent = `Compare with V${last}`;
      $('#viewing-restore').hidden = !S.compare || READ_ONLY;
      $('#viewing-restore').textContent = `Restore V${v.n}`;
      $('#viewing-back').textContent = S.compare ? 'Done' : `Back to V${last}`;
    }
    paintUnder();
    paintVers();
    paintPrimary();
    resizeStage();
  }

  /** The line under the mock: the state's intent, or the one thing worth saying right now. */
  function paintUnder() {
    const d = S.focus && focusData();
    if (!d) return;
    const { screen, state } = S.focus;
    const t = $('#under-text');
    const say = (text, cls = '', link = null) => {
      t.className = `under-text ${cls}`;
      t.replaceChildren(text);
      if (link) t.append(link);
      t.title = text;
    };
    const intent = d.state.intent || 'No intent written for this state yet.';
    if (READ_ONLY || isPast()) return say(intent);
    const jobs = S.jobs.filter((j) => jobScreens(j).includes(screen));
    const last = jobs.at(-1);
    const waiting = marksOf(screen, state).filter(needsYou).length;
    if (last?.status === 'failed' && screenOpenCount(screen)) return say(`Claude couldn’t finish: “${last.error}” Your notes are back, unsent. The mock is unchanged.`, 'problem');
    if (busyOn(screen) && !S.claude.connected) return say('Claude isn’t connected. Your notes are saved and go when it’s back.');
    if (busyOn(screen)) return say('Claude is working on your notes. A new version appears here when it’s ready.');
    if (waiting) return say(`${waiting} ${waiting === 1 ? 'reply needs' : 'replies need'} you`);
    if (isApproved(screen, state)) return say('Approved', 'approved', el('button', { class: 'link', type: 'button', text: 'Undo', onclick: () => approve(false) }));
    say(intent);
  }

  /** Version chips (only once a state has a second version) and the button that opens the list. */
  function paintVers() {
    if (!S.focus) return;
    const { screen, state } = S.focus;
    const list = versOf(screen, state);
    const box = $('#vers');
    box.hidden = list.length < 2;
    box.replaceChildren(
      ...list.map((v) => {
        const b = el('button', { type: 'button', 'aria-pressed': String(v.n === viewV()), title: v.at ? `${clock(v.at)} · from your notes` : 'As Claude first wrote it', text: `V${v.n}`, onclick: () => showVersion(v.n) });
        if (S.fresh && v.n === list.at(-1).n) b.append(el('i', { class: 'new-dot', title: 'New: not looked at yet' }));
        return b;
      }),
    );
    const marks = roundMarks();
    const k = marks.length;
    const b = $('#list-btn');
    b.hidden = !k;
    b.textContent = marks.some(lastReply) ? `${k} ${k === 1 ? 'reply' : 'replies'}` : plural(k, 'note');
    b.setAttribute('aria-pressed', String(S.round));
    b.title = S.round ? 'Hide the list (R)' : 'List the notes on this state (R)';
  }

  function setCompare(on) {
    if (!S.focus || !isPast()) return;
    S.compare = on;
    S.hot = null;
    renderStage();
  }
  async function restoreViewed() {
    const { screen, state } = S.focus;
    try {
      const r = await api('POST', 'api/restore', { screen, state, n: viewV() });
      S.compare = false;
      S.viewV = null;
      setVersions(r.versions);
      renderStage();
    } catch (err) {
      toast(err.message);
    }
  }

  function showVersion(n) {
    if (!S.focus) return;
    S.compare = false;
    S.viewV = n === latestV(S.focus.screen, S.focus.state) ? null : n;
    S.hot = null;
    setTool('select');
    renderStage();
  }

  /** The top bar's one button: whatever the state needs next. */
  function paintPrimary() {
    const b = $('#primary');
    if (!S.focus || READ_ONLY || isPast()) return void (b.hidden = true);
    const { screen, state } = S.focus;
    const open = screenOpenCount(screen);
    let act = 'approve', label = 'Approve', key = 'A';
    if (open) [act, label, key] = ['send', `Send ${plural(open, 'note')}`, '⌘↵'];
    else if (busyOn(screen)) [act, label, key] = ['next', 'Next state', '→'];
    else if (isApproved(screen, state)) [act, label, key] = ['next', 'Next state', '→'];
    b.hidden = false;
    b.dataset.act = act;
    b.disabled = act === 'approve' && marksOf(screen, state).some(needsYou);
    b.title = b.disabled ? 'Answer Claude’s reply first: leave it, or do it anyway' : '';
    b.replaceChildren(label, el('span', { class: 'kbd', text: key }));
  }
  function onPrimary() {
    if (!S.focus) return;
    const act = $('#primary').dataset.act;
    if (act === 'send') return sendToClaude(S.focus.screen);
    if (act === 'approve') return approve(true);
    nextToReview();
  }

  /** Approve the version in view (or take it back). Approving moves on to the next state that isn't. */
  function approve(on) {
    if (!S.focus || READ_ONLY || isPast()) return;
    const { screen, state } = S.focus;
    if (on && (screenOpenCount(screen) || busyOn(screen) || marksOf(screen, state).some(needsYou))) return;
    ensureState(screen, state).approved = on ? { version: latestV(screen, state), at: new Date().toISOString() } : null;
    save();
    paintFocus();
    if (on) nextToReview();
  }
  function nextToReview() {
    const all = allStates();
    const i = all.findIndex((x) => x.screen.id === S.focus.screen && x.state.id === S.focus.state);
    const next = [...all.slice(i + 1), ...all.slice(0, i)].find((x) => !isApproved(x.screen.id, x.state.id));
    if (next) return openFocus(next.screen.id, next.state.id);
    closeFocus();
    toast('Every state is approved.');
  }

  /** A new version of the state in view arrived: show it clean, with the replies beside it. */
  function setVersions(v) {
    const before = S.focus ? latestV(S.focus.screen, S.focus.state) : 0;
    S.versions = v || {};
    if (!S.focus) return paintReview();
    const { screen, state } = S.focus;
    const now = latestV(screen, state);
    if (now === before) return;
    if (S.viewV) return paintVers(); // looking at a past version: just add the chip
    S.fresh = true;
    S.round = true;
    S.hot = null;
    ensureState(screen, state).seen = now;
    save();
    renderStage();
  }

  function closeFloats() {
    $('#more-pop').hidden = true;
    $('#more-btn').setAttribute('aria-expanded', 'false');
    $('#askbox').hidden = true;
    $('#ask-tool').setAttribute('aria-pressed', 'false');
  }
  function toggleAsk(on) {
    if (READ_ONLY || !S.focus || isPast()) return;
    closeFloats();
    $('#askbox').hidden = !on;
    $('#ask-tool').setAttribute('aria-pressed', String(on));
    if (on) {
      setTool('select');
      $('#askbox-text').focus();
    }
  }
  /** A question or request about the screen in view: it becomes an ask job at once. */
  async function askHere(e) {
    e?.preventDefault();
    const text = $('#askbox-text').value.trim();
    if (!text || !S.focus) return;
    try {
      await flush();
      const r = await api('POST', 'api/ask', { text, screen: S.focus.screen });
      if (!S.notes.asks.some((a) => a.id === r.ask.id)) S.notes.asks.push({ ...r.ask, status: 'sent', job: r.jobs[0]?.id || null });
      S.jobs = [...S.jobs.filter((j) => !r.jobs.some((x) => x.id === j.id)), ...r.jobs];
      $('#askbox-text').value = '';
      toggleAsk(false);
      paintClaude();
      paintWorking();
      paintCounts();
      paintUnder();
      toast(r.connected ? 'Asked Claude.' : 'Queued. Claude picks it up when it connects.');
    } catch (err) {
      toast(`Couldn’t ask: ${err.message}`);
    }
  }



  /** The author's own notes on the screen and state, under More. */
  function paintPanelNotes(force) {
    const d = focusData();
    if (!d) return;
    const a = $('#n-screen');
    const b = $('#n-state');
    if (force || document.activeElement !== a) a.value = screenNotes(d.screen.id)?.note || '';
    if (force || document.activeElement !== b) b.value = stateNotes(d.screen.id, d.state.id)?.note || '';
    a.readOnly = b.readOnly = READ_ONLY;
    if (!$('#more-pop').hidden) for (const t of [a, b]) autosize(t);
  }

  function autosize(t) {
    t.style.height = 'auto';
    t.style.height = `${Math.max(t.scrollHeight + 2, 36)}px`;
  }

  // ---------- marks ----------

  function nextN(screen, state) {
    return marksOf(screen, state).reduce((m, x) => Math.max(m, x.n || 0), 0) + 1;
  }

  function anchorOf(m) {
    if (m.shape === 'pin') return [m.x, m.y];
    if (m.shape === 'arrow' && m.points?.length >= 2) return m.points[m.points.length - 1];
    return [m.x + m.w / 2, m.y + m.h / 2];
  }

  /** A short, stable CSS selector for an element in the mock: ids, classes, nth-of-type, ≤ 5 levels. */
  function selectorFor(node) {
    const doc = node.ownerDocument;
    const parts = [];
    let e = node;
    while (e && e.nodeType === 1 && e !== doc.body && e !== doc.documentElement && parts.length < 5) {
      if (e.id && doc.querySelectorAll(`#${CSS.escape(e.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(e.id)}`);
        break;
      }
      let part = e.tagName.toLowerCase();
      const cls = [...e.classList].filter((c) => !/^(is-|has-)?(active|hover|focus|selected)$/.test(c)).slice(0, 2);
      if (cls.length) part += cls.map((c) => '.' + CSS.escape(c)).join('');
      const parent = e.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === e.tagName);
        const unique = cls.length && [...parent.children].filter((c) => c.matches(part)).length === 1;
        if (same.length > 1 && !unique) part += `:nth-of-type(${same.indexOf(e) + 1})`;
      }
      parts.unshift(part);
      e = parent;
    }
    return parts.join(' > ') || node.tagName.toLowerCase();
  }

  /** The element under a document point in the mock, as { selector, text, rect }. */
  function targetAt(x, y) {
    try {
      const win = stage.iframe.contentWindow;
      const doc = win.document;
      const vx = x - win.scrollX;
      const vy = y - win.scrollY;
      if (vx < 0 || vy < 0 || vx > win.innerWidth || vy > win.innerHeight) return null;
      const node = doc.elementFromPoint(vx, vy);
      if (!node || node === doc.body || node === doc.documentElement) return null;
      const r = node.getBoundingClientRect();
      const text = (node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const t = { selector: selectorFor(node), text, rect: [r1(r.left + win.scrollX), r1(r.top + win.scrollY), r1(r.width), r1(r.height)] };
      // On a shared component (lib/components.mjs): the worker changes it in the library, for every screen.
      const comp = node.closest('[data-component]')?.getAttribute('data-component');
      if (comp) t.component = comp;
      return t;
    } catch {
      return null;
    }
  }

  function bbox(points) {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  function drawMark(g, m, preview = false) {
    const open = !preview && S.hot === m.id;
    const cls = `mk ${m.status || 'open'}${preview ? ' preview' : ''}${open ? ' is-open' : ''}`;
    const grp = svg('g', { class: cls, 'data-id': m.id || '' });
    const badge = (x, y) => {
      if (preview) return;
      if (open) grp.append(svg('circle', { class: 'ring', cx: x, cy: y, r: 16.5 }));
      grp.append(svg('circle', { class: 'num', cx: x, cy: y, r: 11.5 }));
      const t = svg('text', { class: 'num-t', x, y: y + 0.5 });
      t.textContent = m.n;
      grp.append(t);
    };
    if (m.shape === 'pin') {
      const pin = svg('g', { transform: `translate(${m.x} ${m.y})` });
      pin.append(svg('path', { class: 'pin-body', d: 'M0 0C-2.5-5.5-11-10-11-19a11 11 0 1 1 22 0c0 9-8.5 13.5-11 19z' }));
      if (!preview) {
        const t = svg('text', { class: 'num-t', x: 0, y: -18.5 });
        t.textContent = m.n;
        pin.append(t);
      }
      grp.append(pin);
    } else if (m.shape === 'box') {
      for (const c of ['shape area', 'hit']) grp.append(svg('rect', { class: c, x: m.x, y: m.y, width: Math.max(m.w, 1), height: Math.max(m.h, 1), rx: 6 }));
      badge(m.x, m.y);
    } else if (m.shape === 'ellipse') {
      for (const c of ['shape area', 'hit']) grp.append(svg('ellipse', { class: c, cx: m.x + m.w / 2, cy: m.y + m.h / 2, rx: Math.max(m.w / 2, 1), ry: Math.max(m.h / 2, 1) }));
      badge(m.x + m.w * 0.15, m.y + m.h * 0.15);
    } else if (m.shape === 'arrow') {
      const [[x1, y1], [x2, y2]] = m.points;
      const a = Math.atan2(y2 - y1, x2 - x1);
      const L = 13;
      const head = `M${x2 - L * Math.cos(a - 0.45)} ${y2 - L * Math.sin(a - 0.45)}L${x2} ${y2}L${x2 - L * Math.cos(a + 0.45)} ${y2 - L * Math.sin(a + 0.45)}`;
      for (const c of ['shape', 'hit']) grp.append(svg('path', { class: c, d: `M${x1} ${y1}L${x2} ${y2}${c === 'shape' ? head : ''}` }));
      badge(x1, y1);
    } else if (m.shape === 'pen' && m.points?.length) {
      const d = m.points.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
      for (const c of ['shape', 'hit']) grp.append(svg('path', { class: c, d }));
      badge(m.points[0][0], m.points[0][1]);
    } else return;
    // At rest a note is only its number. A click opens it (and another closes it); pointing at it shows no text.
    if (!preview) {
      grp.addEventListener('click', (e) => {
        e.stopPropagation();
        selectMark(S.hot === m.id ? null : m.id);
      });
    }
    g.append(grp);
  }

  function renderMarks() {
    if (!S.focus) return;
    if (stage) {
      stage.marksG.textContent = '';
      for (const m of shownMarks()) drawMark(stage.marksG, m);
    }
    renderRound();
    renderPop();
    paintVers();
    paintUnder();
    paintCounts();
  }

  /** The list beside the mock: every note of the round, with Claude's reply once there is one. */
  function renderRound() {
    const marks = roundMarks();
    const listed = S.round && marks.length > 0;
    if ($('#round').hidden === listed) {
      $('#focus').classList.toggle('with-round', listed);
      $('#round').hidden = !listed;
      resizeStage();
    }
    if (!listed) return;
    const replied = marks.filter(lastReply);
    const k = marks.length;
    $('#round-title').textContent = replied.length ? `Claude replied to your ${plural(k, 'note')}` : `Your ${plural(k, 'note')}`;
    const sent = marks.some((m) => m.status === 'sent');
    $('#round-sub').textContent = replied.length ? clock(lastReply(replied.at(-1)).at) : sent ? 'With Claude' : READ_ONLY ? '' : 'Not sent yet';
    $('#round-body').replaceChildren(...marks.map(roundCard));
  }
  function roundCard(m) {
    const r = lastReply(m);
    const b = el('button', { class: `rcard${S.hot === m.id ? ' hot' : ''}`, type: 'button', 'data-id': m.id });
    const top = el('div', { class: 'rcard-top' }, el('span', { class: 'n', text: m.n }));
    if (r) top.append(el('span', { class: `outcome${r.outcome === 'declined' ? ' no' : ''}`, text: OUTCOME[r.outcome] || '' }));
    else top.append(el('span', { text: m.status === 'sent' ? 'With Claude' : clock(m.createdAt) }));
    top.append(el('span', { class: 'grow' }));
    if (markV(m) !== viewV() && !READ_ONLY) top.append(el('span', { text: `on V${markV(m)}` }));
    b.append(top, el('p', { class: `rcard-you${r ? '' : ' only'}`, text: `${r ? 'You: ' : ''}${(r && (m.thread || []).findLast((t) => t.from === 'you')?.text) || m.text || '(no words: look at what it marks)'}` }));
    if (r) b.append(el('p', { class: 'rcard-claude', text: r.text }));
    const lit = (on) => stage?.marksG.querySelector(`[data-id="${CSS.escape(m.id)}"]`)?.classList.toggle('lit', on);
    b.addEventListener('mouseenter', () => lit(true));
    b.addEventListener('mouseleave', () => lit(false));
    b.addEventListener('click', () => selectMark(m.id));
    return b;
  }

  /** The open note, beside its pin: the note to write, or the conversation with Claude and a reply. */
  function renderPop(focusText = false) {
    const pop = $('#note-pop');
    const m = S.focus && S.hot ? marksOf(S.focus.screen, S.focus.state).find((x) => x.id === S.hot) : null;
    if (!m || m.shape === 'remove') {
      pop.hidden = true;
      pop.dataset.key = '';
      return;
    }
    // Don't rebuild under the author's caret when nothing about the note changed.
    const key = `${m.id}:${m.status}:${(m.thread || []).length}:${m.ack ? 1 : 0}:${viewV()}`;
    if (pop.dataset.key === key && !pop.hidden && pop.contains(document.activeElement)) return placePop(m);
    pop.dataset.key = key;
    const list = shownMarks();
    const i = list.findIndex((x) => x.id === m.id);
    const r = lastReply(m);
    const arrow = (dir, d) => el('button', { type: 'button', title: dir < 0 ? 'Previous note (←)' : 'Next note (→)', disabled: !list[i + dir], onclick: () => stepNote(dir) }, svgIcon(d));
    const head = el(
      'div',
      { class: 'mpop-head' },
      el('span', { class: 'n', text: m.n }),
      list.length > 1 ? el('span', { class: 'pager' }, arrow(-1, 'M10 3 5 8l5 5'), el('span', { text: `${i + 1} of ${list.length}` }), arrow(1, 'M6 3l5 5-5 5')) : null,
      r ? el('span', { class: `outcome${r.outcome === 'declined' ? ' no' : ''}`, text: OUTCOME[r.outcome] || '' }) : null,
      el('span', { class: 'grow' }),
      el('button', { class: 'icon-btn small', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => selectMark(null) }, svgIcon('M4 4l8 8M12 4l-8 8')),
    );
    const body = el('div', { class: 'mpop-body' });
    const foot = el('div', { class: 'mpop-foot' });
    const thread = m.thread || [];
    const msg = (who, at, text, claude) => el('p', { class: `msg${claude ? ' claude' : ''}` }, el('b', { text: `${who}${at ? ` · ${clock(at)}` : ''}` }), text);
    if (!READ_ONLY && !isPast() && (m.status || 'open') === 'open' && !thread.length) {
      // Not sent yet: the note itself, to write or change.
      const t = el('textarea', { rows: 2, placeholder: 'What should change here? Or ask a question.', 'aria-label': `Note ${m.n}` });
      t.value = m.text || '';
      t.addEventListener('input', () => {
        m.text = t.value;
        autosize(t);
        save();
        renderRound();
      });
      t.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        selectMark(null);
      });
      body.append(t);
      foot.append(el('button', { class: 'btn small ghost', type: 'button', text: 'Delete', onclick: () => deleteMark(m.id) }), el('span', { class: 'grow' }), el('button', { class: 'btn small', type: 'button', onclick: () => selectMark(null) }, 'Done', el('span', { class: 'kbd', text: '↵' })));
    } else {
      body.append(msg('You', m.createdAt, m.text || '(no words: look at what it marks)'));
      for (const t of thread) body.append(msg(t.from === 'claude' ? 'Claude' : 'You', t.at, t.text, t.from === 'claude'));
      if (READ_ONLY) {
        // the exported spec: read only
      } else if (m.status === 'sent') body.append(el('p', { class: 'mpop-hint', text: 'With Claude.' }));
      else if (needsYou(m)) {
        foot.append(
          el('button', { class: 'btn small', type: 'button', text: 'OK, leave it', onclick: () => ((m.ack = true), save(), renderMarks()) }),
          el('button', { class: 'btn small', type: 'button', text: 'Do it anyway', onclick: () => sendReply(m, 'Do it anyway.') }),
        );
      } else if (lastEntry(m)?.from === 'you') body.append(el('p', { class: 'mpop-hint', text: 'Your reply goes to Claude with the next send.' }));
      else {
        const t = el('textarea', { rows: 1, placeholder: 'Reply…', 'aria-label': 'Reply to Claude' });
        t.addEventListener('input', () => autosize(t));
        t.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          if (t.value.trim()) sendReply(m, t.value);
        });
        body.append(t);
      }
    }
    pop.replaceChildren(head, body);
    if (foot.childNodes.length) pop.append(foot);
    pop.hidden = false;
    const t = $('textarea', pop);
    if (t) autosize(t);
    placePop(m);
    if (focusText) t?.focus();
  }
  const svgIcon = (d) => {
    const s = svg('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    s.append(svg('path', { d }));
    return s;
  };

  /** Beside the pin, on the side away from what the note marks, kept inside the stage. */
  function placePop(m) {
    const pop = $('#note-pop');
    const host = $('#stage-body').getBoundingClientRect();
    const g = stage?.marksG.querySelector(`[data-id="${CSS.escape(m.id)}"]`);
    const a = (g?.querySelector('.num, .pin-body') || stage?.el || $('#stage-body')).getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const gap = 12;
    // What the note marks lies towards its middle: open on the other side of the number.
    const bodyRight = g && m.shape !== 'pin' ? anchorOf(m)[0] >= (m.shape === 'arrow' || m.shape === 'pen' ? m.points[0][0] : m.x + m.w * 0.15) : a.left < host.left + host.width / 2;
    let left = bodyRight ? a.left - gap - w : a.right + gap;
    if (left < host.left) left = a.right + gap;
    if (left + w > innerWidth - 8) left = Math.max(host.left, a.left - gap - w);
    const top = Math.max(host.top, Math.min(host.bottom - h, a.top - 8));
    pop.style.left = `${left - host.left}px`;
    pop.style.top = `${top - host.top}px`;
  }

  function stepNote(dir) {
    const list = shownMarks();
    const next = list[list.findIndex((x) => x.id === S.hot) + dir];
    if (next) selectMark(next.id);
  }

  /** The author answers Claude on a note: it joins the thread, and the note is open again to be sent. */
  async function sendReply(m, text) {
    try {
      await flush();
      const out = await api('POST', 'api/reply', { mark: m.id, text });
      Object.assign(m, { thread: out.thread, status: out.status, job: out.job });
      renderMarks();
    } catch (err) {
      toast(`Couldn’t reply: ${err.message}`);
    }
  }


  /** Open a note (its drawing and its popover), or close the open one with null. A note on another version opens there. */
  function selectMark(id) {
    if (!S.focus) return;
    const { screen, state } = S.focus;
    const m = id ? marksOf(screen, state).find((x) => x.id === id) : null;
    S.hot = m ? m.id : null;
    if (m && !READ_ONLY && markV(m) !== viewV()) {
      S.viewV = markV(m) === latestV(screen, state) ? null : markV(m);
      return renderStage();
    }
    renderMarks();
    if (!m || !stage || m.shape === 'note') return;
    // Bring the note into view in the mock.
    const [, ay] = anchorOf(m);
    try {
      const win = stage.iframe.contentWindow;
      if (ay < win.scrollY + 20 || ay > win.scrollY + win.innerHeight - 20) win.scrollTo({ top: Math.max(0, ay - win.innerHeight / 2), behavior: 'smooth' });
    } catch {}
  }

  function deleteMark(id) {
    const { screen, state } = S.focus;
    const st = stateNotes(screen, state);
    if (!st) return;
    st.marks = st.marks.filter((m) => m.id !== id);
    if (S.hot === id) S.hot = null;
    save();
    renderMarks();
    paintRemoval();
  }

  function addMark(fields) {
    const { screen, state } = S.focus;
    const m = newMark(screen, state, fields);
    if (m.shape !== 'note') {
      const [ax, ay] = anchorOf(m);
      m.target = targetAt(ax, ay);
    }
    S.hot = m.id;
    save();
    setTool('select');
    renderMarks();
    renderPop(true); // write its note now
    return m;
  }

  const DRAW = ['box', 'ellipse', 'arrow', 'pen'];
  function setTool(tool) {
    if (READ_ONLY || isPast() || !['select', 'pin', ...DRAW].includes(tool)) tool = 'select';
    S.tool = tool;
    if (DRAW.includes(tool)) {
      S.draw = tool;
      store.set('draw', tool);
    }
    $$('#dock button[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    $('#draw-btn').setAttribute('aria-pressed', String(DRAW.includes(tool)));
    $('#shapes').hidden = !DRAW.includes(tool);
    stage?.overlay.classList.toggle('drawing', tool !== 'select');
    if (tool !== 'select') {
      closeFloats();
      if (S.hot) selectMark(null);
    }
  }

  // ---------- full screen ----------

  // ---------- the toolbar ----------

  /** Where the author left the toolbar (kept inside the window), or docked at the left edge. */
  function placeDock() {
    const bar = $('#dock');
    if (!S.dock) {
      bar.classList.remove('moved');
      bar.style.left = bar.style.top = '';
      return;
    }
    const r = bar.getBoundingClientRect();
    bar.classList.add('moved');
    bar.style.left = `${Math.max(8, Math.min(innerWidth - r.width - 8, S.dock.x))}px`;
    bar.style.top = `${Math.max(8, Math.min(innerHeight - r.height - 8, S.dock.y))}px`;
  }

  function wireDock() {
    const pick = (tool) => setTool(S.tool === tool ? 'select' : tool);
    $$('#dock button[data-tool]').forEach((b) => b.addEventListener('click', () => pick(b.dataset.tool)));
    $('#draw-btn').addEventListener('click', () => (DRAW.includes(S.tool) ? setTool('select') : setTool(S.draw)));
    $('#ask-tool').addEventListener('click', () => toggleAsk($('#askbox').hidden));
    $('#askbox').addEventListener('submit', askHere);
    $('#askbox-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) askHere(e);
    });
    for (const text of ['What’s the best design call here, and why?', 'How does this look at 768 wide?', 'Can we build this with the product’s design system?']) {
      $('#ask-sugs').append(el('button', { type: 'button', text, onclick: () => (($('#askbox-text').value = text), $('#askbox-text').focus()) }));
    }
    // Drag by the grip; double-click docks it back.
    const bar = $('#dock');
    const grip = $('#dock-grip');
    let drag = null;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = bar.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      grip.setPointerCapture(e.pointerId);
      bar.classList.add('dragging');
      e.preventDefault();
    });
    grip.addEventListener('pointermove', (e) => {
      if (!drag) return;
      S.dock = { x: e.clientX - drag.dx, y: e.clientY - drag.dy };
      placeDock();
    });
    const drop = () => {
      if (!drag) return;
      drag = null;
      bar.classList.remove('dragging');
      store.set('dockV', S.dock);
    };
    grip.addEventListener('pointerup', drop);
    grip.addEventListener('pointercancel', drop);
    grip.addEventListener('dblclick', () => {
      S.dock = null;
      store.set('dockV', null);
      placeDock();
    });
    addEventListener('resize', () => S.focus && placeDock());
    placeDock();
  }





  function wireDrawing(overlay, s) {
    let start = null;
    let pts = null;
    let drew = false; // the click that ends a drag isn't a click on the empty canvas: keep the new mark selected
    const toDoc = (e) => {
      const r = s.getBoundingClientRect();
      const z = r.width / stage.dev.width;
      return [(e.clientX - r.left) / z + stage.sx, (e.clientY - r.top) / z + stage.sy];
    };
    const shapeFrom = (a, b) => {
      if (S.tool === 'arrow') return { shape: 'arrow', points: [a, b], ...bbox([a, b]) };
      if (S.tool === 'pen') return { shape: 'pen', points: pts, ...bbox(pts) };
      return { shape: S.tool, ...bbox([a, b]) };
    };
    // The mock scrolls under the marks even while a tool is on.
    overlay.addEventListener(
      'wheel',
      (e) => {
        try {
          stage.iframe.contentWindow.scrollBy(e.deltaX, e.deltaY);
          e.preventDefault();
        } catch {}
      },
      { passive: false },
    );
    s.addEventListener('pointerdown', (e) => {
      if (S.tool === 'select' || e.button !== 0) return;
      e.preventDefault();
      s.setPointerCapture(e.pointerId);
      start = toDoc(e);
      pts = [start];
    });
    s.addEventListener('pointermove', (e) => {
      if (!start) return;
      const p = toDoc(e);
      if (S.tool === 'pen') {
        const last = pts[pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2) pts.push(p);
      }
      if (S.tool === 'pin') return;
      stage.previewG.textContent = '';
      drawMark(stage.previewG, { ...shapeFrom(start, p), status: 'open' }, true);
    });
    const end = (e) => {
      if (!start) return;
      const a = start;
      const b = toDoc(e);
      start = null;
      drew = true;
      stage.previewG.textContent = '';
      if (S.tool === 'pin') return addMark({ shape: 'pin', x: a[0], y: a[1] });
      const size = S.tool === 'pen' ? Math.max(bbox(pts).w, bbox(pts).h) : Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (size < 6) return; // a click with a drag tool: wait for a real drag
      if (S.tool === 'pen') pts.push(b);
      addMark(shapeFrom(a, b));
    };
    s.addEventListener('pointerup', end);
    s.addEventListener('pointercancel', () => {
      start = null;
      stage.previewG.textContent = '';
    });
    s.addEventListener('click', (e) => {
      if (drew) return void (drew = false);
      if (S.tool === 'select' && !e.target.closest('.mk')) selectMark(null, false);
    });
    s.addEventListener('pointerdown', () => (drew = false), true);
  }

  // ---------- live updates ----------

  function connect() {
    if (READ_ONLY) return;
    const es = new EventSource('api/stream');
    es.onmessage = (e) => {
      let ev;
      try {
        ev = JSON.parse(e.data);
      } catch {
        return;
      }
      if (ev.type === 'hello' || ev.type === 'claude') {
        S.claude = ev.claude;
        paintClaude();
        if (ev.type === 'hello') refresh(); // after a reconnect, catch up
      } else if (ev.type === 'jobs') {
        const was = new Map(S.jobs.map((j) => [j.id, j.status]));
        S.jobs = ev.jobs;
        if (ev.versions) setVersions(ev.versions);
        // An ask has no note to hang its answer on: say it when it lands.
        for (const j of S.jobs) if (j.kind === 'ask' && j.status === 'done' && was.has(j.id) && was.get(j.id) !== 'done' && j.summary) toast(`Claude: ${j.summary}`);
        paintClaude();
        paintWorking();
        if (S.focus) {
          paintUnder();
          paintPrimary();
        }
      } else if (ev.type === 'notes') {
        if (ev.from !== CLIENT) mergeIncoming(ev.notes);
      } else if (ev.type === 'file') {
        if (ev.path === 'board.json' || ev.path === 'project.json') refresh();
        else if (ev.path.startsWith('assets/') || ev.path === 'theme.css') [...frames].forEach(reloadFrame);
        else if (ev.path.startsWith('components/')) {
          // A shared component changed: every state that shows it (or was missing it) reloads.
          const name = CSS.escape(ev.path.slice(11).replace(/\.html$/, ''));
          for (const f of [...frames]) {
            let uses = true;
            try {
              const d = f.iframe.contentDocument;
              if (d?.body) uses = !!d.querySelector(`[data-component="${name}"], [data-component-missing="${name}"]`);
            } catch {}
            if (uses) reloadFrame(f);
          }
        }
        else for (const f of [...frames]) if (f.file === ev.path) reloadFrame(f);
      }
    };
  }

  let refreshing = null;
  async function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const d = await api('GET', 'api/project');
        S.project = d.project;
        S.board = d.board;
        S.devices = d.devices || null;
        S.jobs = d.jobs;
        S.claude = d.claude;
        mergeIncoming(d.notes);
        setVersions(d.versions);
        if (signature() !== S.sig) {
          const sc = $('#board');
          const [l, t] = [sc.scrollLeft, sc.scrollTop];
          renderBoard();
          sc.scrollLeft = l;
          sc.scrollTop = t;
          if (S.focus) {
            const d2 = focusData();
            if (!d2) {
              const first = findScreen(S.focus.screen)?.screen.states?.[0];
              if (first) openFocus(S.focus.screen, first.id);
              else closeFocus();
            } else {
              paintFocus();
              if (!isPast() && stage && (stage.rec.file !== d2.state.file || !sameDevice(stage.dev, deviceOf(d2.screen.id, d2.state.id)))) renderStage();
            }
          }
        } else paintTexts();
        paintClaude();
        paintWorking();
      } catch {}
    })().finally(() => (refreshing = null));
    return refreshing;
  }

  // ---------- the sidebar: flows and screens ----------

  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';

  function setSide(open) {
    S.side = !!open;
    store.set('side', S.side);
    document.body.classList.toggle('side-open', S.side);
    $('#side-btn').setAttribute('aria-expanded', String(S.side));
    $('#side').inert = !S.side;
    if (stage) requestAnimationFrame(resizeStage);
    if (S.side) paintCurrent(true);
  }

  function renderSide() {
    const tree = $('#side-tree');
    tree.textContent = '';
    for (const flow of S.board.flows) {
      const screens = flow.screens || [];
      const folded = S.folded.has(flow.id);
      const list = el('ul', { class: 's-screens' });
      for (const screen of screens) {
        const n = (screen.states || []).length;
        const btn = el(
          'button',
          { class: 's-screen', type: 'button', 'data-screen': screen.id, onclick: () => goScreen(screen.id) },
          el('span', { class: 's-work', hidden: true }),
          el('span', { class: 's-title', 'data-t': `screen:${screen.id}:title`, text: screen.title || screen.id }),
          ...screenDevices(screen).map((d) => el('span', { class: 's-dev', title: `Designed for ${deviceText(d)}` }, deviceIcon(d))),
          el('span', { class: 's-badge', 'data-screen': screen.id, hidden: true }),
          el('span', { class: 's-states', text: n, title: plural(n, 'state') }),
        );
        list.append(el('li', { 'data-screen': screen.id }, btn));
      }
      const caret = el('button', { class: 's-caret', type: 'button', 'aria-expanded': String(!folded), 'aria-label': `Fold ${flow.title || flow.id}`, onclick: () => fold(flow.id) });
      caret.innerHTML = CHEVRON;
      tree.append(
        el(
          'div',
          { class: `s-flow${folded ? ' folded' : ''}`, 'data-flow': flow.id },
          el(
            'div',
            { class: 's-flow-row' },
            caret,
            el(
              'button',
              { class: 's-flow-btn', type: 'button', onclick: () => goFlow(flow.id) },
              el('span', { class: 's-flow-title', 'data-t': `flow:${flow.id}:title`, text: flow.title || flow.id }),
              el('span', { class: 's-work', hidden: true }),
              el('span', { class: 's-count', text: screens.length, title: plural(screens.length, 'screen') }),
            ),
          ),
          list,
        ),
      );
    }
    applyFilter();
    paintCounts();
    paintWorking();
    paintCurrent(false);
  }

  /** The devices a screen's states use other than the project's, one per device. */
  function screenDevices(screen) {
    const seen = new Map();
    for (const st of screen.states || []) {
      const d = deviceOf(screen.id, st.id);
      if (!sameDevice(d, defaultDevice())) seen.set(deviceText(d), d);
    }
    return [...seen.values()];
  }

  function fold(id) {
    if (S.folded.has(id)) S.folded.delete(id);
    else S.folded.add(id);
    store.set('folded', [...S.folded]);
    const f = $(`#side-tree .s-flow[data-flow="${CSS.escape(id)}"]`);
    f?.classList.toggle('folded', S.folded.has(id));
    f?.querySelector('.s-caret')?.setAttribute('aria-expanded', String(!S.folded.has(id)));
  }

  function applyFilter() {
    const q = S.filter.trim().toLowerCase();
    const tree = $('#side-tree');
    tree.classList.toggle('filtering', !!q);
    let any = false;
    for (const f of $$('.s-flow', tree)) {
      const flow = findFlow(f.dataset.flow);
      const flowHit = !q || `${flow?.title} ${flow?.id}`.toLowerCase().includes(q);
      let shown = 0;
      for (const li of $$('li[data-screen]', f)) {
        const s = findScreen(li.dataset.screen)?.screen;
        const hit = flowHit || `${s?.title} ${s?.id}`.toLowerCase().includes(q);
        li.hidden = !hit;
        if (hit) shown++;
      }
      f.hidden = !!q && !shown && !flowHit;
      any ||= !f.hidden;
    }
    $('#side-none').hidden = !q || any;
  }

  /** Mark the screen in view (or in focus) and its flow; keep it visible in the sidebar. */
  function setCurrent(id, reveal) {
    if (S.current === id && !reveal) return;
    S.current = id;
    paintCurrent(reveal);
  }
  function paintCurrent(reveal) {
    const flowId = S.current ? findScreen(S.current)?.flow.id : null;
    $$('#side-tree .s-screen').forEach((b) => (b.dataset.screen === S.current ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
    $$('#side-tree .s-flow').forEach((f) => f.classList.toggle('current', f.dataset.flow === flowId));
    const cur = $('#side-tree .s-screen[aria-current="true"]');
    if (cur && S.side && (reveal || !$('#side').matches(':hover'))) {
      const box = $('#side-tree');
      const r = cur.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const margin = reveal ? 60 : 8; // a jump centres it; scrolling the board only keeps it in view
      if (r.top < b.top + margin || r.bottom > b.bottom - margin) box.scrollTop += r.top - b.top - b.height / 2 + r.height / 2;
    }
  }

  /** Which screens shimmer (or wait), as dots in the sidebar; the Whole app item says what an app job is doing. */
  function paintSideWorking(by) {
    $$('#side-tree .s-screen').forEach((b) => ($('.s-work', b).hidden = by.get(b.dataset.screen) !== 'updating'));
    $$('#side-tree .s-flow').forEach((f) => {
      const flow = findFlow(f.dataset.flow);
      const busy = (flow?.screens || []).some((s) => by.get(s.id) === 'updating') || S.jobs.some((j) => isActive(j) && j.kind === 'flow' && j.flow === f.dataset.flow);
      $('.s-flow-row .s-work', f).hidden = !busy;
    });
    const app = S.jobs.filter((j) => j.kind === 'app' && ['queued', 'offered', 'running'].includes(j.status));
    const running = app.some(isActive);
    $('#side-app-work').hidden = !running;
    $('#side-app-sub').textContent = running ? 'Claude is updating every screen' : app.length ? 'A request is waiting for Claude' : 'Brand, design, wording';
  }

  const board = () => $('#board');
  function goFlow(id) {
    if (S.focus) {
      const first = (findFlow(id)?.screens || []).find((s) => (s.states || []).length);
      if (first) openFocus(first.id, first.states[0].id);
      return;
    }
    const sec = $(`#board .flow[data-flow="${CSS.escape(id)}"]`);
    if (!sec) return;
    spyHold = Date.now() + 800;
    const first = findFlow(id)?.screens?.[0];
    if (first) setCurrent(first.id, true);
    board().scrollTo({ top: Math.max(0, sec.offsetTop - 8), left: 0, behavior: 'smooth' });
  }
  function goScreen(id) {
    const hit = findScreen(id);
    if (!hit) return;
    if (S.focus) {
      if ((hit.screen.states || []).length) openFocus(id, hit.screen.states[0].id);
      return;
    }
    const sc = $(`#board .screen[data-screen="${CSS.escape(id)}"]`);
    const sec = sc?.closest('.flow');
    if (!sc) return;
    spyHold = Date.now() + 800;
    setCurrent(id, true);
    board().scrollTo({ top: Math.max(0, (sc === sec.querySelector('.screen') ? sec.offsetTop : sc.offsetTop) - 8), left: 0, behavior: 'smooth' });
    sc.classList.remove('flash');
    void sc.offsetWidth;
    sc.classList.add('flash');
    setTimeout(() => sc.classList.remove('flash'), 1500);
  }

  // The screen in view: the one showing the most of itself in the board's viewport.
  let io = null;
  let spyHold = 0;
  const seen = new Map();
  function spy() {
    io?.disconnect();
    seen.clear();
    if (!('IntersectionObserver' in window)) return;
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.dataset.screen, e.isIntersecting ? e.intersectionRect.width * e.intersectionRect.height : 0);
        spyNow();
      },
      { root: board(), threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] },
    );
    $$('#board .screen').forEach((s) => io.observe(s));
  }
  function spyNow() {
    if (S.focus || Date.now() < spyHold) return;
    let best = null;
    let area = 0;
    for (const [id, a] of seen) if (a > area) [best, area] = [id, a];
    if (best) setCurrent(best, false);
  }

  // ---------- the Whole app panel ----------

  const appOpen = () => !$('#app-panel').hidden;
  const SCOPE_HINT = {
    app: 'Claude changes the theme first (theme.css, shared by every mock), then the mocks that still need it. While it works, no other job touches any screen.',
    flow: 'Claude changes every screen in this flow. Other flows keep working in parallel.',
    screen: 'Claude changes this screen’s states, like marks sent from it.',
    any: 'For something new (screens, states, a flow): Claude decides where it goes.',
  };

  function openApp(scope = 'app') {
    closePops(null);
    $('#app-panel').hidden = false;
    document.body.classList.add('app-open');
    $('#side-app').setAttribute('aria-current', 'true');
    fillScopes(scope);
    paintApp(true);
    renderAsks();
    if (!READ_ONLY) setTimeout(() => $('#ask-text').focus(), 0);
  }
  function closeApp() {
    if (!appOpen()) return;
    $('#app-panel').hidden = true;
    document.body.classList.remove('app-open');
    $('#side-app').removeAttribute('aria-current');
  }

  function fillScopes(value) {
    const sel = $('#ask-scope');
    sel.textContent = '';
    sel.append(el('option', { value: 'app', text: `Whole app · every screen (${allScreenIds().length})` }));
    if (S.board.flows.length) {
      const g = el('optgroup', { label: 'One flow' });
      for (const f of S.board.flows) g.append(el('option', { value: `flow:${f.id}`, text: `${f.title || f.id} · ${plural((f.screens || []).length, 'screen')}` }));
      sel.append(g);
      const g2 = el('optgroup', { label: 'One screen' });
      for (const f of S.board.flows) for (const s of f.screens || []) g2.append(el('option', { value: `screen:${s.id}`, text: `${s.title || s.id} (${f.title || f.id})` }));
      sel.append(g2);
    }
    sel.append(el('option', { value: 'any', text: 'Something new · Claude decides where' }));
    sel.value = value;
    if (sel.value !== value) sel.value = 'app';
    paintHint();
  }
  const paintHint = () => ($('#ask-hint').textContent = SCOPE_HINT[$('#ask-scope').value.split(':')[0]] || '');

  function paintApp(force) {
    const t = $('#n-app');
    if (force || document.activeElement !== t) t.value = S.notes.app?.note || '';
    t.readOnly = READ_ONLY;
    autosize(t);
    renderAsks();
  }

  function scopeLabel(a) {
    const sc = scopeOf(a);
    if (sc === 'app') return 'Whole app';
    if (sc === 'export') return 'Export';
    if (sc === 'flow') return `${findFlow(a.flow)?.title || a.flow} flow`;
    if (sc === 'screen') return findScreen(a.screen)?.screen.title || a.screen;
    return 'Anywhere';
  }

  function renderAsks() {
    const list = $('#asks-list');
    list.textContent = '';
    const asks = [...S.notes.asks].reverse();
    for (const a of asks) {
      const job = a.job ? S.jobs.find((j) => j.id === a.job) : null;
      let chip = a.status || 'open';
      let label = { open: 'Open', sent: 'With Claude', done: 'Done' }[chip] || chip;
      if (job?.status === 'queued') label = 'Waiting for Claude';
      else if (job && isActive(job)) label = 'Claude is working';
      else if (job?.status === 'failed') [chip, label] = ['open', 'Failed'];
      list.append(
        el(
          'li',
          { class: `ask ${chip}` },
          el('p', { class: 'ask-text', text: a.text }),
          el('div', { class: 'ask-meta' }, el('span', { class: 'ask-scope', text: scopeLabel(a) }), el('span', { class: `chip ${chip}`, text: label }), el('span', { class: 'muted', text: ago(a.createdAt) })),
          job?.summary || job?.error ? el('p', { class: 'ask-summary', text: job.summary || job.error }) : null,
        ),
      );
    }
    $('#asks-empty').hidden = asks.length > 0;
    $('#asks-count').textContent = asks.length ? `· ${asks.length}` : '';
  }

  async function sendAsk(e) {
    e.preventDefault();
    const text = $('#ask-text').value.trim();
    if (!text) return;
    const [kind, id] = $('#ask-scope').value.split(':');
    const body = { text, scope: kind === 'any' ? null : kind, flow: kind === 'flow' ? id : null, screen: kind === 'screen' ? id : null };
    const btn = $('#ask-send');
    btn.disabled = true;
    try {
      await flush();
      const r = await api('POST', 'api/ask', body);
      if (!S.notes.asks.some((a) => a.id === r.ask.id)) S.notes.asks.push({ ...r.ask, status: 'sent', job: r.jobs[0]?.id || null });
      S.jobs = [...S.jobs.filter((j) => !r.jobs.some((x) => x.id === j.id)), ...r.jobs];
      $('#ask-text').value = '';
      renderAsks();
      paintClaude();
      paintWorking();
      paintCounts();
      toast(r.connected ? 'Sent to Claude.' : 'Queued. Claude picks it up when it connects.');
    } catch (err) {
      toast(`Couldn’t send: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  }

  const EXPORT_TEXT = 'export the spec';

  /** Export is a request like Ask: it becomes an export job, and Claude writes the spec into the product repo. */
  async function sendExport(e) {
    e.preventDefault();
    const text = $('#export-text').value.trim();
    if (!text) return;
    const btn = $('#export-send');
    btn.disabled = true;
    try {
      await flush();
      const r = await api('POST', 'api/ask', { text, scope: 'export' });
      if (!S.notes.asks.some((a) => a.id === r.ask.id)) S.notes.asks.push({ ...r.ask, status: 'sent', job: r.jobs[0]?.id || null });
      S.jobs = [...S.jobs.filter((j) => !r.jobs.some((x) => x.id === j.id)), ...r.jobs];
      $('#export-text').value = EXPORT_TEXT;
      closePops(null);
      renderAsks();
      paintClaude();
      toast(r.connected ? 'Sent to Claude: it’s writing the spec.' : 'Queued. Claude writes the spec when it connects.');
    } catch (err) {
      toast(`Couldn’t send: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- controls ----------

  let toastTimer = null;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3600);
  }

  async function sendToClaude(screen = null) {
    try {
      await flush();
      const r = await api('POST', 'api/send', { screen });
      const n = r.jobs.length;
      if (!n) toast('Nothing open to send.');
      else if (r.connected) toast(`Sent to Claude: ${n} job${n === 1 ? '' : 's'}.`);
      else toast(`Queued ${n} job${n === 1 ? '' : 's'}. Claude picks ${n === 1 ? 'it' : 'them'} up when it connects.`);
      S.jobs = [...S.jobs.filter((j) => !r.jobs.some((x) => x.id === j.id)), ...r.jobs];
      paintClaude();
      paintWorking();
    } catch (err) {
      toast(`Couldn’t send: ${err.message}`);
    }
  }

  function closePops(except) {
    for (const [btn, pop] of [['#activity-btn', '#activity'], ['#export-btn', '#export-pop']]) {
      if (pop === except) continue;
      $(pop).hidden = true;
      $(btn).setAttribute('aria-expanded', 'false');
    }
  }
  function togglePop(btn, pop, render) {
    const open = $(pop).hidden;
    closePops(pop);
    $(pop).hidden = !open;
    $(btn).setAttribute('aria-expanded', String(open));
    if (open && render) render();
  }

  function wire() {
    if (READ_ONLY) {
      document.documentElement.classList.add('readonly');
      $('#readonly-tag').hidden = false;
      $('#claude-pill').hidden = true;
    }
    $('#back').addEventListener('click', closeFocus);
    $('#send-btn').addEventListener('click', () => sendToClaude(null));
    $('#activity-btn').addEventListener('click', () => togglePop('#activity-btn', '#activity', renderActivity));
    $('#export-btn').addEventListener('click', () =>
      togglePop('#export-btn', '#export-pop', () => {
        $('#export-dest').textContent = S.project?.repo ? `Writes to ${S.project.repo}/docs/design/${S.project.slug}/` : '';
        const t = $('#export-text');
        if (!t.value.trim()) t.value = EXPORT_TEXT;
        t.focus();
        t.setSelectionRange(t.value.length, t.value.length);
      }),
    );
    $('#export-form').addEventListener('submit', sendExport);
    $('#export-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendExport(e);
    });
    wireDock();
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.pop-wrap')) closePops(null);
    });
    // sidebar and the Whole app panel
    $('#side-btn').addEventListener('click', () => setSide(!S.side));
    $('#side-filter').addEventListener('input', (e) => {
      S.filter = e.target.value;
      applyFilter();
    });
    $('#side-app').addEventListener('click', () => (appOpen() ? closeApp() : openApp('app')));
    $('#ask-btn').addEventListener('click', () => openApp(S.focus ? `screen:${S.focus.screen}` : 'app'));
    $('#app-close').addEventListener('click', closeApp);
    $('#ask-scope').addEventListener('change', paintHint);
    $('#ask-form').addEventListener('submit', sendAsk);
    $('#ask-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendAsk(e);
    });
    $('#n-app').addEventListener('input', (e) => {
      S.notes.app = { ...(S.notes.app || {}), note: e.target.value };
      autosize(e.target);
      save();
    });

    // zoom
    $('#zoom-range').addEventListener('input', (e) => setZoom(e.target.value));
    $('#zoom-out').addEventListener('click', () => setZoom(S.zoom - 0.05));
    $('#zoom-in').addEventListener('click', () => setZoom(S.zoom + 0.05));

    // the review workspace
    $('#primary').addEventListener('click', onPrimary);
    $('#prev-state').addEventListener('click', () => step(-1));
    $('#next-state').addEventListener('click', () => step(1));
    $('#viewing-back').addEventListener('click', () => (S.compare ? setCompare(false) : showVersion(latestV(S.focus.screen, S.focus.state))));
    $('#viewing-compare').addEventListener('click', () => setCompare(true));
    $('#viewing-restore').addEventListener('click', restoreViewed);
    $('#decided-back').addEventListener('click', closeDecided);
    $('#decided-export').addEventListener('click', () => {
      closeDecided();
      $('#export-text').value = EXPORT_TEXT;
      $('#export-form').requestSubmit();
    });
    $('#list-btn').addEventListener('click', () => {
      S.round = !S.round;
      renderMarks();
    });
    $('#round-close').addEventListener('click', () => {
      S.round = false;
      renderMarks();
    });
    $('#more-btn').addEventListener('click', () => {
      const open = $('#more-pop').hidden;
      closeFloats();
      $('#more-pop').hidden = !open;
      $('#more-btn').setAttribute('aria-expanded', String(open));
      if (open) paintPanelNotes(true);
    });
    $('#progress').addEventListener('click', startReview);
    $('#flag-state').addEventListener('click', () => S.focus && flagState(S.focus.screen, S.focus.state));
    $('#flag-screen').addEventListener('click', () => S.focus && flagScreen(S.focus.screen));
    $('#n-screen').addEventListener('input', (e) => {
      if (!S.focus) return;
      const s = (S.notes.screens[S.focus.screen] ||= { note: '', states: {} });
      s.note = e.target.value;
      autosize(e.target);
      paintBoardNotes();
      save();
    });
    $('#n-state').addEventListener('input', (e) => {
      if (!S.focus) return;
      ensureState(S.focus.screen, S.focus.state).note = e.target.value;
      autosize(e.target);
      save();
    });
    addEventListener('resize', resizeStage);
    if (window.ResizeObserver) new ResizeObserver(() => resizeStage()).observe($('#stage-body'));
    document.addEventListener('keydown', onKey);
    addEventListener('hashchange', fromHash);
  }

  function resizeStage() {
    if (!stage) return;
    const z = stageZoom(stage.dev);
    stage.z = z;
    sizeFrame(stage.rec, z);
    const m = S.hot && shownMarks().find((x) => x.id === S.hot);
    if (m && !$('#note-pop').hidden) placePop(m);
  }

  function onKey(e) {
    const typing = e.target.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
    if (e.key === 'Escape') {
      if (typing && e.target.ownerDocument === document && !e.target.closest('#note-pop')) return e.target.blur();
      if (!$('#activity').hidden || !$('#export-pop').hidden) return closePops(null);
      if (appOpen()) return closeApp();
      if (S.focus && (!$('#more-pop').hidden || !$('#askbox').hidden)) return closeFloats();
      if (!$('#decided').hidden) return closeDecided();
      if (S.focus && S.compare) return setCompare(false);
      if (S.focus && S.tool !== 'select') return setTool('select');
      if (S.focus && S.hot) return selectMark(null);
      if (S.focus) return closeFocus();
      return;
    }
    if (S.focus && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && $('#primary').dataset.act === 'send' && !$('#primary').hidden) {
      e.preventDefault();
      return onPrimary();
    }
    if (!S.focus && !READ_ONLY && e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      setSide(true);
      return $('#side-filter').focus();
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '[' && !S.focus) {
      e.preventDefault();
      return setSide(!S.side);
    }
    const k = e.key.toLowerCase();
    if (S.focus) {
      if (!READ_ONLY && !isPast() && TOOL_KEYS[k]) {
        e.preventDefault();
        return setTool(TOOL_KEYS[k] === 'draw' ? S.draw : TOOL_KEYS[k]);
      }
      if (k === 'a') return approve(true);
      if (k === 'r') {
        S.round = !S.round;
        return renderMarks();
      }
      if (k === '/') {
        e.preventDefault();
        return toggleAsk(true);
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        return S.hot ? stepNote(dir) : step(dir); // with a note open, the arrows walk the notes
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (e.target.ownerDocument !== document) return; // let the mock scroll
        e.preventDefault();
        return stepScreen(e.key === 'ArrowUp' ? -1 : 1);
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && S.hot && !READ_ONLY) {
        const m = marksOf(S.focus.screen, S.focus.state).find((x) => x.id === S.hot);
        if (m && (m.status || 'open') === 'open' && !(m.thread || []).length) {
          e.preventDefault();
          deleteMark(m.id);
        }
      }
      return;
    }
    if (!READ_ONLY && k === '/') {
      e.preventDefault();
      return openApp('app');
    }
    if (k === '-' || k === '_') setZoom(S.zoom - 0.05);
    else if (k === '=' || k === '+') setZoom(S.zoom + 0.05);
    else if (k === '0') setZoom(0.55);
  }

  function fromHash() {
    const m = decodeURIComponent(location.hash.slice(1)).match(/^([a-z0-9-]+)\/([a-z0-9-]+)$/);
    if (m) {
      if (!S.focus || S.focus.screen !== m[1] || S.focus.state !== m[2]) openFocus(m[1], m[2]);
    } else if (S.focus) closeFocus();
  }

  async function boot() {
    wire();
    if (store.get('side', null) == null && innerWidth < 900) S.side = false;
    setSide(S.side);
    try {
      await load();
    } catch (err) {
      $('#project-name').textContent = 'Couldn’t load the project';
      toast(err.message);
      return;
    }
    setZoom(S.zoom);
    renderBoard();
    paintClaude();
    fromHash();
    connect();
    // Relative times in Activity stay fresh.
    setInterval(() => !$('#activity').hidden && renderActivity(), 30_000);
  }

  // Exposed for tests and screenshots.
  window.dddBoard = { state: S, openFocus, closeFocus, addMark, setTool, setZoom, selectMark, showVersion, approve, setSide, openApp, closeApp, goScreen, goFlow };

  boot();
})();
