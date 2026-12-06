// Shared by the Workers and optional Pages deployments.
export const LEVELS = ["very_easy","easy","medium","hard","very_hard","extreme","extreme_plus","extreme_plus_plus"];
export const json = (value, status=200) => Response.json(value, {
  status, headers: {"Cache-Control":"no-store"}
});
export async function handleApi(request, env) {
  const url = new URL(request.url);
  if (request.method !== "GET") return json({error:"Method not allowed"},405);
  if (url.pathname === "/api/puzzles") {
    const {results} = await env.DB.prepare(
      "SELECT size,difficulty,COUNT(*) AS count FROM puzzles GROUP BY size,difficulty"
    ).all();
    return json({categories:results});
  }
  const match = /^\/api\/rooms\/([a-f0-9]{12})\/ws$/.exec(url.pathname);
  if (!match) return json({error:"Not found"},404);
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return json({error:"WebSocket required"},426);
  }
  // Reject cross-site browser connections; never put the player token in a URL.
  if (request.headers.get("Origin") !== url.origin) return json({error:"Invalid origin"},403);
  return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
}
