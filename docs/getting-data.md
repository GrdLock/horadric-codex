# Getting the data

Horadric Codex reads a Diablo IV data JSON export in the format of the open-source
[d4data](https://github.com/DiabloTools/d4data) project. This page covers the ways to get one, how to keep it up to
date, and how to keep old patches around to compare.

The `json` folder of an export (with `base`, `enUS_Text` and `enUS_Speech` in it) is what Horadric Codex reads.

## Sizes and timings

| What | About |
|---|---|
| A full export | 20 GB, ~878,000 files |
| **Get d4data…** download | 0.7 GB (no history), 21 GB on disk |
| One build's index | 1.5 GB (more with decimal numbers) |
| First index of a full export | 10 minutes |
| **Build from your install…**, full run | 13 minutes |
| **Keep a compressed copy…** | 4 % of the build (a 20 GB build takes under 1 GB); reading the files once takes about as long as the first index |

Much of the indexing and build-from-install time is Windows Defender scanning each file.

## Get d4data in the app

The d4data project publishes exports of the current patch in its GitHub repository. Getting one needs
[Git for Windows](https://git-scm.com/download/win).

1. On Home, choose **Get d4data…**.
2. Pick a new or empty folder and confirm.
3. The app downloads only the latest version and shows the progress.
4. When it's done, it offers to add its `json` folder as a build.

## Clone it yourself

This also needs [Git for Windows](https://git-scm.com/download/win).

```powershell
git clone --depth 1 https://github.com/DiabloTools/d4data.git
```

This downloads only the latest version into a `d4data` folder.

## Updating

- **A clone the app made:** **Update d4data…** in that build's **⋯** menu fetches only the newest version.
  - It first offers to keep a compressed copy of the build (see
    [Keep a compressed copy](install-and-index.md#keep-a-compressed-copy)), so the old version stays readable and
    comparable.
  - It stops if any file in the clone was edited.
- **A clone you made yourself:** run `git pull` in that folder. The app's **Update d4data…** only changes clones the
  app made itself.

### Knowing when there's a new commit

While you have a clone the app made, the app checks once a day, when it starts, whether d4data has a newer commit:
Git asks `github.com/DiabloTools/d4data` for its latest commit and compares it with each of those clones. Nothing is
downloaded and nothing is changed.

- A clone that's behind gets a notice on Home with **Update…**, which opens **Update d4data** (it asks before it
  downloads). A toast says so too when you're on another page.
- Clones you made yourself and JSON you built from your install are never checked or changed.
- **Settings → Updates** turns the check off or on, and **Check d4data now** checks at once. Updating a clone counts
  as a check.

## Build from your install

For a patch d4data hasn't published yet, or a PTR, the app can build the same JSON from your own Diablo IV install.
On Home, choose **Build from your install…**.

**The disclaimer.** The app first shows a short disclaimer that you have to accept:

- decoding your own game files sits in a legal gray area;
- all game data is Blizzard's property (with a link to
  [Blizzard's End User License Agreement](https://www.blizzard.com/legal/2c72a35c-bf1b-4ae6-99ec-80624e1b429c));
- d4data is the recommended route.

It's shown again whenever its wording changes.

**Then pick:**

- the install;
- a d4data folder whose `definitions.json` and `attributeList.json` match the install's patch (the app warns when
  they don't);
- a new or empty output folder. It can sit beside your other exports, but not inside one. Pick a folder that already
  has things in it and the app makes a new `export-<version>` folder there.

**While it runs.** Keep Diablo IV closed; the app won't start while the game is running. It reads the install's
files the same read-only way the map does and decodes them like d4data's `parse.js`. Encrypted files are skipped,
never decrypted.

A full run writes the same ~878,000 files as d4data, then offers to add the `json` folder as a build.

## Keep old patches to compare

Want to compare patches? Keep a copy of the `json` folder before you update, for example `json_3.2.4`. Each copy
can be indexed as its own build.

Next: [Install the app and index a build](install-and-index.md).
