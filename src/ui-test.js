// The isolated Worker uses the same public leaderboard as the production game.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/leaderboard") {
      if (request.method !== "GET") {
        return new Response(null, { status: 405, headers: { Allow: "GET" } });
      }
      const upstream = new URL("https://1to50.game.foxtang.com/api/leaderboard");
      if (url.searchParams.get("period") === "today") upstream.searchParams.set("period", "today");
      try {
        return await env.GAME.fetch(new Request(upstream));
      } catch {
        return Response.json({ ok: false }, { status: 502 });
      }
    }
    if (url.pathname.startsWith("/api/")) return new Response(null, { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
