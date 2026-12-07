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
> the app reads the JSON files on your own machine and never bundles or uploads them.

Diablo IV's data is spread over almost 900,000 files that point at each other by number. A quest names a
condition, the condition names a world tier and another quest, the world is reached through a portal placed in a
marker set somewhere else. Horadric Codex indexes an export once and then lets you search it, follow those links
in both directions, read quest and condition logic in plain English, and see exactly what changed between two
patches.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/home.webp" alt="Home page in the Grimoire theme with three indexed builds"></td>
    <td width="50%"><img src="assets/screenshots/map-3d.webp" alt="3D map of an area with its layer toggles"></td>
  </tr>
  <tr>
    <td><b>Home</b>: your builds, where to start, and leads to follow.</td>
    <td><b>Map</b>: any area in 3D, built from your own install.</td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/graph.webp" alt="Reference graph around a world"></td>
    <td><img src="assets/screenshots/how-do-i-get-in.webp" alt="How do I get in? tab of a World"></td>
  </tr>
  <tr>
    <td><b>Graph</b>: what a file references and what references it.</td>
    <td><b>How do I get in?</b>: the portals into a world and what gates them.</td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/compare.webp" alt="Compare page listing the real changes between two builds by group"></td>
    <td><img src="assets/screenshots/quest-flow.webp" alt="Quest flow tab showing a quest's phases and what moves it on"></td>
  </tr>
  <tr>
    <td><b>Compare</b>: what changed between two builds, with the noise filtered out.</td>
    <td><b>Quest flow</b>: a quest's phases and what moves it on, in plain English.</td>
  </tr>
</table>

## What you can do with it

- **Search everything from one box**: file names, in-game names, text, SNO IDs, GBIDs, hashes and numbers.
- **Open any file** as a readable tree where every reference is a link, and see what references it.
- **Read logic in plain English**: conditions, quest flows, and "How do I get in?" for worlds.
- **Explore a reference graph** and find the shortest chain of references between two files.
- **Compare builds**: what changed beyond formatting noise, down to the field, marker and word.
- **Play detective**: nearby IDs, number search, quest triggers, dangling and unreferenced files.
- **See the map in 2D or 3D** and view textures, including places players can't reach.
- **Write up what you find** in notebooks, and **ask your AI assistant** through `hcodex mcp`.

## Quick start

### What you need

Windows 11, a Diablo IV data JSON export (about 20 GB) and about 1.5 GB of free space per build you index.

### 1. Get the data

You need [Git for Windows](https://git-scm.com/download/win). Then either choose **Get d4data…** on Home in the
app, or run:

```powershell
git clone --depth 1 https://github.com/DiabloTools/d4data.git
```

For a patch d4data hasn't published yet, **Build from your install…** makes the same JSON from your own game.
More in [Getting the data](docs/getting-data.md).

### 2. Install the app

Download the latest `…_x64-setup.exe` (or the portable zip) from the
[Releases](https://github.com/GrdLock/horadric-codex/releases) page. The installer isn't code-signed, so if
SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**. When a newer version is
out, **Update available** appears next to **Settings** and can download and install it. More in
[Install the app](docs/install-and-index.md#install).

### 3. Index a build

On **Home**, choose **Add build…**, pick the `json` folder, give the build a name and start indexing. The first
index of a full export takes around 10 minutes; **Run in background** lets you keep using the app meanwhile. More in
[Index a build](docs/install-and-index.md#index-a-build).

Then type in the search box (Ctrl+K) and open a file: [Search and read files](docs/search-and-files.md).

## Documentation

| Page | What it covers |
|---|---|
| [Getting the data](docs/getting-data.md) | d4data, building from your install, sizes and timings |
| [Install and index](docs/install-and-index.md) | Install, update, index, compressed copies |
| [Search and read files](docs/search-and-files.md) | Search, file tabs, plain-English logic, shortcuts |
| [The graph](docs/graph.md) | Reference graphs and paths |
| [Compare two builds](docs/compare.md) | Verdicts, Patterns, Markers, Reports |
| [Play detective](docs/detective.md) | Thirteen tools for clues across a build |
| [The map and textures](docs/map-and-textures.md) | 2D and 3D maps, textures, accuracy |
| [Notebooks](docs/notebooks.md) | Write up and share findings |
| [Tips for dataminers](docs/dataminer-notes.md) | References, hashes, placements, noise rules |
| [Privacy and safety](docs/privacy.md) | What it reads, writes and sends |
| [Command-line tool](docs/cli.md) | Every `hcodex` command |
| [AI assistants (MCP)](docs/mcp.md) | Setup for each assistant |
| [Questions](docs/faq.md) | Why JSON exports, encrypted content and more |

## Privacy

- It only **reads** your JSON folders and, for the map and textures, your Diablo IV install. Nothing is decrypted.
- Everything it writes goes to `%LOCALAPPDATA%\HoradricCodex`, except exports you save where you pick.
- It makes **four kinds of network request**: a daily update check and a daily check for a new d4data commit (each
  off in **Settings → Updates**), downloading an update when you click **Download**, and **Get/Update d4data…** after
  you confirm. No telemetry, no accounts.
- **Build from your install…** writes only into a new or empty folder, after you accept its disclaimer.

Details in [Privacy and safety](docs/privacy.md).

## Command line and AI assistants

`hcodex` uses the same index as the app and prints JSON. `hcodex mcp` serves the same read-only commands to Claude,
ChatGPT, Gemini, Grok, Copilot and other assistants that support MCP.

```powershell
hcodex search "humming lantern" --build "3.3.0 live"
```

See [the command-line tool](docs/cli.md) and [Use it from an AI assistant](docs/mcp.md).

## Build from source

```powershell
git clone https://github.com/GrdLock/horadric-codex.git
cd horadric-codex
npm install
npm run dev
pwsh scripts/package.ps1
```

Requirements, CI checks and the project layout are in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Third-party credits are in [NOTICE](NOTICE).

## Thanks

Thanks to the [D4 - Not Finding A Cow Level](https://discord.gg/HQQ3QUyJHz) Discord community for their support, and
for sharing what they find in the game data.
