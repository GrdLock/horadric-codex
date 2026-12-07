# Contributing

How to build Horadric Codex yourself, the checks CI runs, how the project is laid out, and how game data is kept out
of this repository.

## Build it yourself

You need Windows 11, [Rust](https://rustup.rs) (stable, MSVC toolchain), the Visual Studio C++ Build Tools
(the "Desktop development with C++" workload) and [Node.js](https://nodejs.org) 24. WebView2 ships with
Windows 11.

```powershell
git clone https://github.com/GrdLock/horadric-codex.git
cd horadric-codex
npm install          # also turns on the pre-commit data guard
npm run dev          # run the app with hot reload
npm run build        # optimised build plus an installer without hcodex.exe, in target\release\bundle\nsis
pwsh scripts/package.ps1               # installer (with hcodex.exe) and portable zip, in dist\
pwsh scripts/package.ps1 -NoInstaller  # portable zip only
```

The first installer build downloads Tauri's NSIS tools from Tauri's GitHub releases.

## The checks CI runs

```powershell
npm run ui:build; npm run ui:test
cargo fmt --all --check; cargo clippy --workspace --all-targets -- -D warnings; cargo test --workspace
npm run guard; pwsh scripts/guard.tests.ps1
npm audit --omit=dev --audit-level=high; cargo audit
```

On a clean checkout, run `npm run ui:build` before the cargo commands: the Tauri crate embeds the built UI.

## Project layout

- `crates/codex-core`: all the real work (indexing, queries, references, compare, logic, and for the map a
  read-only reader for the game's storage and decoders for its models, textures and terrain), shared by the app
  and the CLI.
- `crates/codex-cli`: `hcodex`.
- `app/src-tauri`: the Tauri 2 shell. `app/ui`: the React 19 and Fluent UI v9 front end.
- `rules/`: the plain-English templates for conditions and quest events, the inferred enum names, and the rules
  that link generated worlds to their tiles on the map. These files hold only field and type names. Improvements
  are welcome.
- `scripts/`: the data guard and its self-test, the packaging script (installer and portable zip) and a benchmark
  script.
- `docs/`: the user guide.

## Keeping game data out of this repository

Nothing derived from game files may be committed: exports, d4data helper files, indexes, text, textures,
screenshots of game content. (The README screenshots in `assets/screenshots/` are the one approved exception.)

- `scripts/guard.ps1` runs as a pre-commit hook (turned on by `npm install`) and in CI.
- It blocks exported files, indexes, raw game formats, images outside `assets/` and `app/src-tauri/icons/`, files over
  1 MB (lock files and icons aside), update-signing keys, and any text that carries exported values.
- Tests use invented fixtures in `fixtures/synthetic/`, marked `__synthetic__`. Samples made from real files belong
  in the git-ignored `fixtures/local/`.
