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
command. Preview and production read the same compact puzzle databases.
Preview uses a separate v1 database and isolated room storage.
Production deploys through the `main` branch.

## D1 setup and puzzle updates

Use Node.js 26 or later and run `npm ci` from the repository root. Authenticate
with `npx wrangler login` if `npx wrangler whoami` reports no login.

Use a fresh D1 database for v3. Set the `DB_V3` ID in both production and
preview in `wrangler.jsonc`. Keep the older bindings for rooms in progress.
Use the private SQLite bank generated and verified against the released
training split with SkyscraperSolver's [bank generator](https://github.com/TonyCongqianWang/SkyscraperSolver/tree/main/src/python/skyscraper_tools/puzzle_bank).
Run the export in its Python environment with NumPy and the solver package
installed. Keep the SQLite and SQL files private.

```sh
python3 cloudflare/import_puzzles.py /path/to/puzzle-bank-v3-multiplayer.sqlite \
  --output cloudflare/private/v3.seed.sql --all
npx wrangler d1 migrations apply DB_V3 --remote
npx wrangler d1 execute DB_V3 --remote --file=cloudflare/private/v3.seed.sql
npx wrangler d1 execute DB_V3 --remote --command='SELECT size,difficulty,count(*),max(slot) FROM puzzles_v3 GROUP BY size,difficulty'
```

Check the totals against the generator's counts file. Each category must have
dense slots starting at one. Then set both `PUZZLE_BANK_VERSION` variables
to `v3`. Leave `LEGACY_ROOM_BANK_VERSION` unchanged. Hosts of older rooms
keep their bank until the next rematch. Use `--per-category` instead of
`--all` for a small local seed.

The importer checks clues, givens and canonical grids. Uniqueness is verified
by the solver before export. Like v2, v3 stores two digits per byte and a
bitmask of given cells. Only the Worker decodes solutions.

## Local testing and Preview

```sh
npm ci
node --test tests/*.test.cjs
npm run test:multiplayer
node cloudflare/build.mjs
npx wrangler d1 migrations apply DB_V3 --local
npx wrangler d1 execute DB_V3 --local --file=cloudflare/private/v3.seed.sql
npx wrangler dev --var PUZZLE_BANK_VERSION:v3
```

The integration suite creates its own local D1 and Durable Object storage and
removes them after testing. It uses system Chrome by default. Set `CHROME_BIN`
to a Chromium executable if Chrome is installed at a different path. It
runs protocol tests and independent desktop and mobile Playwright contexts.
Use `node tests/screenshots.cjs` for the singleplayer layout regression checks.

To deploy the local build to the existing Worker's isolated Preview, run
`npx wrangler preview --name curated-v3`. Use the URL Wrangler returns.
Preview receives a separate Durable Object namespace. Deploy production
from `main` through Workers Builds after verifying the v3 database and Preview.

## Room behavior and free-tier usage

Players get an editable nickname when they open multiplayer. Nicknames allow
English letters, spaces, hyphens, and underscores. Leading and trailing spaces
are trimmed.

Survival requires at least two connected players. Join before countdown.
Clients advertise `survivalProtocol: 1` on connection, separately from
their supported puzzle banks. Older clients can still play Standard.
The server checks each height, locks correct entries and switches puzzles
on a solve or mistake. Time beyond the move allowance drains the bank.
A mistake deducts the configured penalty once. After drawing the next puzzle,
the server reserves 550 ms and withholds the next board. The client uses its
best observed server clock offset and `transitionUntil` to fit a 500 ms red
pulse and a blank frame into that interval. Late feedback is shortened or
skipped. A reveal snapshot interrupts any remaining animation immediately.

The server processes events in deadline order. Simultaneous eliminations
precede reveals, and a decisive elimination freezes the boards at that instant.
If play continues, a delayed reveal starts the affected player's full move
allowance when the server processes it. Other clocks keep running. Pending
moves are rejected. No client acknowledgement, local clock or reconnect can
extend the interval. Storage, network transit and browser scheduling after
server release can still reduce the time a player sees.

The allowance halves for each
solve behind the leading active player. Disconnects leave clocks running,
and leaving forfeits the round. Only eliminated players receive other live
boards for spectating. The last survivor wins, with other places assigned
by elimination time. Ties use solved counts.

In Standard, full domain assist displays candidates and filters the number controls. Light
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
24 hours, and an unfinished Standard round closes after two hours.

Socket upgrades and gameplay actions use Workers and Durable Object requests.
Idle connections hibernate and heartbeat replies avoid waking the room.
D1 checks category availability on lobby entry. For compact banks it reads the
last slot in the category, then fetches the randomly selected slots by
primary key. Results stay in the room.
Static traffic bypasses Worker execution when an asset matches. Rate limits
are per IP for API requests and per connection for gameplay messages.
Distributed traffic can still consume account quotas. See the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/), and
[Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/).
