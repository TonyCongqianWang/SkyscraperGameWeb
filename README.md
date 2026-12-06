# SkyscraperGameWeb

A browser-playable Skyscrapers game with singleplayer and multiplayer on Cloudflare Workers.

**Play:** [Cloudflare (recommended)](https://skyscrapergameweb.tonycwang.workers.dev/) · [Open an example puzzle](https://skyscrapergameweb.tonycwang.workers.dev/?puzzle=v1%3A4%3Avery_easy%3As4-00054-p001%3Asample_2fcd206496f8b3f8f284) · [GitHub Pages (singleplayer)](https://tonycongqianwang.github.io/SkyscraperGameWeb/)

## Gameplay

- Play 4×4 through 9×9 puzzles with pen entry, Undo, and clickable clue checks.
- Switch between calculated candidates (**Auto domains**) and your own pencil notes (**Manual domains**). Manual notes are kept separately from pen entries.
- Use **Puzzle Import / Export** to import or export puzzle strings in the desktop game's clue/grid format.
- Create multiplayer rooms and race on the same puzzle. Hosts can grant each player separate reveal and check allowances (both default to zero). Reveal fills the selected cell; Check marks an incorrect assignment in red without changing candidate calculations.
- Open curated puzzles by ID or share them using a URL.
- Use the game on desktop or mobile.

Locally generated puzzles have at least one solution, but uniqueness and difficulty are not guaranteed.

## Curated puzzles

Curated puzzles are supplied by [SkyscraperSolver](https://github.com/TonyCongqianWang/SkyscraperSolver), with sizes 4–9 and eight difficulty levels. Unavailable size/difficulty combinations cannot be selected.

Each curated puzzle has a versioned ID (`v1:<size>:<difficulty>:<original-id>`). You can enter this ID in **Import** under **Puzzle Import / Export** or share its `?puzzle=` URL to load the same puzzle.

If curated loading fails, the current board remains playable and locally generated puzzles remain available.

## Deployment

Set **Settings → Pages → Build and deployment** to **GitHub Actions**. The workflow `.github/workflows/deploy.yml` deploys on pushes to `main`.

For local development, serve the directory with a static HTTP server. Curated puzzles require network access.

[Cloudflare Workers](https://skyscrapergameweb.tonycwang.workers.dev) hosts the
singleplayer game and multiplayer rooms. See the [Cloudflare setup and testing
guide](cloudflare/README.md). GitHub Pages serves singleplayer.
