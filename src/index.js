// 1to50 Worker — API 路由 + 静态资源回落
// 排行榜对应原版 RankWorldLayer(D1 云端);本地最佳对应 RankLocalLayer(localStorage)。
const json = (data, init = {}) => Response.json(data, {
  ...init,
  headers: { 'Cache-Control': 'no-store', ...(init.headers || {}) },
});

const todayWindow = `
  recorded_at >= datetime('now', '+8 hours', 'start of day', '-8 hours')
  AND recorded_at < datetime('now', '+8 hours', 'start of day', '+1 day', '-8 hours')
`;

const cleanName = value => String(value || '匿名玩家').trim().slice(0, 16) || '匿名玩家';
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9-]{8,80}$/.test(value);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    try {
      if (url.pathname === '/api/health') {
        return json({ ok: true, service: '1to50-game' });
      }

      // 世界排行榜:最快的 50 条(1to50 比的是用时,越短越好)
      if (url.pathname === '/api/leaderboard' && request.method === 'GET') {
        const todayOnly = url.searchParams.get("period") === "today";
        const [{ results: entries }, { results: [today] }] = await env.DB.batch([
          env.DB.prepare(`
            SELECT id AS recordId, player_name AS playerName, time_seconds AS timeSeconds,
                   recorded_at AS recordedAt
            FROM one_to_fifty_scores
            ${todayOnly ? "WHERE " + todayWindow : ""}
            ORDER BY time_seconds ASC, recorded_at ASC
            LIMIT 50
          `),
          env.DB.prepare(`
            SELECT COUNT(*) AS rounds, COALESCE(SUM(time_seconds), 0) AS totalSeconds
            FROM one_to_fifty_scores
            WHERE ${todayWindow}
          `),
        ]);
        return json({ ok: true, entries, today });
      }

      if (url.pathname === '/api/scores/by-name' && request.method === 'GET') {
        const name = url.searchParams.get('name')?.trim();
        if (!name || name.length > 16) return json({ ok: false, error: 'invalid name' }, { status: 400 });
        const { results: entries } = await env.DB.prepare(`
          SELECT id AS recordId, player_name AS playerName, time_seconds AS timeSeconds, recorded_at AS recordedAt
          FROM one_to_fifty_scores
          WHERE player_name = ?
          ${url.searchParams.get("period") === "today" ? "AND " + todayWindow : ""}
          ORDER BY recorded_at DESC, id DESC
          LIMIT 100
        `).bind(name).all();
        return json({ ok: true, entries });
      }

      // 提交成绩,返回当前世界排名
      if (url.pathname === '/api/score' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        if (!body || !validId(body.clientId))
          return json({ ok: false, error: 'invalid clientId' }, { status: 400 });
        const roundId = body.roundId ?? null;
        if (roundId !== null && !validId(roundId))
          return json({ ok: false, error: 'invalid roundId' }, { status: 400 });
        const t = Number(body.timeSeconds);
        if (!Number.isFinite(t) || t < 1 || t > 3600)
          return json({ ok: false, error: 'invalid timeSeconds' }, { status: 400 });

        // Offline rounds are dated when played, rather than when their queue syncs.
        const completed = typeof body.completedAt === "string" && roundId !== null
          ? Date.parse(body.completedAt) : NaN;
        const recordedAt = Number.isFinite(completed)
          ? new Date(Math.min(completed, Date.now())).toISOString().slice(0, 19).replace("T", " ")
          : null;
        const score = await env.DB.prepare(`
          INSERT INTO one_to_fifty_scores (client_id, player_name, time_seconds, round_id, recorded_at)
          VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')))
          ON CONFLICT (client_id, round_id) DO UPDATE SET player_name = excluded.player_name
          RETURNING id AS recordId, time_seconds AS timeSeconds
        `).bind(body.clientId, cleanName(body.playerName), t, roundId, recordedAt).first();

        const { count } = await env.DB.prepare(`
          SELECT COUNT(*) AS count FROM one_to_fifty_scores WHERE time_seconds < ?
        `).bind(score.timeSeconds).first();
        return json({ ok: true, rank: count + 1, recordId: score.recordId });
      }

      // 其余请求回落到 public/ 静态资源
      return env.ASSETS.fetch(request);
    } catch (err) {
      return json({ ok: false, error: 'internal' }, { status: 500 });
    }
  },
};
