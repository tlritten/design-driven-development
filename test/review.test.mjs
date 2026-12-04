// The review loop: a reply per mark, replying back, versions of a state, and what the server owns.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { loadJobs, packFile } from '../lib/jobs.mjs';
import { loadNotes, saveNotes } from '../lib/project.mjs';
import { listVersions } from '../lib/review.mjs';
import { exportProject } from '../scripts/export.mjs';
import { startServer } from '../lib/server.mjs';
import { announce, http, makeProject, mark, run, sandbox } from './helpers.mjs';

describe('review loop', () => {
  let sb, dir, srv, url;
  const FILE = 'mocks/thread-composer--empty.html';
  const marksOf = () => loadNotes(dir).screens['thread-composer'].states.empty.marks;
  const send = async () => (await http(url + 'api/send', 'POST', { screen: 'thread-composer' })).json.jobs[0];

  before(async () => {
    sb = sandbox();
    dir = makeProject(sb.repo);
    srv = await startServer({ dir, port: 0 });
    url = srv.url;
    announce(dir, srv.port);
    const notes = loadNotes(dir);
    notes.screens['thread-composer'] = { note: '', states: { empty: { note: '', marks: [mark('m_q', 1, { text: 'Why two buttons?' }), mark('m_c', 2, { text: 'Make Done primary' })] } } };
    saveNotes(dir, notes);
  });
  after(() => srv?.close());

  test('a state starts at version 1, and a new mark is stamped with it', async () => {
    assert.deepEqual(listVersions(dir, 'thread-composer', 'empty').map((v) => v.n), [1]);
    const notes = loadNotes(dir);
    assert.equal((await http(url + 'api/notes', 'PUT', notes)).status, 204);
    assert.ok(marksOf().every((m) => m.version === 1));
  });

  test('done with replies: each mark gets its reply; a changed mock becomes version 2 and version 1 stays readable', async () => {
    const job = await send();
    assert.equal((await run('job.mjs', [dir, 'start', job.id], { env: sb.env })).code, 0);
    const before = readFileSync(join(dir, FILE), 'utf8');
    writeFileSync(join(dir, FILE), before.replace('Keep going', 'Carry on'));
    const replies = join(sb.base, 'replies.json');
    writeFileSync(replies, JSON.stringify([
      { state: 'empty', n: 1, outcome: 'answered', text: 'One continues, one finishes.' },
      { state: 'empty', n: 2, outcome: 'changed', text: 'Done is now the primary button.' },
    ]));
    const d = await run('job.mjs', [dir, 'done', job.id, '--summary', 'Answered 1, changed 1.', '--replies', replies], { env: sb.env });
    assert.equal(d.code, 0, d.stderr);

    const [q, c] = marksOf();
    assert.equal(q.status, 'done');
    assert.deepEqual(q.thread.map((t) => [t.from, t.outcome, t.text]), [['claude', 'answered', 'One continues, one finishes.']]);
    assert.equal(c.thread[0].outcome, 'changed');
    assert.equal(c.thread[0].job, job.id);

    assert.deepEqual(listVersions(dir, 'thread-composer', 'empty').map((v) => v.n), [1, 2]);
    assert.equal(listVersions(dir, 'thread-composer', 'two-pieces').length, 1, 'an untouched state keeps one version');
    const p = (await http(url + 'api/project')).json;
    assert.equal(p.versions['thread-composer--empty'].at(-1).job, job.id);
    assert.match((await http(url + 'versions/thread-composer--empty/1.html')).text, /Keep going/);
    assert.match((await http(url + 'versions/thread-composer--empty/2.html')).text, /Carry on/);
    assert.equal((await http(url + 'versions/thread-composer--empty/9.html')).status, 404);
  });

  test('the board cannot erase a thread or move a mark to another version', async () => {
    const notes = loadNotes(dir);
    for (const m of notes.screens['thread-composer'].states.empty.marks) Object.assign(m, { thread: [], version: 7 });
    await http(url + 'api/notes', 'PUT', notes);
    assert.equal(marksOf()[0].thread.length, 1);
    assert.equal(marksOf()[0].version, 1);
  });

  test('replying back reopens the mark with its thread, and the next pack carries the exchange', async () => {
    const r = await http(url + 'api/reply', 'POST', { mark: 'm_c', text: 'Not quite: make it green too.' });
    assert.equal(r.status, 200, r.text);
    const c = marksOf()[1];
    assert.equal(c.status, 'open');
    assert.deepEqual(c.thread.map((t) => t.from), ['claude', 'you']);
    assert.equal((await http(url + 'api/reply', 'POST', { mark: 'm_nope', text: 'x' })).status, 404);
    assert.equal((await http(url + 'api/reply', 'POST', { mark: 'm_c', text: '  ' })).status, 400);

    const job = await send();
    assert.deepEqual(job.marks.map((m) => m.id), ['m_c'], 'only the reopened mark is sent');
    const pack = readFileSync(packFile(dir, job.id), 'utf8');
    assert.match(pack, /Done is now the primary button\./);
    assert.match(pack, /Not quite: make it green too\./);
    assert.match(pack, /--replies/);
  });

  test('a job can finish having changed nothing; a bad outcome is refused and the job stays open', async () => {
    const job = loadJobs(dir).find((j) => j.status === 'queued');
    await run('job.mjs', [dir, 'start', job.id], { env: sb.env });
    const bad = await http(url + `api/jobs/${job.id}/done`, 'POST', { replies: [{ state: 'empty', n: 2, outcome: 'maybe', text: 'x' }] });
    assert.equal(bad.status, 400);
    assert.equal(loadJobs(dir).find((j) => j.id === job.id).status, 'running');
    const ok = await http(url + `api/jobs/${job.id}/done`, 'POST', { summary: 'Said no.', replies: [{ mark: 'm_c', outcome: 'declined', text: 'Green means paid elsewhere.' }] });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(marksOf()[1].thread.map((t) => t.outcome || t.from), ['changed', 'you', 'declined']);
    assert.equal(listVersions(dir, 'thread-composer', 'empty').length, 2, 'no file changed, so no new version');
  });

  test('restoring version 1 makes it version 3; the export carries the versions and what was decided', async () => {
    const r = await http(url + 'api/restore', 'POST', { screen: 'thread-composer', state: 'empty', n: 1 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(listVersions(dir, 'thread-composer', 'empty').map((v) => v.n), [1, 2, 3]);
    assert.match(readFileSync(join(dir, FILE), 'utf8'), /Keep going/);
    assert.match((await http(url + 'versions/thread-composer--empty/2.html')).text, /Carry on/);
    assert.equal((await http(url + 'api/restore', 'POST', { screen: 'thread-composer', state: 'empty', n: 3 })).status, 400);
    assert.equal((await http(url + 'api/restore', 'POST', { screen: 'thread-composer', state: 'empty', n: 8 })).status, 404);

    const out = join(sb.base, 'out');
    await exportProject({ dir, out, shots: false });
    assert.match(readFileSync(join(out, 'versions', 'thread-composer--empty', '2.html'), 'utf8'), /Carry on/);
    assert.match(readFileSync(join(out, 'index.html'), 'utf8'), /"versions":\{"thread-composer--empty"/);
    const spec = readFileSync(join(out, 'spec.md'), 'utf8');
    assert.match(spec, /Versions: 3/);
    assert.match(spec, /Decided: Why two buttons\? \(Claude, answered: One continues, one finishes\.\)/);
  });
});
