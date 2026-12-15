# Privacy and safety

What Horadric Codex reads, what it writes and where, how to remove it, and the only network requests it makes.

## What it reads

The app only **reads** your JSON folders, and for the map and textures your Diablo IV install. It never changes,
moves or deletes anything in them. The install's archives are opened read-only and shared, so they can be read
while the game or Battle.net is running, and nothing is decrypted.

## What it writes

Everything it writes goes to `%LOCALAPPDATA%\HoradricCodex`: indexes, snapshots, comparison results, notebooks,
saved graph layouts, watch lists, tripwires, your enum names, the install chosen for each build, the window's size
and position (`window.json`), and logs.

There are two exceptions:

- files you save yourself (PNG, SVG, Markdown, CSV, text and JSON exports), d4data clones and **Build from your
  install** output go where you pick (see below);
- the window's own browser data (your theme, pinned and recent files, saved searches and other view settings), which WebView2 keeps in
  `%LOCALAPPDATA%\io.github.grdlock.horadriccodex`.

## Removing it

- **Remove index…** on a build's card deletes that build's index and snapshot, its compares with other builds, its
  map cache and its install choice; its saved graph layouts go too only if you tick that box.
- **Remove snapshot…** deletes only the snapshot.
- **Settings → Storage** lists anything still kept for builds that are gone, each with its own Remove button.

To remove everything, uninstall the app and delete both folders.

## Network requests

It makes **four kinds of network request** and nothing else: no telemetry, no accounts.

**The update check.** Once a day at most, when the app starts, one request to GitHub's list of this project's
releases (`api.github.com/repos/GrdLock/horadric-codex/releases`), made with Windows' own `curl.exe`.

- Nothing about you or your data is sent, and the answer is only compared with the app's version.
- Turn it off in **Settings → Updates** (the last result is kept in
  `%LOCALAPPDATA%\HoradricCodex\update-check.json`).

**Installing an update**, only when you click **Update available → Download**:

- the new version's installer and its signature are downloaded from this project's GitHub release (with
  `curl.exe`) into `%LOCALAPPDATA%\HoradricCodex\updates`;
- the installer runs only after its signature matches the key built into the app, and only when you click
  **Install and restart**;
- nothing is downloaded or installed in the background.

The portable zip, and releases without a signed installer, open the release page in your browser instead.

**The d4data check.** Once a day at most, when the app starts, and only while you have a d4data clone the app
made: Git for Windows asks `github.com/DiabloTools/d4data` for its latest commit (`git ls-remote`). Nothing is
downloaded and no clone is changed; a clone that's behind gets **Update…** on Home.

- Turn it off in **Settings → Updates** (the last result is kept in
  `%LOCALAPPDATA%\HoradricCodex\d4data-check.json`).

**Get d4data… and Update d4data…** run Git for Windows against `github.com/DiabloTools/d4data`, only after you
confirm.

- A clone goes only into a new or empty folder you pick (or a new `d4data` folder inside it), never into your
  install, a git repository or an existing export (the folder with `base` in it).
- The app updates only clones it made itself (it lists them in `%LOCALAPPDATA%\HoradricCodex\d4data-clones.json`).

The disclaimer's EULA link opens in your own browser.

## Build from your install

**Build from your install…** (see [Getting the data](getting-data.md#build-from-your-install)):

- writes JSON only into a new or empty folder you pick (or a new `export-<version>` folder inside it), never into
  the install, a git repository (such as a d4data clone) or an existing export (the folder with `base` in it);
- starts only after you've accepted its disclaimer (your acceptance and its date are kept in
  `%LOCALAPPDATA%\HoradricCodex\disclaimers.json`);
- refuses to start while Diablo IV is running, only reads the install, and never decrypts anything.

**Stop** removes the files that run wrote.

## The AI assistant server

What the `hcodex mcp` server shares with your assistant is covered in
[Use it from an AI assistant](mcp.md).
