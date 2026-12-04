# Privacy and safety

What Horadric Codex reads, what it writes and where, how to remove it, and the only network requests it makes.

## What it reads

The app only **reads** your JSON folders, and for the map and textures your Diablo IV install. It never changes,
moves or deletes anything in them. The install's archives are opened read-only and shared, so they can be read
while the game or Battle.net is running, and nothing is decrypted.

## What it writes

Everything it writes goes to `%LOCALAPPDATA%\HoradricCodex`: indexes, snapshots, comparison results, notebooks,
saved graph layouts, watch lists, your enum names, the install chosen for each build, and logs.

There are two exceptions:

- files you save yourself (PNG, SVG and Markdown exports) go where you pick;
- the window's own browser data (your theme and your pinned and recent files), which WebView2 keeps in
  `%LOCALAPPDATA%\io.github.grdlock.horadriccodex`.

## Removing it

**Remove index…** on a build's card deletes that build's index and snapshot; **Remove snapshot…** deletes only the
snapshot. To remove everything, uninstall the app and delete both folders.

## Network requests

It makes **two kinds of network request** and nothing else: no telemetry, no accounts.

**The update check.** Once a day at most, when the app starts, one request to GitHub's list of this project's
releases (`api.github.com/repos/GrdLock/horadric-codex/releases`), made with Windows' own `curl.exe`.

- Nothing about you or your data is sent, and the answer is only compared with the app's version.
- The app never downloads or installs an update itself; **Update available** just opens the release page in your
  browser.
- Turn it off in **Settings → Updates** (the last result is kept in
  `%LOCALAPPDATA%\HoradricCodex\update-check.json`).

**Get d4data… and Update d4data…** run Git for Windows against `github.com/DiabloTools/d4data`, only after you
confirm.

- A clone goes only into a new or empty folder you pick (or a new `d4data` folder inside it), never into your
  install or an existing export folder.
- The app updates only clones it made itself (it lists them in `%LOCALAPPDATA%\HoradricCodex\d4data-clones.json`).

The disclaimer's EULA link opens in your own browser.

## Build from your install

**Build from your install…** (see [Getting the data](getting-data.md#build-from-your-install)):

- writes JSON only into a new or empty folder you pick (or a new `export-<version>` folder inside it), never into
  the install, a d4data folder or an existing export;
- starts only after you've accepted its disclaimer (your acceptance and its date are kept in
  `%LOCALAPPDATA%\HoradricCodex\disclaimers.json`);
- refuses to start while Diablo IV is running, only reads the install, and never decrypts anything.

**Stop** removes the files that run wrote.

## The AI assistant server

What the `hcodex mcp` server shares with your assistant is covered in
[Use it from an AI assistant](mcp.md).
