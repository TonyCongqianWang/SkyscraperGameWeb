# Cloudflare multiplayer deployment

GitHub Pages continues to publish the original index.html only. Cloudflare builds
a separate landing page and multiplayer.html from that file, without altering it.
The build deliberately fails if a game integration hook changes.

## Recommended: Workers project with static assets (one deployment)

1. In Workers & Pages, create a D1 database named skyscraper-puzzles.
2. Copy its database ID into the root wrangler.jsonc, replacing
   REPLACE_WITH_D1_DATABASE_ID. Set name to the exact name of the existing
   Cloudflare **Worker** project. The database ID is not a secret.
3. In the repository-connected Worker's Settings > Builds, use root directory
   / (repository root), build command node cloudflare/build.mjs, deploy command
   npx wrangler deploy. Production branch main. Disable automatic non-production
   builds until separate preview resources have been configured.
4. Authenticate the CLI locally with npx wrangler login. From repo root run:
       npx wrangler d1 migrations apply DB --remote
   Then import puzzles (below).
5. Deploy the branch manually for testing, or merge and let the Git integration
   deploy. Open the Worker URL and select Play multiplayer. The first deployment
   creates the SQLite-backed GameRoom Durable Object via the migration in config.

No paid plan is required for SQLite Durable Objects. The DB and ROOMS bindings
are declared in wrangler.jsonc. Never upload the entire repository as assets.

## Existing Cloudflare Pages project (alternative)

If the existing project is a Pages project rather than a Worker, retain it:
deploy the room Worker separately using the root config above (build assets first;
use a distinct worker name), then configure the Pages Git build:
- Framework preset: None
- Root directory: repository root
- Build command: node cloudflare/build-pages.mjs
- Build output directory: cloudflare/dist

The build script stages the Pages Function and its shared API module.
In Pages Settings > Bindings add D1 binding DB to skyscraper-puzzles, and Durable
Object binding ROOMS to the separately deployed Worker / GameRoom. Configure
production and preview separately. Redeploy after binding changes.

## Import puzzle bank

In a local checkout of SkyscraperSolver, hydrate the curated JSON with Git LFS.
Use a private curated bank if answer lookup matters. Public curated puzzles
are already published with their solutions, so importing them is suitable only
for casual fair-play games. The exporter checks canonical grids but trusts the
source's uniqueness verification.

From the game repository root:
    python3 cloudflare/import_puzzles.py ../SkyscraperSolver/puzzle_bank/curated/v1 --output cloudflare/private/puzzles.seed.sql --per-category 100
    npx wrangler d1 execute DB --remote --file=cloudflare/private/puzzles.seed.sql

Never commit private banks or generated seed files. Repeat imports are idempotent
by puzzle ID. There is intentionally no public endpoint that serves solutions.

## Gameplay and limits

Invite links, nicknames, max 24 participants, host-selected size/difficulty and
Manual/Auto domains, three-second countdown, identical puzzle reveal, canonical
solution comparison, server receive-time rankings, rejoining with sessionStorage,
and repeated rounds. Active state (including results) is persisted in the
room's SQLite Durable Object; D1 is only the puzzle bank. Rooms expire after
24 hours in lobby/finished states and rounds after two hours. No global
leaderboard/history or account system. A host must reconnect to control a room;
host migration is not implemented. New players join only in the lobby.

Browser timers are estimates of server time; official elapsed time is measured
on the server. No puzzle moves are sent to the server. Hibernating WebSockets,
automatic heartbeat responses and alarms keep idle compute low. The free quota
can still be exhausted by abuse; consider Cloudflare rate limits before making
the URL widely public. Browser modifications or external solvers cannot be
prevented by this architecture.

## Local checks

    node --test tests/*.test.cjs
    node cloudflare/build.mjs
    npx wrangler d1 migrations apply DB --local
    npx wrangler d1 execute DB --local --file=cloudflare/private/puzzles.seed.sql
    npx wrangler dev

Use two separate browser contexts (e.g. normal and private windows) for a
multiplayer smoke test: join, change domains, start, solve, observe both
rankings, refresh, finish or end, and start again.
