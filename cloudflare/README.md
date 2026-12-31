# Cloudflare Workers multiplayer

GitHub Pages publishes the original `index.html` and solver assets and runs the static
singleplayer game with Training mode and Survival. The `skyscrapergameweb` Worker also serves Multiplayer.
`node cloudflare/build.mjs` generates two HTML assets, the solver worker and cached solver assets in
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
| Branch control → Enable Preview Builds | On |
| Preview command | `npx wrangler preview` |

Wrangler is pinned in the lockfile. Its custom build command generates the
static files even when Workers Builds runs only the deploy or Preview
command. Preview and production read the same compact v2 puzzle database.
Preview uses a separate v1 database and isolated room storage.
Production deploys through the `main` branch.

## D1 setup and puzzle updates

Use Node.js 26 or later and run `npm ci` from the repository root. Authenticate
with `npx wrangler login` if `npx wrangler whoami` reports no login.

Use `npx wrangler d1 list` to find the databases. On a new account, create
`skyscraper-puzzles` for v1 and `skyscraper-puzzles-v2-compact` for v2 with
`npx wrangler d1 create`. Update the binding IDs in `wrangler.jsonc` and
keep the v2 ID in `cloudflare/wrangler.v2-d1.jsonc` in sync.

The multiplayer Preview uses the private v2 bank. Use the private split
`multiplayer.jsonl.gz` from the numbered SkyscraperSolver curation run.
Use `--all` for the full import or `--per-category` for a test sample
in a fresh database. Save the seed to the ignored private directory.

```sh
python3 cloudflare/import_puzzles.py /path/to/private/multiplayer.jsonl.gz \
  --output cloudflare/private/v2-compact.seed.sql --all
```

Apply the schema and import on the dedicated v2 database before binding a
Preview to it. Each category has consecutive slots so the Worker can sample
uniformly with indexed lookups. Build a fresh database when replacing the
bank. A second import into the same table would collide with existing slots.

```sh
npx wrangler d1 migrations apply DB --remote --config cloudflare/wrangler.v2-d1.jsonc
npx wrangler d1 execute DB --remote --config cloudflare/wrangler.v2-d1.jsonc \
  --file=cloudflare/private/v2-compact.seed.sql
```

The importer validates canonical grids against their clues and givens and
relies on the source bank's uniqueness verification. V2 stores each ID as
16 bytes. The puzzle payload packs two clue or solution digits per byte,
followed by a bitmask of the given cells. The Worker reconstructs the
givens from the solution when it loads a round. The importer also accepts
the staged v1 directory from SkyscraperSolver to reseed the original v1 table.

Production uses v2 for new rooms. The Worker retains the v1 binding while
existing rooms finish. A room keeps its current bank through the end of its
round and switches to the configured default when its host starts a rematch.
Hosts using a page opened before the rollout may need to refresh before
creating a v2 room or switching a room to the new bank. Room credentials
survive the refresh.

## Local testing and Preview

```sh
npm ci
node --test tests/*.test.cjs
npm run test:multiplayer
node cloudflare/build.mjs
npx wrangler d1 migrations apply DB_V2 --local
npx wrangler d1 execute DB_V2 --local --file=cloudflare/private/v2-compact.seed.sql
npx wrangler dev --var PUZZLE_BANK_VERSION:v2
```

The integration suite creates its own local D1 and Durable Object storage and
removes them after testing. It uses system Chrome by default. Set `CHROME_BIN`
to a Chromium executable if Chrome is installed at a different path. It
runs protocol tests and independent desktop and mobile Playwright contexts.
Use `node tests/screenshots.cjs` for the singleplayer layout regression checks.

To deploy the local build to the existing Worker's isolated Preview, run
`npx wrangler preview --name curated-v2`. Use the URL Wrangler returns.
Preview receives a separate Durable Object namespace. Deploy production
from `main` through Workers Builds after verifying the v2 database and Preview.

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
D1 checks category availability on lobby entry. For v2 rounds it reads the
last slot in the category, then fetches the randomly selected slots by
primary key. Results stay in the room.
Static traffic bypasses Worker execution when an asset matches. Rate limits
are per IP for API requests and per connection for gameplay messages.
Distributed traffic can still consume account quotas. See the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/), and
[Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/).
