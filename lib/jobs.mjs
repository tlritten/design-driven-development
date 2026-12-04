// The job queue on disk and the context packs. Node built-ins only.
//
// A job is work handed to Claude: one per screen with open marks (or a screen-scoped ask),
// one per unscoped ask, one per whole-app or flow request (kind "app" or "flow"), which is
// exclusive over the screens it covers (see jobCoverage and the server's runnable()), and one per
// export request (kind "export"), which writes the spec into the product repo and changes no screen. It lives in jobs/<id>.json; jobs/<id>.md is its context pack,
// everything a background worker needs to do it alone. These functions are synchronous and
// assume the caller serializes writers (the server's queue, or withFileLock in the scripts).

import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { listComponents, screensUsing } from './components.mjs';
import { describeDevice, deviceText, resolveDevice, sameDevice, templateFor } from './devices.mjs';
import { applyReplies, checkReplies, recordVersions } from './review.mjs';
import { allScreens, describeBoard, findFlow, findScreen, loadBoard, loadNotes, loadProject, logEvent, newId, nowIso, paths, PLUGIN_ROOT, readJson, saveNotes, writeJsonAtomic } from './project.mjs';

export const STATUSES = ['queued', 'offered', 'running', 'done', 'failed'];
export const ACTIVE = new Set(['queued', 'offered', 'running']);

export const jobFile = (dir, id) => join(paths(dir).jobs, `${id}.json`);
export const packFile = (dir, id) => join(paths(dir).jobs, `${id}.md`);

export function loadJobs(dir) {
  const jdir = paths(dir).jobs;
  if (!existsSync(jdir)) return [];
  return readdirSync(jdir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson(join(jdir, f)))
    .filter(Boolean)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
}

export const loadJob = (dir, id) => (/^j_[a-z0-9]+$/.test(id) ? readJson(jobFile(dir, id)) : null);
export const saveJob = (dir, job) => writeJsonAtomic(jobFile(dir, job.id), job);

/** The scope of an ask: "app", "flow", "screen", "export" (write the spec), or null (a loose ask: Claude decides where). */
export const askScope = (a) => (['app', 'flow', 'screen', 'export'].includes(a.scope) ? a.scope : a.screen ? 'screen' : null);

/**
 * The screens a job may change, for exclusivity: { all, screens }. An app job covers every screen
 * (all: true, including screens added while it runs); a flow job its flow's screens; a screen job
 * its screen; a loose ask and an export nothing (they run alongside everything: an export reads the
 * board and changes no screen).
 */
export function jobCoverage(board, job) {
  if (job.kind === 'app') return { all: true, screens: allScreens(board).map(({ screen }) => screen.id) };
  if (job.kind === 'flow') return { all: false, screens: (findFlow(board, job.flow)?.screens || []).map((s) => s.id) };
  // A screen job whose marks are on shared components also holds the screens that use them (job.covers).
  if (job.screen) return { all: false, screens: [...new Set([job.screen, ...(job.covers || [])])] };
  return { all: false, screens: [] };
}

/** Open marks of a screen in notes, as [{ state, mark }]. */
function openMarks(notes, screenId) {
  const out = [];
  for (const [state, s] of Object.entries(notes.screens[screenId]?.states || {})) for (const m of s.marks || []) if ((m.status || 'open') === 'open') out.push({ state, mark: m });
  return out;
}

/**
 * Turn open marks and asks into jobs (POST /api/send, /api/ask).
 *   screen   only this screen's marks and asks
 *   askIds   only these asks (and no marks)
 * One job per screen with open marks or a screen-scoped ask; one per unscoped ask; one per app, flow
 * or export ask.
 * Marks and asks become "sent" with their job id. Returns the new jobs.
 */
export function createJobs(dir, { screen = null, askIds = null } = {}) {
  const notes = loadNotes(dir);
  const board = loadBoard(dir);
  const at = nowIso();
  const byScreen = new Map(); // screen id → { marks, asks }
  const loose = [];
  const wide = []; // app, flow and export asks: one job each
  const slot = (id) => byScreen.get(id) || byScreen.set(id, { marks: [], asks: [] }).get(id);

  if (!askIds) {
    const screens = screen ? [screen] : Object.keys(notes.screens);
    for (const id of screens) {
      if (!findScreen(board, id)) continue; // marks on a screen no longer on the board wait
      const marks = openMarks(notes, id);
      if (marks.length) slot(id).marks.push(...marks);
    }
  }
  for (const ask of notes.asks) {
    if ((ask.status || 'open') !== 'open') continue;
    if (askIds && !askIds.includes(ask.id)) continue;
    const scope = askScope(ask);
    if (screen && (scope !== 'screen' || ask.screen !== screen)) continue;
    if (scope === 'app' || scope === 'export' || (scope === 'flow' && findFlow(board, ask.flow))) wide.push(ask);
    else if (scope === 'screen' && findScreen(board, ask.screen)) slot(ask.screen).asks.push(ask);
    else loose.push(ask);
  }

  const jobs = [];
  const make = (screenId, marks, asks, wideAsk = null) => {
    const kind = wideAsk ? askScope(wideAsk) : marks.length ? 'marks' : 'ask';
    const job = {
      id: newId('j'),
      kind,
      scope: wideAsk ? kind : screenId ? 'screen' : null,
      screen: screenId,
      flow: kind === 'flow' ? wideAsk.flow : null,
      status: 'queued',
      createdAt: at,
      startedAt: null,
      doneAt: null,
      summary: '',
      error: '',
      files: [],
      covers: [],
      marks: marks.map(({ state, mark }) => ({ state, ...mark, status: 'sent' })),
      asks: asks.map((a) => ({ ...a, status: 'sent' })),
    };
    // Marks on a shared component change it for every screen that uses it: the job holds those screens too.
    const comps = [...new Set(marks.map(({ mark }) => mark.target?.component).filter(Boolean))];
    if (screenId && comps.length) job.covers = screensUsing(dir, board, comps).filter((id) => id !== screenId);
    for (const { mark } of marks) Object.assign(mark, { status: 'sent', job: job.id });
    for (const a of asks) Object.assign(a, { status: 'sent', job: job.id });
    jobs.push(job);
  };
  for (const [id, { marks, asks }] of byScreen) make(id, marks, asks);
  for (const a of loose) make(null, [], [a]);
  for (const a of wide) make(null, [], [a], a);
  if (!jobs.length) return [];

  saveNotes(dir, notes);
  for (const job of jobs) {
    job.marks = job.marks.map((m) => ({ ...m, job: job.id }));
    job.asks = job.asks.map((a) => ({ ...a, job: job.id }));
    saveJob(dir, job);
    writePack(dir, job);
    logEvent(dir, { type: 'job created', job: job.id, kind: job.kind, screen: job.screen, flow: job.flow, marks: job.marks.length, asks: job.asks.length });
  }
  return jobs;
}

/**
 * Add an ask to notes.json; returns it.
 *   scope "app"            the whole app: every screen
 *   scope "flow" + flow    every screen in one flow
 *   scope "export"         write the spec into the product repo (the text says what else to hand off)
 *   screen                 one screen (scope "screen")
 *   neither                a loose ask: Claude decides where (new screens, new states…)
 */
export function addAsk(dir, { text, screen = null, flow = null, scope = null }) {
  const t = String(text || '').trim();
  if (!t) throw Object.assign(new Error('say what you want'), { status: 400 });
  const notes = loadNotes(dir);
  const board = loadBoard(dir);
  const sc = scope === 'app' || scope === 'export' ? scope : scope === 'flow' || (!scope && flow && !screen) ? 'flow' : screen ? 'screen' : null;
  if (sc === 'flow' && !findFlow(board, flow)) throw Object.assign(new Error(`no flow ${flow}`), { status: 404 });
  if (sc === 'screen' && !findScreen(board, screen)) throw Object.assign(new Error(`no screen ${screen}`), { status: 404 });
  const ask = {
    id: newId('a'),
    text: t.slice(0, 8000),
    scope: sc,
    flow: sc === 'flow' ? flow : null,
    screen: sc === 'screen' ? screen : null,
    status: 'open',
    job: null,
    createdAt: nowIso(),
  };
  notes.asks.push(ask);
  saveNotes(dir, notes);
  return ask;
}

/** Set every mark and ask of a job to a status in notes.json. */
function settle(dir, job, status) {
  const notes = loadNotes(dir);
  const markIds = new Set(job.marks.map((m) => m.id));
  const askIds = new Set(job.asks.map((a) => a.id));
  for (const s of Object.values(notes.screens)) {
    for (const st of Object.values(s.states)) {
      for (const m of st.marks) {
        if (!markIds.has(m.id) || m.job !== job.id) continue;
        m.status = status;
        if (status === 'open') m.job = null;
      }
    }
  }
  for (const a of notes.asks) {
    if (!askIds.has(a.id) || a.job !== job.id) continue;
    a.status = status;
    if (status === 'open') a.job = null;
  }
  saveNotes(dir, notes);
}

const err = (msg, status) => Object.assign(new Error(msg), { status });

/** A worker is about to change files: snapshot the mocks it covers (none for an export), board.json and theme.css, mark it running. */
export function startJob(dir, id) {
  const job = loadJob(dir, id);
  if (!job) throw err(`no job ${id}`, 404);
  if (job.status === 'done' || job.status === 'failed') throw err(`job ${id} is already ${job.status}`, 409);
  const stamp = nowIso().replace(/[:.]/g, '-');
  const hdir = join(paths(dir).history, `${stamp}-${job.id}`);
  mkdirSync(join(hdir, 'mocks'), { recursive: true });
  const board = loadBoard(dir);
  if (existsSync(paths(dir).board)) copyFileSync(paths(dir).board, join(hdir, 'board.json'));
  if (existsSync(paths(dir).theme)) copyFileSync(paths(dir).theme, join(hdir, 'theme.css'));
  const cover = jobCoverage(board, job);
  const ids = cover.all || (!job.screen && job.kind !== 'flow') ? null : new Set(cover.screens);
  const files = job.kind === 'export' ? [] : allScreens(board)
    .filter(({ screen }) => !ids || ids.has(screen.id))
    .flatMap(({ screen }) => screen.states.map((s) => s.file));
  for (const f of files) {
    const src = join(dir, f);
    if (existsSync(src)) copyFileSync(src, join(hdir, 'mocks', basename(f)));
  }
  job.status = 'running';
  job.startedAt = job.startedAt || nowIso();
  job.history = hdir;
  saveJob(dir, job);
  logEvent(dir, { type: 'job started', job: id, history: hdir });
  return job;
}

export function finishJob(dir, id, { summary = '', files = [], replies = [] } = {}) {
  const job = loadJob(dir, id);
  if (!job) throw err(`no job ${id}`, 404);
  if (job.status === 'done') return job;
  const checked = checkReplies(job, replies || []); // throws before anything is written
  job.status = 'done';
  job.doneAt = nowIso();
  job.summary = String(summary || '').replace(/^SUMMARY:\s*/i, '').trim().slice(0, 500);
  job.files = (Array.isArray(files) ? files : String(files || '').split(',')).map((f) => String(f).trim()).filter(Boolean);
  job.error = '';
  saveJob(dir, job);
  settle(dir, job, 'done');
  applyReplies(dir, job, checked);
  const versions = recordVersions(dir, job);
  logEvent(dir, { type: 'job done', job: id, summary: job.summary, replies: checked.length, versions });
  return job;
}

/** A job failed: its marks and asks go back to open, so the author can send them again. */
export function failJob(dir, id, { error = '' } = {}) {
  const job = loadJob(dir, id);
  if (!job) throw err(`no job ${id}`, 404);
  job.status = 'failed';
  job.doneAt = nowIso();
  job.error = String(error || 'Claude couldn’t finish').trim().slice(0, 800);
  saveJob(dir, job);
  settle(dir, job, 'open');
  logEvent(dir, { type: 'job failed', job: id, error: job.error });
  return job;
}

// ---------- the context pack ----------

const round = (v) => Math.round(Number(v) || 0);
const quote = (s) => `"${String(s).replace(/\s+/g, ' ').trim()}"`;

/** One mark, in words a worker can act on. */
export function describeMark(m) {
  const x = round(m.x), y = round(m.y), w = round(m.w), h = round(m.h);
  let where;
  switch (m.shape) {
    case 'pin': where = `pin at (${x}, ${y})`; break;
    case 'box': where = `box from (${x}, ${y}), ${w}×${h}`; break;
    case 'ellipse': where = `ellipse around (${x}, ${y})–(${x + w}, ${y + h})`; break;
    case 'arrow': {
      const [a, b] = m.points || [[x, y], [x + w, y + h]];
      where = `arrow from (${round(a[0])}, ${round(a[1])}) pointing to (${round(b[0])}, ${round(b[1])})`;
      break;
    }
    case 'pen': where = `freehand stroke over (${x}, ${y})–(${x + w}, ${y + h})`; break;
    case 'remove': return `${m.n ?? '?'}. REMOVE ${m.whole ? 'this whole screen (the author flagged the screen)' : 'this state'}${m.text ? `: ${quote(m.text)}` : ''}`;
    default: where = 'note on the whole state';
  }
  const t = m.target?.selector ? ` on \`${m.target.selector}\`${m.target.text ? ` (${quote(m.target.text)})` : ''}` : '';
  const c = m.target?.component ? ` [inside the shared component \`${m.target.component}\`: components/${m.target.component}.html]` : '';
  return `${m.n ?? '?'}. ${where}${t}${c}: ${m.text ? quote(m.text) : '(no note: look at what it marks)'}`;
}

export function writePack(dir, job) {
  const file = packFile(dir, job.id);
  mkdirSync(paths(dir).jobs, { recursive: true });
  writeFileSync(file, contextPack(dir, job));
  return file;
}

/** Everything a fresh subagent needs to do a job, with absolute paths throughout. */
export function contextPack(dir, job) {
  if (job.kind === 'app' || job.kind === 'flow') return widePack(dir, job);
  if (job.kind === 'export') return exportPack(dir, job);
  const project = loadProject(dir) || {};
  const board = loadBoard(dir);
  const notes = loadNotes(dir);
  const P = PLUGIN_ROOT;
  const boardCmd = `node ${join(P, 'scripts', 'board.mjs')} ${dir}`;
  const hit = job.screen ? findScreen(board, job.screen) : null;
  const L = [];

  L.push(`# design-driven-development job ${job.id}`);
  L.push('');
  L.push(`You are a background worker for design-driven-development. Claude writes **mocks**: static HTML screens, one file per screen *state*, with realistic sample data, laid out on a board the author marks up in the browser. The author ${job.kind === 'marks' ? 'marked up a screen and pressed "Send to Claude"' : 'asked Claude for something'}. Do this job on your own: no one can answer questions mid-job, so decide sensibly, and write anything only the author can decide into the affected state's intent as an open question ("Open question: …").`);
  L.push('');
  L.push('## The project');
  L.push('');
  L.push(`- Name: ${project.name || basename(dir)}`);
  if (project.goal) L.push(`- Goal: ${project.goal}`);
  L.push(`- Project folder: ${dir}`);
  L.push(`- Board (flows → screens → states): ${join(dir, 'board.json')}. Read it; change it only with the board commands below.`);
  if (project.repo) L.push(`- Product repo: ${project.repo}. Read it for context (domain terms, names, real copy, its glossary or product docs); don't change it.`);
  pushDevice(L, project);
  L.push('');
  L.push('Read these before you write anything:');
  L.push(`- How to write a mock: ${join(P, 'skills', 'design-driven-development', 'authoring.md')}`);
  L.push(`- The kit every mock uses: ${join(P, 'kit', 'README.md')} (styles in ${join(P, 'kit', 'mock.css')}, served to mocks as /kit/mock.css; example: ${join(P, 'kit', 'example.html')})`);
  L.push(`- The skeleton of one state: ${join(P, templateFor(describeDevice(project.device)))} (each state below names the template for its device)`);
  L.push(`- The project's theme (its brand, loaded by every mock after the kit): ${paths(dir).theme}`);
  pushAuthorNotes(L, notes);
  L.push('');

  if (hit) {
    const { flow, screen } = hit;
    const sn = notes.screens[screen.id] || { note: '', states: {} };
    L.push(`## The screen: ${screen.title} (\`${screen.id}\`)`);
    L.push('');
    L.push(`- Flow: ${flow.title} (\`${flow.id}\`)${flow.intent ? `: ${flow.intent}` : ''}`);
    L.push(`- Intent (Claude's, from the board): ${screen.intent || '(none yet: write one)'}`);
    if (sn.note) L.push(`- The author's note on this screen: ${quote(sn.note)}`);
    L.push('');
    const marksByState = new Map();
    for (const m of job.marks) (marksByState.get(m.state) || marksByState.set(m.state, []).get(m.state)).push(m);
    for (const st of screen.states) {
      const stn = sn.states?.[st.id];
      L.push(`### State ${st.title} (\`${st.id}\`)`);
      L.push('');
      const dev = resolveDevice(project, screen, st);
      L.push(`- File: ${join(dir, st.file)}`);
      L.push(`- Device: ${deviceText(dev)} CSS pixels. Design for this viewport (template ${join(P, templateFor(dev))}).`);
      L.push(`- Intent: ${st.intent || '(none yet: write one)'}`);
      if (stn?.note) L.push(`- The author's note on this state: ${quote(stn.note)}`);
      const ms = marksByState.get(st.id) || [];
      if (ms.length) {
        L.push(`- Marks (coordinates are CSS pixels in the mock's own ${dev.width}-wide document, y from the top of the page, scrolled content included):`);
        for (const m of ms.sort((a, b) => (a.n || 0) - (b.n || 0))) {
          L.push(`  ${describeMark(m)}`);
          // The conversation so far on this mark: the last line is what the author wants answered now.
          for (const t of m.thread || []) L.push(`     - ${t.from === 'claude' ? `Claude replied (${t.outcome})` : 'The author replied'}: ${quote(t.text)}`);
        }
      } else L.push('- No marks on this state.');
      L.push('');
    }
    const orphan = job.marks.filter((m) => !screen.states.some((s) => s.id === m.state));
    if (orphan.length) {
      L.push('Marks on states no longer on the board:');
      for (const m of orphan) L.push(`- (${m.state}) ${describeMark(m)}`);
      L.push('');
    }
  }

  if (job.asks.length) {
    L.push(hit ? '## The author also asked' : '## The author asked');
    L.push('');
    for (const a of job.asks) L.push(`- ${quote(a.text)}${a.screen && !hit ? ` (about screen ${a.screen})` : ''}`);
    L.push('');
    if (!hit) L.push('Work out what that needs: changes to existing states, new states, or new screens (add them to the board first with the commands below). Read the screens you touch and keep them consistent with the rest.\n');
  }

  if (hit) pushRemoval(L, job, hit.screen, dir);
  pushComponents(L, dir, board, hit ? hit.screen.id : null, job);

  L.push('## The rest of the board (read for consistency; files are absolute paths)');
  L.push('');
  L.push('```');
  L.push(describeBoard(board, dir, project));
  L.push('```');
  L.push('');

  L.push('## Rules');
  L.push('');
  if (hit) {
    L.push(`- Change only this screen's files (the states above) and the shared components it uses, and add new state files for it when the job needs a new state. Read other screens' mocks to stay consistent; don't edit them.`);
    L.push('- A change to something a shared component draws goes in the component, not the mock (see "Shared components" above): every screen that uses it changes with it.');
  } else {
    L.push('- Change only the mocks the ask is about, and add screens or states it needs. Read the rest; don\'t edit what the ask doesn\'t touch.');
  }
  L.push(`- Edit the board only through \`${boardCmd} …\` (it keeps parallel workers from clobbering each other). Never write board.json yourself.`);
  L.push('- Every mark gets a reply (see "When you finish"). A mark may be a change request, a question or praise: work out which. A question is answered in the reply and need not change the mock; a job that changes no file is fine. Marks refer to elements by selector and text; the coordinates show where on the page.');
  L.push('- Keep sample data realistic and consistent with the other screens (the same people, numbers and wording).');
  L.push('- When the design of a state changes, update its intent (and the screen\'s intent if the key design choice changed).');
  L.push(`- Don't touch ${join(dir, 'notes.json')} (the author's), jobs/, history/ or server.json. Don't start or stop servers: the board reloads changed mocks by itself.`);
  L.push('- Mocks link the kit as /kit/mock.css, then the theme as /theme.css (and /kit/mock.js), and images as /assets/<file> (put new images in ' + join(dir, 'assets') + ').');
  L.push(`- The brand (colours, fonts, radii) lives in ${paths(dir).theme} as kit variables: use the variables, never hard-code what the theme provides. theme.css is shared by every screen: don't change it in this job; if the brand itself should change, say so in your summary.`);
  L.push('');
  pushBoardCommands(L, boardCmd);
  L.push('## When you finish');
  L.push('');
  if (job.marks.some((m) => m.shape !== 'remove')) {
    L.push(`Write one reply per mark to a JSON file (for example ${join(paths(dir).jobs, `${job.id}.replies.json`)}) and pass it when you finish: \`node ${join(P, 'scripts', 'job.mjs')} ${dir} done ${job.id} --summary "…" --replies <file>\`. The author reads each reply beside their note, so write to them, in a sentence or two:`);
    L.push('');
    L.push('```json');
    L.push('[{ "state": "<state id>", "n": 1, "outcome": "answered", "text": "…" }]');
    L.push('```');
    L.push('');
    L.push('`outcome` is one of: `answered` (a question; say the answer), `changed` (say what changed), `kept` (praise or "keep this"; say you will), `declined` (you decided against it; say why, the author can insist).');
    L.push('');
  }
  L.push('End your reply with one line: `SUMMARY: <what changed, one sentence for the author>`.');
  L.push('');
  return L.join('\n');
}

/** The project's default device, and what it means for a worker. */
function pushDevice(L, project) {
  const d = describeDevice(project.device);
  L.push(`- Device: ${deviceText(d)} CSS pixels: every mock is designed for this viewport unless its state names another. The board shows each state in a frame of its device's size, and marks are in that state's own CSS pixels.`);
}

function pushAuthorNotes(L, notes) {
  if (notes.app?.note?.trim()) {
    L.push('');
    L.push('The author\'s design direction for the whole app (brand, tone, type, colour):');
    L.push('');
    L.push(notes.app.note.trim().split('\n').map((l) => `> ${l}`).join('\n'));
  }
  if (notes.general?.trim()) {
    L.push('');
    L.push('The author\'s note on the whole project:');
    L.push('');
    L.push(notes.general.trim().split('\n').map((l) => `> ${l}`).join('\n'));
  }
}

function pushBoardCommands(L, boardCmd) {
  L.push('## Board commands');
  L.push('');
  L.push('```sh');
  L.push(`${boardCmd} show`);
  L.push(`${boardCmd} add-state --screen <screen-id> --id <state-id> --title "<title>" --intent "<why it looks this way>"   # file: mocks/<screen-id>--<state-id>.html`);
  L.push(`${boardCmd} update --screen <screen-id> [--state <state-id>] [--title "<title>"] [--intent "<intent>"]`);
  L.push(`${boardCmd} update --flow <flow-id> [--title "<title>"] [--intent "<intent>"]`);
  L.push(`${boardCmd} add-screen --flow <flow-id> --id <screen-id> --title "<title>" --intent "<intent>"`);
  L.push(`${boardCmd} remove-state --screen <screen-id> --state <state-id>`);
  L.push(`${boardCmd} remove-screen --screen <screen-id>   # with its states`);
  L.push(`${boardCmd} components   # the component library: each component's file and the states that use it`);
  L.push(`${boardCmd} move --screen <screen-id> --state <state-id> --index <n>   # 0 is first`);
  L.push('```');
  L.push('');
  L.push('Ids are kebab-case. Write the new state\'s HTML file, then add the state to the board.');
  L.push('');
}

/** States the author flagged for removal (marks with shape "remove"), and how to remove them. */
function pushRemoval(L, job, screen, dir) {
  const rm = job.marks.filter((m) => m.shape === 'remove');
  if (!rm.length) return;
  const flagged = new Set(rm.map((m) => m.state));
  const whole = rm.some((m) => m.whole) && screen.states.every((st) => flagged.has(st.id));
  L.push('## Flagged for removal');
  L.push('');
  if (whole) {
    L.push(`The author flagged **this whole screen** (\`${screen.id}\`) for removal: they don't need it. Remove it from the board with \`remove-screen --screen ${screen.id}\`, then delete its mock files (history/ keeps a copy). Skip its other marks.`);
  } else {
    L.push('The author flagged these states for removal: they don\'t need them. Remove each from the board with `remove-state`, then delete its mock file (history/ keeps a copy). Skip their other marks. If the states that stay referred to a removed one (a step "2 of 4", a tab), fix them.');
    for (const id of flagged) L.push(`- \`${id}\`: ${join(dir, screen.states.find((s) => s.id === id)?.file || `mocks/${screen.id}--${id}.html`)}`);
  }
  L.push('');
  L.push('If another screen still leads to what you removed (a button, a link, a nav item), don\'t edit it: name it in your summary, so the author can mark it.');
  L.push('');
}

/** The component library: what there is, who uses it, and how to change it. */
function pushComponents(L, dir, board, screenId, job) {
  const comps = listComponents(dir, board);
  const cdir = paths(dir).components;
  L.push('## Shared components');
  L.push('');
  L.push(`Mocks are composed from the project's component library, ${cdir}/<name>.html: shared pieces (the nav, the top bar, a card, a list row) that a mock includes as \`<ddd-component name="<name>" …></ddd-component>\` instead of copying the markup. The server puts the component in place before the page is shown, so changing a component changes every screen that uses it. How they work (attributes, \`{{…}}\` slots): ${join(PLUGIN_ROOT, 'skills', 'design-driven-development', 'authoring.md')}, "Shared components".`);
  L.push('');
  if (!comps.length) L.push('(No components yet.)');
  for (const c of comps) {
    const mine = screenId ? c.states.filter((s) => s.screen === screenId).length : 0;
    const screens = [...new Set(c.states.map((s) => s.screen))];
    L.push(`- \`${c.name}\`: ${c.file}${c.summary ? ` — ${c.summary}` : ''}. Used by ${c.states.length ? `${c.states.length} state(s) on ${screens.length} screen(s) (${screens.join(', ')})` : 'no state yet'}${mine ? `, ${mine} of them on this screen` : ''}.`);
  }
  L.push('');
  L.push('- **Change the component, not the mock**, when a mark lands on one (its target says "inside the shared component") or asks for a change to what a component draws: edit its file, so every screen gets the change. That is the point of the library: a fix to the nav is made once.');
  L.push('- Keep it working for every screen that uses it (the list above). If the change is only for this screen, give the component an attribute for it (`{{name=value:text}}`) or, as a last resort, stop using it here, and say which in the intent.');
  L.push('- Edit a component with small, targeted edits, re-reading it first: other jobs may use it too.');
  L.push('- Something new that other screens also show (or will)? Make it a component and use it here; name the screens that could adopt it in your summary.');
  if (job?.covers?.length) L.push(`- This job's marks are on shared components, so it holds the screens that use them (${job.covers.join(', ')}) until it's done: no other job changes them meanwhile.`);
  L.push('');
}

/** The pack for a whole-app or flow job: every affected screen and state, the theme, and how to split the work. */
function widePack(dir, job) {
  const project = loadProject(dir) || {};
  const board = loadBoard(dir);
  const notes = loadNotes(dir);
  const P = PLUGIN_ROOT;
  const boardCmd = `node ${join(P, 'scripts', 'board.mjs')} ${dir}`;
  const theme = paths(dir).theme;
  const isApp = job.kind === 'app';
  const flow = isApp ? null : findFlow(board, job.flow);
  const flows = isApp ? board.flows : flow ? [flow] : [];
  const nScreens = flows.reduce((n, f) => n + f.screens.length, 0);
  const nStates = flows.reduce((n, f) => n + f.screens.reduce((m, s) => m + s.states.length, 0), 0);
  const where = isApp ? 'every screen of the app' : `every screen in the flow "${flow?.title || job.flow}"`;
  const L = [];

  L.push(`# design-driven-development ${isApp ? 'whole-app' : 'flow'} job ${job.id}`);
  L.push('');
  L.push(`You are a background worker for design-driven-development. Claude writes **mocks**: static HTML screens, one file per screen *state*, with realistic sample data, laid out on a board the author marks up in the browser. The author made a request that applies to ${where}, not to one screen. While this job runs it has ${isApp ? 'the whole board' : 'these screens'} to itself: no other job changes ${isApp ? 'any screen' : 'them'} until you finish. Do it on your own: no one can answer questions mid-job, so decide sensibly, and write anything only the author can decide into the affected intent as an open question ("Open question: …").`);
  L.push('');
  L.push('## The request');
  L.push('');
  for (const a of job.asks) L.push(a.text.split('\n').map((l) => `> ${l}`).join('\n'));
  pushAuthorNotes(L, notes);
  L.push('');
  L.push('## The project');
  L.push('');
  L.push(`- Name: ${project.name || basename(dir)}`);
  if (project.goal) L.push(`- Goal: ${project.goal}`);
  L.push(`- Project folder: ${dir}`);
  L.push(`- Board (flows → screens → states): ${join(dir, 'board.json')}. Read it; change it only with the board commands below.`);
  if (project.repo) L.push(`- Product repo: ${project.repo}. Read it for context (domain terms, its glossary, real copy, its brand); don't change it.`);
  pushDevice(L, project);
  L.push(`- **The theme: ${theme}**${existsSync(theme) ? '' : ' (not there yet: create it)'}. Every mock links /kit/mock.css and then /theme.css, so this file is the brand of every screen at once.`);
  L.push('');
  L.push('Read these before you change anything:');
  L.push(`- How to write a mock: ${join(P, 'skills', 'design-driven-development', 'authoring.md')}`);
  L.push(`- The kit and its variables (the "Tokens" table): ${join(P, 'kit', 'README.md')} (styles in ${join(P, 'kit', 'mock.css')})`);
  L.push('');
  L.push('## How to do a request for many screens');
  L.push('');
  L.push(`1. **Theme first.** Most look-and-feel requests (colour, warmth, type scale, radii, density, dark mode) are a change to ${theme}: override the kit's variables there (light, and dark under \`:root[data-theme='dark']\` and \`@media (prefers-color-scheme: dark)\`). Prefer that to editing every mock. If the kit has no variable for what you need, add a rule to theme.css that targets the kit class (\`.card { … }\`), still on variables.`);
  L.push(`2. **Then the shared components** (${paths(dir).components}, listed below): a change to the nav, the top bar or a card goes in its component once, and every screen that uses it follows. Only then the mocks.`);
  L.push('3. **Shared vocabulary.** A rename ("call Drill Practice everywhere") changes the board too: flow, screen and state titles and intents through the board commands, and the words in every mock that shows them. Keep one word for one thing across all screens.');
  L.push('4. **Then the mocks that must change.** Search the files below for what the request touches (a hard-coded colour, a word, a component) and change only those. Remove brand values a mock hard-codes when the theme now provides them.');
  L.push('5. **If more than ~8 mocks need edits, split by flow across subagents, then verify.** Start one background subagent per flow (if you can start subagents; otherwise work through the flows one by one), each with: this pack\'s path, its flow\'s files, exactly what to change, and "change only these files; end with SUMMARY:". Do the theme.css change yourself first, so they build on it. When they finish, check their work.');
  L.push(`6. **Verify.** Render the mocks (\`node ${join(P, 'scripts', 'shoot.mjs')} ${dir} --out <a temp folder>\` writes a PNG of every state) and look at a sample from every flow: nothing overflows its device's width (each state's device is in the list below), text isn't clipped, every screen reads as the same app.`);
  L.push('7. **Keep intents current.** Where a screen\'s or state\'s design changed in a way its intent describes, update the intent (board commands). If the request changes what the app is about, update the flow intents.');
  L.push('');
  L.push(`## The screens this covers (${nScreens} screens, ${nStates} states; files are absolute paths)`);
  L.push('');
  if (!flows.length) L.push(`(The flow \`${job.flow}\` is no longer on the board. Tell the author in your summary.)`);
  for (const f of flows) {
    L.push(`### Flow ${f.title} (\`${f.id}\`)${f.intent ? `: ${f.intent}` : ''}`);
    L.push('');
    for (const sc of f.screens) {
      const sn = notes.screens[sc.id];
      L.push(`- Screen **${sc.title}** (\`${sc.id}\`)${sc.intent ? `: ${sc.intent}` : ''}`);
      if (sn?.note?.trim()) L.push(`  - The author's note: ${quote(sn.note)}`);
      for (const st of sc.states) {
        const stn = sn?.states?.[st.id];
        const dev = resolveDevice(project, sc, st);
        const other = sameDevice(dev, describeDevice(project.device)) ? '' : ` [${deviceText(dev)}]`;
        L.push(`  - State ${st.title} (\`${st.id}\`)${other}: ${join(dir, st.file)}${st.intent ? ` — ${st.intent}` : ''}`);
        if (stn?.note?.trim()) L.push(`    - The author's note: ${quote(stn.note)}`);
      }
    }
    L.push('');
  }
  pushComponents(L, dir, board, null, job);
  if (!isApp) {
    L.push('## The rest of the board (read for consistency; don\'t edit)');
    L.push('');
    L.push('```');
    L.push(describeBoard({ flows: board.flows.filter((f) => f.id !== job.flow) }, dir, project));
    L.push('```');
    L.push('');
  }
  L.push('## Rules');
  L.push('');
  if (isApp) L.push(`- You may change ${theme}, the components, any mock above, and the board's titles and intents. Add states or screens only if the request asks for them.`);
  else L.push(`- Change only the mocks above (this flow's), and a component only when every screen that uses it should change (the list says which use it). ${theme} is shared by every screen of the app: don't change it for a flow request; if the request needs a new shared style, put it in these mocks on the kit's variables and say in your summary that it could move to the theme.`);
  L.push('- Mocks never hard-code brand colours, fonts or radii the theme provides: they use the variables (`var(--accent)`, `var(--font)`, `var(--r-lg)`).');
  L.push(`- Edit the board only through \`${boardCmd} …\`. Never write board.json yourself.`);
  L.push('- Keep sample data as it is unless the request is about it: the same people, numbers and wording on every screen.');
  L.push(`- Don't touch ${join(dir, 'notes.json')} (the author's), jobs/, history/ or server.json. Don't start or stop servers: the board reloads every mock when theme.css changes, and each mock when its file changes.`);
  L.push('');
  pushBoardCommands(L, boardCmd);
  L.push('## When you finish');
  L.push('');
  L.push('End your reply with one line: `SUMMARY: <what changed, one sentence for the author>`, e.g. "Warmer theme: cream background, terracotta accent, rounder cards; 3 mocks lost hard-coded blues".');
  L.push('');
  return L.join('\n');
}

/**
 * The pack for an export job: the author's request (at least "export the spec", maybe more: epics and
 * stories, a build plan), how to run export.mjs, and how to write spec.md from the board, notes and intents.
 */
function exportPack(dir, job) {
  const project = loadProject(dir) || {};
  const P = PLUGIN_ROOT;
  const out = project.repo ? join(project.repo, 'docs', 'design', project.slug || basename(dir)) : null;
  const exportCmd = `node ${join(P, 'scripts', 'export.mjs')} ${dir}`;
  const L = [];
  L.push(`# design-driven-development export job ${job.id}`);
  L.push('');
  L.push('You are a background worker for design-driven-development. Claude wrote **mocks** of an experience (static HTML screens, one file per screen *state*) on a board the author marked up in the browser. The experience is right, and the author pressed Export: hand it off to whoever builds it. Do it on your own: no one can answer questions mid-job, so decide sensibly, and list anything only the author can decide under "Open questions" in spec.md.');
  L.push('');
  L.push('## The request');
  L.push('');
  for (const a of job.asks) L.push(a.text.split('\n').map((l) => `> ${l}`).join('\n'));
  L.push('');
  L.push('Always write the spec (below). If the request asks for more (epics and stories, a build plan, a checklist), write that too, from the same sources, as its own Markdown file in the export folder (e.g. `plan.md`), and link it from spec.md.');
  L.push('');
  L.push('## The project');
  L.push('');
  L.push(`- Name: ${project.name || basename(dir)}`);
  if (project.goal) L.push(`- Goal: ${project.goal}`);
  L.push(`- Project folder: ${dir}`);
  if (project.repo) L.push(`- Product repo: ${project.repo}. Read its README, glossary and product docs, and use their terms.`);
  L.push(`- The export folder: ${out || '(the project has no product repo: pass --out <dir> to export.mjs)'}`);
  L.push('');
  L.push('## Steps');
  L.push('');
  L.push(`1. Run \`${exportCmd}\`. It writes the export folder: a read-only board (index.html, opens from disk), the mocks and kit, theme.css, board.json, notes.json, screens/*.png (when playwright-core is installed), and a spec.md skeleton with every flow, screen and state and its intent. If spec.md already exists it writes spec.skeleton.md and keeps it: then update spec.md from the new skeleton.`);
  L.push(`2. Read the board (${join(dir, 'board.json')}), the mocks, and the author's notes (${join(dir, 'notes.json')}): their notes on screens and states, the design direction, and the marks. Resolved (done) marks are the decisions made with the author; open ones are still open.`);
  L.push('3. Fill in spec.md under the skeleton\'s headings:');
  L.push('   - **The experience in words:** flow by flow, what the user does and sees; screen by screen, what\'s on it and why; state by state, when it happens and what changes.');
  L.push('   - **Decisions settled:** each with the reason, from the author\'s notes and resolved marks.');
  L.push('   - **Open questions:** what the author left unresolved, open marks, intents that say "Open question", and anything decided that the author never confirmed.');
  L.push('   - Use the product\'s glossary terms. No implementation plan in spec.md: that\'s a build session\'s job (unless the request asks for one: then it goes in its own file, as above).');
  L.push('4. Write anything else the request asks for.');
  L.push('');
  L.push('## Rules');
  L.push('');
  L.push(`- Write only in the export folder. Don't change the mocks, board.json, theme.css or ${join(dir, 'notes.json')}, jobs/, history/ or server.json, and don't start or stop servers.`);
  L.push('- Don\'t commit anything in the product repo: the author decides what to commit.');
  L.push('');
  L.push('## When you finish');
  L.push('');
  L.push('End your reply with one line: `SUMMARY: <what you wrote, one sentence for the author>`, naming the folder and the files, e.g. "Wrote docs/design/billing/: spec.md (4 flows, 9 open questions) and plan.md (3 epics, 14 stories)".');
  L.push('');
  return L.join('\n');
}
