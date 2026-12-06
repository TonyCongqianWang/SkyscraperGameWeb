# Cloudflare Workers multiplayer

GitHub Pages publishes only the original `index.html` and runs the static
singleplayer game. The existing `skyscrapergameweb` Worker serves both modes.
`node cloudflare/build.mjs` generates exactly two HTML assets in
`cloudflare/dist/` from the original game. The build checks that each
integration point still matches. Update those points if the original changes.

The Worker handles `/api/*`. Matching static files are served directly.
The `ASSETS` binding serves other asset lookups. The read-only game API uses
`DB` to find puzzles, then `ROOMS` keeps each room's puzzle, canonical answer,
and results in a SQLite Durable Object. Its first deployment applies the
`v1` SQLite class migration. Only clues and givens are revealed to browsers.

## Workers Builds

In Cloudflare, select **Workers & Pages → skyscrapergameweb → Settings → Build**.
Use these settings for the repository connection.

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | Repository root (`/`) |
| Build command | `node cloudflare/build.mjs` |
| Deploy command | `npx wrangler deploy` |
| Branch control → Enable Preview Builds | On when using the isolated Preview configuration |
| Preview command | `npx wrangler preview` |

Wrangler is pinned in the lockfile. Its custom build command generates the
static files even when Workers Builds runs only the deploy or Preview
command. The Preview configuration points to a separate D1 database and
isolated room storage. Production deploys through the `main` branch.

## D1 setup and puzzle updates

Use Node.js 24 or later and run `npm ci` from the repository root. Authenticate
with `npx wrangler login` if `npx wrangler whoami` reports no login.

Use `npx wrangler d1 list` to find the databases. On a new account, create
missing databases with `npx wrangler d1 create skyscraper-puzzles` and
`npx wrangler d1 create skyscraper-puzzles-preview`. Update the database IDs
in `wrangler.jsonc` and keep the Preview ID in
`cloudflare/wrangler.preview-d1.jsonc` in sync. The two IDs should differ.

Hydrate `puzzle_bank/curated/v1/size_*.json` in a SkyscraperSolver checkout.
Run `git lfs pull` there if these are Git LFS pointers. Export up to 100
puzzles per size and difficulty to the ignored private directory.

```sh
python3 cloudflare/import_puzzles.py ../SkyscraperSolver/puzzle_bank/curated/v1 \
  --output cloudflare/private/puzzles.seed.sql --per-category 100
```

Apply the schema and import first on Preview, then on production.

```sh
npx wrangler d1 migrations apply DB --remote --config cloudflare/wrangler.preview-d1.jsonc
npx wrangler d1 execute DB --remote --config cloudflare/wrangler.preview-d1.jsonc \
  --file=cloudflare/private/puzzles.seed.sql
npx wrangler d1 migrations apply DB --remote
npx wrangler d1 execute DB --remote --file=cloudflare/private/puzzles.seed.sql
```

Imports sample deterministically and skip existing stable IDs. Use a new
`curated_version` for corrected or replaced records. To switch entirely to a
private bank, import its verified unique puzzles into a separate D1 database
with the same schema and set the binding to that database. The importer
validates each canonical grid against its clues and givens and relies on the
source bank's uniqueness verification. The initial public bank already
publishes its answers, so it is suitable for casual play.

## Local testing and Preview

```sh
npm ci
node --test tests/*.test.cjs
npm run test:multiplayer
node cloudflare/build.mjs
npx wrangler d1 migrations apply DB --local
npx wrangler d1 execute DB --local --file=cloudflare/private/puzzles.seed.sql
npx wrangler dev
```

The integration suite creates its own local D1 and Durable Object storage and
removes them after testing. It uses system Chrome by default. Set `CHROME_BIN`
to a Chromium executable if Chrome is installed at a different path. It
runs protocol tests and independent desktop and mobile Playwright contexts.
Use `node tests/screenshots.cjs` for the singleplayer layout regression checks.

To deploy the local build to the existing Worker's isolated Preview, run
`npx wrangler preview --name feat-cloudflare-multiplayer`. The Preview uses
a separate D1 database and receives a separate Durable Object namespace.
Use the URL Wrangler returns. Deploy production from `main` through Workers
Builds after approval and after applying the production D1 migration.

## Room behavior and free-tier usage

Players get an editable nickname when they open multiplayer. Nicknames allow
English letters, spaces, hyphens, and underscores. Leading and trailing spaces
are trimmed.

Full domain assist displays candidates and filters the number controls. Light
hides automatic candidates and supports manual pencil notes. An invalid Pen
entry in Light freezes number input for one second. Both modes use singleplayer's
early contradiction checks and rule out the disproven height at that cell after
Undo. With assist off, players can overwrite non-given heights in Pen mode and
the host can choose whether to require Undo for a repeated height in a row or
column or a visibility mismatch on a completed sightline.

The host needs to reconnect to regain room control after disconnecting. Rooms
admit up to 24 players, and the online roster freezes when the countdown
starts. A reload in the same tab usually recovers the player's board,
credentials and official round start. If session storage is cleared, that
player identity cannot be recovered. A lobby or finished room expires after
24 hours, and an unfinished round closes after two hours.

Socket upgrades and gameplay actions use Workers and Durable Object requests.
Idle connections hibernate and heartbeat replies avoid waking the room.
D1 uses indexed category probes on lobby entry and an indexed count/offset
inside the selected category once per round. Results stay in the room.
Static traffic bypasses Worker execution when an asset matches. Rate limits
are per IP for API requests and per connection for gameplay messages.
Distributed traffic can still consume account quotas. See the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/), and
[Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/).
