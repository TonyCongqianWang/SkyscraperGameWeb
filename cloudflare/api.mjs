const baseLevels = ["very_easy", "easy", "medium", "hard", "very_hard", "extreme"];
const banks = {
  v1: {version: "v1", table: "puzzles", levels: [...baseLevels, "extreme_plus", "extreme_plus_plus"]},
  v2: {version: "v2", table: "puzzles_v2", levels: [
    ...baseLevels, ...Array.from({length: 5}, (_, i) => `extreme_${i + 1}plus`)
  ]},
};
export const puzzleBank = env => env.PUZZLE_BANK_VERSION === "v2" ? banks.v2 : banks.v1;
export const json = (value, status = 200) => Response.json(value, {
  status, headers: {"Cache-Control": "no-store"}
});

export async function handleApi(request, env) {
  const url = new URL(request.url);
  if (request.method !== "GET") return json({error: "Method not allowed"}, 405);

  const categories = url.pathname === "/api/puzzles";
  const room = /^\/api\/rooms\/([a-f0-9]{12})\/ws$/.exec(url.pathname);
  if (!categories && !room) return json({error: "Not found"}, 404);
  if (room && request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return json({error: "WebSocket required"}, 426);
  }
  // Restrict browser socket upgrades to the game origin. Credentials travel in hello.
  if (room && request.headers.get("Origin") !== url.origin) return json({error: "Invalid origin"}, 403);

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const {success} = await env.MULTIPLAYER_LIMIT.limit({key: ip});
  if (!success) return json({error: "Too many multiplayer requests"}, 429);

  if (categories) {
    const {version, table, levels} = puzzleBank(env);
    // At most one indexed hit per category, even for large private banks.
    const {results} = await env.DB.prepare(`
      WITH sizes(size) AS (VALUES (4),(5),(6),(7),(8),(9)),
           levels(difficulty) AS (VALUES ${levels.map(() => "(?)").join(",")})
      SELECT size,difficulty FROM sizes CROSS JOIN levels
      WHERE EXISTS (SELECT 1 FROM ${table} p WHERE p.size=sizes.size AND p.difficulty=levels.difficulty)
    `).bind(...levels).all();
    return json({version, categories: results});
  }
  return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(request);
}
