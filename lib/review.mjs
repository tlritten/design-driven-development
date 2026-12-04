// The review loop's records: Claude's reply to each mark, the author's replies back, and the versions
// of a state. Node built-ins only.
//
// A mark carries its conversation in `thread`: [{ from: 'claude', outcome, text, at, job } | { from: 'you',
// text, at }]. The server owns it (see mergeNotes in server.mjs), so a board saving notes.json can't lose it.
//
// A state's versions are listed in versions.json: { "<screen>--<state>": [{ n, at, job, prev }] }. Version 1
// has no entry. A job that changed a state's mock adds one; `prev` is the snapshot startJob took of the
// file before that job, which is the content of version n - 1. The newest version is the live mock.
// Like jobs.mjs, these assume the caller serializes writers.

import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { allScreens, findState, loadBoard, loadNotes, nowIso, paths, readJson, saveNotes, writeJsonAtomic } from './project.mjs';

/** What Claude did with a mark. The board words them: Answered, Changed, Kept, Didn't change. */
export const OUTCOMES = ['answered', 'changed', 'kept', 'declined'];

const err = (msg, status) => Object.assign(new Error(msg), { status });
export const stateKey = (screen, state) => `${screen}--${state}`;
const versionsPath = (dir) => join(dir, 'versions.json');
export const loadVersions = (dir) => readJson(versionsPath(dir), {}) || {};

/** A state's versions, oldest first; always starts with version 1. */
export function listVersions(dir, screen, state, all = loadVersions(dir)) {
  return [{ n: 1, at: null, job: null }, ...(all[stateKey(screen, state)] || [])];
}
export const currentVersion = (dir, screen, state, all) => listVersions(dir, screen, state, all).at(-1).n;

/** After a job: every state whose mock differs from the job's snapshot gets a new version. Returns their keys. */
export function recordVersions(dir, job) {
  if (!job.history) return [];
  const all = loadVersions(dir);
  const changed = [];
  // ponytail: compares the mock file only; a change made in a shared component gives no new version.
  for (const { screen } of allScreens(loadBoard(dir))) {
    for (const st of screen.states) {
      const snap = join(job.history, 'mocks', basename(st.file));
      const live = join(dir, st.file);
      if (!existsSync(snap) || !existsSync(live) || readFileSync(snap).equals(readFileSync(live))) continue;
      const key = stateKey(screen.id, st.id);
      const list = all[key] || (all[key] = []);
      list.push({ n: (list.at(-1)?.n || 1) + 1, at: nowIso(), job: job.id, prev: relative(dir, snap) });
      changed.push(key);
    }
  }
  if (changed.length) writeJsonAtomic(versionsPath(dir), all);
  return changed;
}

/** The file holding version n of a state, or null. */
export function versionFile(dir, screen, state, n) {
  const st = findState(loadBoard(dir), screen, state)?.state;
  if (!st) return null;
  const list = listVersions(dir, screen, state);
  if (n === list.at(-1).n) return join(dir, st.file);
  const next = list.find((v) => v.n === n + 1);
  return next?.prev ? join(dir, next.prev) : null;
}

/** Bring version n back: its content becomes the live mock and a new version, so nothing is lost. */
export function restoreVersion(dir, { screen, state, n }) {
  const src = versionFile(dir, screen, state, Number(n));
  const list = listVersions(dir, screen, state);
  if (!src || !existsSync(src)) throw err(`no version ${n} of ${screen}/${state}`, 404);
  if (Number(n) === list.at(-1).n) throw err('that is the version in use', 400);
  const live = versionFile(dir, screen, state, list.at(-1).n);
  const snap = join(paths(dir).history, `${nowIso().replace(/[:.]/g, '-')}-restore`, 'mocks', basename(live));
  mkdirSync(join(snap, '..'), { recursive: true });
  copyFileSync(live, snap);
  copyFileSync(src, live);
  const all = loadVersions(dir);
  const key = stateKey(screen, state);
  (all[key] || (all[key] = [])).push({ n: list.at(-1).n + 1, at: nowIso(), job: null, prev: relative(dir, snap), from: Number(n) });
  writeJsonAtomic(versionsPath(dir), all);
  return all;
}

function findMark(notes, id) {
  for (const s of Object.values(notes.screens)) for (const st of Object.values(s.states)) for (const m of st.marks) if (m.id === id) return m;
  return null;
}

/**
 * Check a worker's replies against its job: [{ mark: id } or { state, n }, outcome, text]. Throws 400 on
 * anything that doesn't name one of the job's marks with a known outcome and some text.
 */
export function checkReplies(job, replies) {
  if (!Array.isArray(replies)) throw err('replies must be a list', 400);
  return replies.map((r) => {
    const m = job.marks.find((k) => (r?.mark ? k.id === r.mark : k.state === r?.state && k.n === Number(r?.n)));
    if (!m) throw err(`a reply names no mark of this job: ${JSON.stringify(r)}`, 400);
    if (!OUTCOMES.includes(r.outcome)) throw err(`outcome must be one of ${OUTCOMES.join(', ')} (mark ${m.n})`, 400);
    const text = String(r.text || '').trim();
    if (!text) throw err(`the reply to mark ${m.n} has no text`, 400);
    return { mark: m.id, outcome: r.outcome, text: text.slice(0, 2000) };
  });
}

/** Write checked replies onto their marks' threads. */
export function applyReplies(dir, job, replies) {
  if (!replies.length) return;
  const notes = loadNotes(dir);
  const at = nowIso();
  for (const r of replies) {
    const m = findMark(notes, r.mark);
    if (m) (m.thread || (m.thread = [])).push({ from: 'claude', outcome: r.outcome, text: r.text, at, job: job.id });
  }
  saveNotes(dir, notes);
}

/** The author answers Claude on a mark: it joins the thread and the mark is open again, to be sent. */
export function addReply(dir, { mark, text }) {
  const t = String(text || '').trim();
  if (!t) throw err('say something', 400);
  const notes = loadNotes(dir);
  const m = findMark(notes, mark);
  if (!m) throw err(`no mark ${mark}`, 404);
  if (m.status === 'sent') throw err('Claude is still working on this note', 409);
  (m.thread || (m.thread = [])).push({ from: 'you', text: t.slice(0, 8000), at: nowIso() });
  m.status = 'open';
  m.job = null;
  saveNotes(dir, notes);
  return m;
}
