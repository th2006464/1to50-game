import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
const schema = await readFile(new URL('../migrations/0001_scores.sql', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;

test('leaderboard reports all Beijing-today scores even when the list is limited to 50', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(schema);
    // Fix SQLite's clock while executing the Worker queries to test both midnight boundaries.
    const run = sql => ({ results: db.prepare(sql.replaceAll("'now'", "'2026-12-08 02:00:00'")).all() });
    const env = { DB: {
      prepare: sql => ({ all: async () => run(sql), first: async () => run(sql).results[0] }),
      batch: async statements => Promise.all(statements.map(statement => statement.all()))
    } };
    const insert = db.prepare('INSERT INTO one_to_fifty_scores (client_id, time_seconds, recorded_at) VALUES (?, ?, ?)');
    for (let i = 0; i < 51; i++) insert.run('client-test', 20, '2026-12-07 16:00:00');
    insert.run('client-test', 10, '2026-12-08 15:59:59');
    insert.run('client-test', 1, '2026-12-07 15:59:59');
    insert.run('client-test', 2, '2026-12-08 16:00:00');

    for (const [query, fastest] of [['', 1], ['?period=today', 10]]) {
      const response = await worker.fetch(new Request(`https://example.com/api/leaderboard${query}`), env);
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.entries.length, 50);
      assert.equal(data.entries[0].timeSeconds, fastest);
      assert.deepEqual(data.today, { rounds: 52, totalSeconds: 1030 });
    }

    db.exec('DELETE FROM one_to_fifty_scores');
    const empty = await worker.fetch(new Request('https://example.com/api/leaderboard?period=today'), env);
    assert.deepEqual(await empty.json(), { ok: true, entries: [], today: { rounds: 0, totalSeconds: 0 } });
  } finally {
    db.close();
  }
});

test('resubmitting a round updates its nickname without changing the record or count', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(schema);
    db.exec(await readFile(new URL('../migrations/0003_score_round_id.sql', import.meta.url), 'utf8'));
    const env = { DB: { prepare: sql => ({
      bind: (...args) => ({ first: async () => db.prepare(sql).get(...args) })
    }) } };
    async function submit(fields) {
      const request = new Request('https://example.com/api/score', {
        method: 'POST',
        body: JSON.stringify({ clientId: 'client-first', timeSeconds: 22.1, roundId: 'round-first', ...fields }),
      });
      const response = await worker.fetch(request, env);
      assert.equal(response.status, 200);
      return response.json();
    }

    const first = await submit({ playerName: '匿名玩家', completedAt: '2026-12-07T15:59:59.230Z' });
    const renamed = await submit({ playerName: '新昵称', timeSeconds: 1 });
    assert.equal(renamed.recordId, first.recordId);
    assert.deepEqual(db.prepare('SELECT player_name, time_seconds, recorded_at FROM one_to_fifty_scores').all().map(row => ({ ...row })),
      [{ player_name: '新昵称', time_seconds: 22.1, recorded_at: '2026-12-07 15:59:59' }]);

    await submit({ clientId: 'client-other', playerName: '其他玩家' });
    await submit({ roundId: null });
    await submit({ roundId: null });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM one_to_fifty_scores').get().count, 4);
    assert.equal(db.prepare('SELECT player_name FROM one_to_fifty_scores WHERE id = ?').get(first.recordId).player_name, '新昵称');
  } finally {
    db.close();
  }
});

test('personal history matches exact nickname independently of the top 50', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(schema);
    const insert = db.prepare('INSERT INTO one_to_fifty_scores (client_id, player_name, time_seconds) VALUES (?, ?, ?)');
    for (let i = 0; i < 51; i++) insert.run('other-client', '响', 10);
    insert.run('one-client', '响亮', 100);
    insert.run('another-client', '响亮', 110);
    const env = { DB: { prepare: sql => ({
      bind: (...args) => ({ all: async () => ({ results: db.prepare(sql).all(...args) }) })
    }) } };
    const response = await worker.fetch(new Request('https://example.com/api/scores/by-name?name=' + encodeURIComponent('响亮')), env);
    const { entries } = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(entries.map(row => row.timeSeconds), [110, 100]);
    assert(entries.every(row => !('client_id' in row)));
  } finally {
    db.close();
  }
});

test('today by nickname uses Beijing boundaries and excludes other players', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(schema);
    const insert = db.prepare('INSERT INTO one_to_fifty_scores (client_id, player_name, time_seconds, recorded_at) VALUES (?, ?, ?, ?)');
    insert.run('one-client', '小明', 9, '2026-12-07 15:59:59');
    insert.run('one-client', '小明', 10, '2026-12-07 16:00:00');
    insert.run('one-client', '小明', 11, '2026-12-08 15:59:59');
    insert.run('one-client', '小明', 12, '2026-12-08 16:00:00');
    insert.run('another-client', '小红', 13, '2026-12-08 15:59:59');
    const env = { DB: { prepare: sql => ({
      bind: (...args) => ({ all: async () => ({ results: db.prepare(sql.replaceAll("'now'", "'2026-12-08 02:00:00'")).all(...args) }) })
    }) } };
    const url = 'https://example.com/api/scores/by-name?period=today&name=' + encodeURIComponent('小明');
    const response = await worker.fetch(new Request(url), env);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).entries.map(row => row.timeSeconds), [11, 10]);
  } finally {
    db.close();
  }
});
