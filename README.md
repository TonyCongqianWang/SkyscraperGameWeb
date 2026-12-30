# SkyscraperGameWeb

A browser-playable Skyscrapers game with singleplayer and multiplayer on Cloudflare Workers.

**Play:** [Cloudflare](https://skyscrapergameweb.tonycwang.workers.dev/) · [GitHub Pages (singleplayer only)](https://tonycongqianwang.github.io/SkyscraperGameWeb/)

## Gameplay

- Play 4×4 through 9×9 puzzles with pen entry, Undo, and clickable clue checks.
- Switch between calculated candidates (**Auto domains**) and your own pencil notes (**Manual domains**). Manual notes are kept separately from pen entries.
- Use **Puzzle Import / Export** to import or export puzzle strings in the desktop game's clue/grid format.
- Create multiplayer rooms and race on the same puzzle. Hosts can grant each player separate reveal and check allowances (both default to zero). Reveal fills the selected cell; Check marks an incorrect assignment in red without changing candidate calculations.
- Open curated puzzles by ID or share them using a URL.
- Use the game on desktop or mobile.

Local and imported puzzles are checked by the SkyscraperSolver WASM solver in a background worker. The board reports whether there is no solution, a unique solution, or multiple solutions. Show / hide solution is enabled only for unique puzzles. A failed or timed-out check is reported separately. Local difficulty is not guaranteed.

Use **Edit / create puzzle** beside Import / Export to edit clues and givens on the normal board, using the number pad or keyboard. Each grid size has a temporary draft; switching sizes restores that draft. Cancel or Escape preserves your game; Finish editing replaces the puzzle and resets solving progress. Structurally valid conflicting givens and other unsolvable definitions can be edited, exported and imported again.

## Curated puzzles

Curated puzzles are supplied by [SkyscraperSolver](https://github.com/TonyCongqianWang/SkyscraperSolver), with sizes 4–9. Singleplayer defaults to the public v3 bank with Easy 1–10, Medium 1–10, Hard 1–10 and Extreme 1–20. Use `?bank=v1` or `?bank=v2` for older puzzles. Multiplayer still uses its private v2 bank.

Each curated puzzle has a versioned ID (`<version>:<size>:<difficulty>:<original-id>`). You can enter this ID in **Import** under **Puzzle Import / Export** or share its `?puzzle=` URL to load the same puzzle.

If curated loading fails, the current board remains playable and locally generated puzzles remain available.

## Survival

Open **Survival**, choose a v3 difficulty and optionally narrow the grid range. Each board uses a random available size in that range. Set both limits to the same size to practice one grid size. **Return to puzzle** restores your previous singleplayer board.

Start with three lives. Each assignment gets five seconds before the 60-second bank starts draining. A correct height locks the cell and restarts the five seconds. Unused seconds do not accumulate. Pencil notes do not affect the clock. Solving a board carries the remaining bank forward. A wrong pen entry or timeout costs a life and starts a fresh board with a full bank if you have lives left. Loading time is free.

Compare completed boards first, then the sum of fractions from unfinished boards. Each fraction is correct entries divided by initially empty cells. For example, two completed boards and three half-finished boards score **2 solved · 1.5 partial**, behind any run with three completed boards.

## Deployment

Set **Settings → Pages → Build and deployment** to **GitHub Actions**. The workflow `.github/workflows/deploy.yml` deploys on pushes to `main`.

For local development, serve the directory with a static HTTP server. Curated puzzles require network access. The solver worker first uses the locally staged loader and binary, then the same published SkyscraperSolver source as the puzzle bank. Run `node stage-solver.mjs .` to stage the assets locally (the generated `solver/` directory is ignored).

Both deployment builds refresh the solver pair from upstream (using its version manifest when available). Before caching any pair, a bounded Node process instantiates the actual WASM module and checks known unique, multiple, unsolvable and given-height fixtures. If unavailable, they reuse the last valid pair in the persistent build cache or recover it from an existing deployment. If no pair can be recovered, the build fails rather than publishing a site without a solver. GitHub Pages also restores and saves the cache through GitHub Actions. Ordinary regression tests use isolated deterministic asset fixtures; the real WASM integration CI job separately builds both deployment outputs and exercises the staged solver in Chromium with the upstream website blocked.

[Cloudflare Workers](https://skyscrapergameweb.tonycwang.workers.dev) hosts the
singleplayer game and multiplayer rooms. See the [Cloudflare setup and testing
guide](cloudflare/README.md). GitHub Pages serves singleplayer.

### Solver validation security

Builds require Node.js 26 or later (see `.node-version` for the Cloudflare Workers Builds runtime, also used by GitHub Actions). Every candidate solver runs under Node's enforced permission model in a temporary directory containing only the loader, WASM and trusted validation scripts. The child receives an empty environment and no write, network, child-process, worker-thread or native-addon grants. The parent requires a successful exit and an explicit fixture-completion marker. Unsupported runtimes fail closed; there is no unrestricted retry. The Node permission model is defense in depth, not a full OS sandbox against malicious code. Upstream signed/immutable release manifests and OS-level isolation would provide stronger assurance and are not introduced here.
