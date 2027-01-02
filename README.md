# SkyscraperGameWeb

A browser-playable Skyscrapers game with singleplayer and multiplayer on Cloudflare Workers.

**Play:** [Cloudflare](https://skyscrapergameweb.tonycwang.workers.dev/) · [GitHub Pages (singleplayer only)](https://tonycongqianwang.github.io/SkyscraperGameWeb/)

## Singleplayer

**Training mode** and **Survival** share the board. The last mode you played appears first in the controls, including after a reload when browser storage is available. Training controls stay visible but disabled during a Survival run.

Use **Play offline singleplayer** in the multiplayer lobby to return to this page. You can generate local training puzzles without a connection. Loading new curated puzzles and Survival requires access to the public bank.

## Gameplay

In **Assist settings**, press **Save** to apply your changes. **Cancel**, × and Escape discard them. In training mode, closing the panel with the Assist button also discards edits.

- Play 4×4 through 9×9 puzzles with pen entry, Undo, and clickable clue checks.
- Switch between calculated candidates (**Auto domains**) and your own pencil notes (**Manual domains**). Manual notes are kept separately from pen entries.
- Use **Puzzle import / export** to import or export puzzle strings in the desktop game's clue/grid format.
- In Standard multiplayer, race on the same puzzles. Hosts can grant each player separate reveal and check allowances (both default to zero). Reveal fills the selected cell; Check marks an incorrect assignment in red without changing candidate calculations.
- In multiplayer Survival, correct heights lock in. Each move gives you 5 seconds before your 5:00 bank starts ticking down. A wrong height costs 60 seconds and sends you to another puzzle. Your clock pauses for the mistake animation while other players keep playing. The host can adjust all three times. Each puzzle behind the leader halves your move allowance. The last player standing wins. After elimination, use Previous and Next to watch the remaining players.
- Open curated puzzles by ID or share them using a URL.
- Use the game on desktop or mobile.

Local and imported puzzles are checked by the SkyscraperSolver WASM solver in a background worker. The board reports whether there is no solution, a unique solution, or multiple solutions. Show / hide solution is enabled only for unique puzzles. A failed or timed-out check is reported separately. Local difficulty is not guaranteed.

Use **Edit / create puzzle** beside Import / Export to edit clues and givens on the normal board, using the number pad or keyboard. Use **Clear cell**, Backspace or Delete to erase a selected clue or given. **Clear all** empties the current grid. Each grid size keeps its own temporary draft. **Cancel** or Escape preserves your game. **Save** replaces the puzzle and resets solving progress. Structurally valid conflicting givens and other unsolvable definitions can be edited, exported and imported again.

## Curated puzzles

Curated puzzles are supplied by [SkyscraperSolver](https://github.com/TonyCongqianWang/SkyscraperSolver), with sizes 4–9. Training mode defaults to the public v3 bank with Easy 1–10, Medium 1–10, Hard 1–10 and Extreme 1–20. Use `?bank=v1` or `?bank=v2` for older puzzles. New multiplayer rooms and rematches use the private v3 bank.

Each curated puzzle has a versioned ID (`<version>:<size>:<difficulty>:<original-id>`). You can enter this ID in **Import** under **Puzzle import / export** or share its `?puzzle=` URL to load the same puzzle.

If curated loading fails, the current board remains playable and locally generated puzzles remain available.

## Survival

Select **Set up survival** to choose any of the 50 v3 difficulties. The optional grid range defaults to 4–9 and includes both limits. Choose the same size twice for one size. The dialog shows how many puzzles match and keeps these choices separate from Training mode.

The setup starts with your training assist mode. Choose **Change**, select Off, Light or Full, then press **Save** to update survival setup only. Assist locks when the run starts. Cancel or Escape from setup discards all edits. Returning to training restores the original assist settings.

Enter lives, seconds per move and bank seconds using digits only. Defaults are 3 lives, 5 seconds per move and a 60-second bank. You need at least one life. Set either timer to zero to use the other timer alone. After a run, **Play again** reuses the same settings. **Change settings** opens setup with the previous choices. Cancel or Escape returns to the results. The first board counts down from three after loading. The clock starts after the board renders and the countdown finishes. Ending during loading or the countdown keeps the unrevealed puzzle hidden.

Correct heights lock in place and restart the move timer. Spare seconds do not accumulate. Extra time drains the bank. Pencil notes leave the clock alone. Once assist accepts a pen entry, it must match the canonical solution. A wrong height costs one life. If you have lives left, the next puzzle starts with a full bank. Feedback and loading take no time off either clock. Losing the last life or exhausting both timers ends the run immediately. A timeout preserves unused lives and counts progress on the final board. Solving a board carries your remaining bank forward.

The first row above the board shows lives and both timers. The second shows solved puzzles and the tiebreak score.

**End run** in the Survival panel asks for confirmation while the clock keeps running. Confirming before the deadline counts progress on your current board without taking another life. If time has already run out, the timeout counts even when the displayed clock is behind. **Return to training mode** restores your previous board, notes, undo and redo history, statistics and settings.

Every matching puzzle has the same chance of selection. The game shuffles up to 100 indices at a time and requests one record at a time. Retry keeps the same index. After every record has appeared, a new cycle starts with a different record whenever possible.

Compare completed boards first, then the sum of fractions from unfinished boards. Each fraction is correct entries divided by initially empty cells. For example, two completed boards and three half-finished boards score **2 solved · 1.5 partial**, behind any run with three completed boards.

## Deployment

Survival uses `getPuzzleByIndex` from the [published puzzle module](https://tonycongqianwang.github.io/SkyscraperSolver/assets/puzzles/puzzles.js). Older deployments keep regular play available and disable starting Survival.


Set **Settings → Pages → Build and deployment** to **GitHub Actions**. The workflow `.github/workflows/deploy.yml` deploys on pushes to `main`.

For local development, serve the directory with a static HTTP server. Curated puzzles require network access. The solver worker first uses the locally staged loader and binary, then the same published SkyscraperSolver source as the puzzle bank. Run `node stage-solver.mjs .` to stage the assets locally (the generated `solver/` directory is ignored).

Both deployment builds refresh the solver pair from upstream (using its version manifest when available). Before caching any pair, a bounded Node process instantiates the actual WASM module and checks known unique, multiple, unsolvable and given-height fixtures. If unavailable, they reuse the last valid pair in the persistent build cache or recover it from an existing deployment. If no pair can be recovered, the build fails rather than publishing a site without a solver. GitHub Pages also restores and saves the cache through GitHub Actions. Ordinary regression tests use isolated deterministic asset fixtures; the real WASM integration CI job separately builds both deployment outputs and exercises the staged solver in Chromium with the upstream website blocked.

[Cloudflare Workers](https://skyscrapergameweb.tonycwang.workers.dev) hosts the
singleplayer game and multiplayer rooms. See the [Cloudflare setup and testing
guide](cloudflare/README.md). GitHub Pages serves singleplayer.

### Solver validation security

Builds require Node.js 26 or later (see `.node-version` for the Cloudflare Workers Builds runtime, also used by GitHub Actions). Every candidate solver runs under Node's enforced permission model in a temporary directory containing only the loader, WASM and trusted validation scripts. The child receives an empty environment and no write, network, child-process, worker-thread or native-addon grants. The parent requires a successful exit and an explicit fixture-completion marker. Unsupported runtimes fail closed; there is no unrestricted retry. The Node permission model is defense in depth, not a full OS sandbox against malicious code. Upstream signed/immutable release manifests and OS-level isolation would provide stronger assurance and are not introduced here.
