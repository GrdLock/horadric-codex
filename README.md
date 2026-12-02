<p align="center">
  <img src="assets/logo/logo.webp" width="240" alt="Horadric Codex logo">
</p>

<h1 align="center">Horadric Codex</h1>

<p align="center">
  A fast, read-only Windows 11 app for exploring Diablo IV game data exported to JSON by the open-source
  <a href="https://github.com/DiabloTools/d4data">d4data</a> project.
</p>

> **Fan-made tool.** Not affiliated with, endorsed or sponsored by Blizzard Entertainment.
> Diablo, Diablo IV and the Diablo IV logo (shown in the app's startup and loading animations) are trademarks of
> Blizzard Entertainment, Inc. **This repository contains no game data**:
> the app reads the JSON files and game install on your own machine and never bundles or uploads them.

## What it's for

Cross-file detective work that's impractical in a file browser:

- **Search** internal names, display names, string text, SNO IDs, hashes and raw numbers from one box.
- **Follow references** between files, both ways, and open any file as an interactive **reference graph**.
- **Read logic in plain English**: conditions, quest phases and "how do I get into this world?".
- **Compare builds**: added, removed, changed and format-only files, field-level and label-level diffs, watch lists.
- **Detective tools**: dangling references, files nothing references, SNO ID neighbours.
- **Textures and maps**: decode textures from your game install and plot world coordinates.
- **Notebooks** with Markdown export, and a command-line tool (`hcodex`) plus MCP server so Claude can query the same index.

## Status

| Milestone | Scope | State |
|---|---|---|
| M0 | Repo, app shell (Fluent UI, Mica, light/dark), CLI stub, CI, data guard | ✅ done |
| M1 | Indexer (per-build SQLite + full-text search), search | ✅ done |
| M2 | Entity view, references, basic graph | ✅ done |
| M3 | Two-build compare | ✅ done |
| M4 | Plain-English conditions and quests | next |
| M5 | Compare+ and detective tools | |
| M6 | Textures and world map | |
| M7 | Graph+, notebooks, full CLI and MCP server | |

## Build from source

Requirements: Windows 11, [Rust](https://rustup.rs) (stable, MSVC), Visual Studio C++ Build Tools, Node.js 24.
WebView2 ships with Windows 11.

```powershell
npm install          # also enables the pre-commit data guard
npm run dev          # run the app with hot reload
npm run build        # release build + installer (NSIS)
```

Checks (the same ones CI runs):

```powershell
npm run ui:build; npm run ui:test
cargo fmt --all --check; cargo clippy --workspace --all-targets -- -D warnings; cargo test --workspace
npm run guard; pwsh scripts/guard.tests.ps1
```

Command-line tool (`hcodex`, JSON on stdout):

```powershell
cargo build --release -p codex-cli
target\release\hcodex.exe index D:\exports\json --label "3.3.0 live"   # first run reads every file; later runs only changed ones
target\release\hcodex.exe search "humming lantern" --build "3.3.0 live"
target\release\hcodex.exe validate --build "3.3.0 live"                 # compare references with d4data's own list
target\release\hcodex.exe get QST_Example --build "3.3.0 live"          # header, strings and references of one file
target\release\hcodex.exe refs Actor/Example --in --build "3.3.0 live"    # who references it, per group
target\release\hcodex.exe graph QST_Example --depth 2 --build "3.3.0 live"
target\release\hcodex.exe hash Alpha_Row                                 # the ×33 hash used for GBIDs and labels
target\release\hcodex.exe compare "3.2.4 live" "3.3.0 live" --fields     # pair the files, then diff the modified ones
target\release\hcodex.exe compare "3.2.4 live" "3.3.0 live" --verdict real --group Quest
target\release\hcodex.exe diff QST_Example --build "3.3.0 live" --vs "3.2.4 live"   # one file, field by field
```

Compare pairs the files of two builds by path (renames by SNO) in a couple of seconds, then diffs the modified
files field by field in the background (about a minute for 46,000 files). Each modified file is judged a real
change, format only (every change matches a noise rule, such as a renumbered marker ID or rebaked data), or
the same content. The results are kept per pair of builds, and only changed files are diffed again after a
re-index.

Indexing a full export (about 880,000 files, 20 GB) takes around 10 minutes the first time. Most of that is
Windows Defender scanning each file as it is opened; re-indexing after an update only reads files whose size or
timestamp changed. Ctrl+C (or Cancel in the app) stops after the current batch, and the next run resumes.
`scripts/bench.ps1` times a run and reports peak memory and index size.

## Where things live

- `crates/codex-core` — all the real work (index, queries, diffs, logic, textures), shared by app and CLI.
- `crates/codex-cli` — `hcodex`, JSON output for scripts and Claude; MCP server later.
- `app/src-tauri` — the Tauri 2 shell. `app/ui` — React + Fluent UI v9.
- `scripts/` — the data guard and its self-test (later: fixture builder and benchmarks).
- The app writes only to `%LOCALAPPDATA%\HoradricCodex` (override with `HORADRIC_CODEX_HOME`).
  Your JSON folders and game install are only ever read.

## Keeping game data out of this repo

`scripts/guard.ps1` runs as a pre-commit hook (enabled by `npm install`) and in CI. It blocks exported
files, d4data helper files, indexes, raw game formats, images outside `assets/`, files over 1 MB, and any
text carrying exported values. Test data made from real files stays in the git-ignored `fixtures/local/`;
committed fixtures in `fixtures/synthetic/` are invented and marked `__synthetic__`.

## License

[MIT](LICENSE)
