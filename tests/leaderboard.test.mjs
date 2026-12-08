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
