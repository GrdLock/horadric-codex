# Install the app and index a build

This page covers installing Horadric Codex, keeping it up to date, and indexing an export so you can search it.

## What you need

- Windows 11.
- A Diablo IV data JSON export (see [Getting the data](getting-data.md)). A full export is about 20 GB.
- About 1.5 GB of free space per build you index (more with decimal numbers), on the drive that holds your user
  profile.

## Install

Download the latest `…_x64-setup.exe` from the [Releases](https://github.com/GrdLock/horadric-codex/releases) page
and run it.

- It installs for your Windows account only (no administrator rights needed).
- It adds a Start menu shortcut.
- It puts `hcodex.exe` (the [command-line tool](cli.md)) next to the app.

**Prefer not to install?** Download `HoradricCodex-…-portable-x64.zip` instead, unzip it anywhere and run
`Horadric Codex.exe`. It keeps its data in the same place as the installed app (see [Privacy and safety](privacy.md)).

**SmartScreen.** The installer isn't code-signed, so Windows SmartScreen may say "Windows protected your PC". Choose
**More info**, then **Run anyway**.

The first time, the window opens at most of the screen, no wider than 1920 pixels at your display scaling (maximized
on a small screen). After that it opens where you
left it: same size, same place, maximized or not. If that spot is on a monitor that's no longer there, it opens at the
first-time size again.

## Updating

When a newer version is out, **Update available** appears next to **Settings** in the menu.

- In the installed app it offers **Download**, then **Install and restart**: the installer is checked against the
  release's signature before it runs, and it replaces the installed version in place.
- Your builds, indexes and settings are kept, since they live in the app data folder.
- For the portable zip (or a release without a signed installer) it opens the release page; unzip the new zip over
  the old folder.

After an update, **What's new** lists the changes once; **Settings → About** opens it again. **Settings → Updates**
turns the check off, and **Check now** checks at once.

## Index a build

1. On **Home**, choose **Add build…**, then **Choose folder…** and pick the `json` folder.
   - For a d4data clone or a **Build from your install** output you can also pick the folder above it.
   - A renamed copy such as `json_3.2.4` has to be picked itself.
2. The dialog shows what it found: the game version, the sections and the helper files. Give the build a name you'll
   recognise, such as "3.3.0 live" or "3.3.0 PTR".
3. Start indexing. A progress bar and a live log show what's happening. For your first build the progress covers the
   page (**Run in background** hides it); after that, you can keep using the app. The first
   index of a full export takes around 10 minutes (see [Sizes and timings](getting-data.md#sizes-and-timings)).

You can cancel at any time and resume later. Closing the app while indexing (or another long job) runs asks first:
**Keep running**, or **Stop and quit**; indexing, snapshots and compares pick up where they stopped next time.

**When the export updates**, choose **Update** on the build's card (or add the same folder again): only files whose size or date changed are read again, so
it's much faster.

**When a build's folder has moved** (or was deleted), add the new folder under the build's name: the dialog offers to
point the build at it, and its index is rebuilt from there.

**To rename a build**, choose **Rename…** in its **⋯** menu. Only the name changes: its compares, map cache and saved
layouts stay with it, and nothing is indexed again. Notebook entries added earlier keep the name they were added
under.

**After an app update that changes the index**, a build's card says **Needs re-indexing**. Choose **Re-index**; it
reads every file again, like a first index. While no other build is ready the app shows the progress over the page; otherwise it shows on the build's card and you can keep using the other builds.

**Decimal numbers.** The option **Index decimal numbers so they can be searched** makes the index larger. Turn it on
if you want to find files by values like `0.35`.

## Keep a compressed copy

**Keep a compressed copy…** in a build's **⋯** menu packs every file of the build into the app data folder, in about
4 % of the space.

Use it before deleting an export or updating a d4data clone in place:

- the build stays readable, comparable and re-indexable from the copy;
- its card says **Reading from snapshot** once the folder is gone.

Reading the files once takes about as long as the first index. You can stop and resume it, and the copy follows the
index when you update the build. **Remove snapshot…** deletes it.

## Find your way around

Once a build is ready, Home shows three things for getting started:

- **Start here**: four ways in (look something up, follow the links, see what a patch changed, go digging), each
  with a button, and **Take the tour** (see [Tours](#tours)). **×** on the card hides it; the **Start here** button
  above the builds brings back any card you hid.
- **Community**: the D4 - Not Finding A Cow Level Discord, where the app is made and findings are shared. **Join the
  Discord** opens its invite in your browser, and **Share a finding** opens [Notebooks](notebooks.md). **×** hides it.
- **Leads to follow**: a few counts worked out from your own index of the picked build: text nothing sends, links into
  encrypted files, files nothing uses, variables nothing reads, and placed things that can't be met yet. Each
  **Show them** opens the [Detective](detective.md) tool that lists them. They're counted one after another in the
  background the first time Home opens in a session (the last can take several seconds on a full build). **×**
  hides them.

On a wide window (Home's content about 1,750 pixels across or more) Home uses two columns under Start here: your
builds, the leads, the file counts and Community on the left; pinned and recent files and what changed on the right.
When the window is narrower, or nothing would show on the right, it stays one column.

### Tours

**Take the tour** on Home, or **Take a tour** at the foot of any help panel (the **?** button), opens the list of
tours. Each card says how long it takes and what it teaches, and a tick marks the ones you've finished.

- **A quick look around** (about 2 minutes) points at the parts of the window one by one: the build switcher, the
  search box, each section and the **?** button. **Next**, **Back** or the arrow keys step through it; **Esc**,
  **×**, **End tour** or a click anywhere outside its card ends it.
- **Three walkthroughs** (about 5 minutes each) follow a real hunt for one of the game's well-known secrets, from a
  name you'd type to what gates it, on your own index of the picked build. They're spoilers for those secrets, and
  they need the desktop app and a ready build.

In a walkthrough the tour moves between pages for you, scrolls to what it points at and waits for each part to
load. The card stays inside the window when you resize it. Two kinds of step:

- **Look** steps point at something and explain it; **Next** moves on.
- **Your turn** steps ask you to do it yourself (search, open a row, click a button). The card says in bold exactly
  what to do and the ring marks it; only that part takes clicks. The step completes when you do it, or press
  **Do it for me**. When what you did opens another page (the map, say), the card says **Done** and leaves that page
  free to look around; **Next** moves on.

Nothing is changed without asking: a step may offer a button such as **Open Add to notebook**, but **Next** works
without it. A click outside the card does nothing; **Esc**, **×** or **Leave** asks first, and the list then offers
**Carry on from step N** next time. If a part doesn't appear, the card says what it expected and offers **Retry**,
**Skip this step** or **End**. Before a walkthrough starts, its files are looked up in the picked build: when one is
missing or encrypted (an older build, say), its card is greyed out and says which. Steps that need two indexed
builds are skipped with a line saying so. The last card sums up the method and offers the next walkthrough or
**Leads to follow**.

### Themes

The app starts in **Dark**. The brush button at the top right, next to the keyboard one, switches the theme (the
first time the app opens, a small note points at it); **Settings → Appearance** has the same choices. **Use Windows
setting**, **Light** and **Dark** are the plain Windows look on the window's see-through backdrop, with the
community's red for buttons and what's selected, and gold links and icons; the community's crest sits at the top
centre of the content, in the theme's gold. **Grimoire** is a
dark theme in the spirit of the game: charcoal panels in one steel frame on dark stone, one serif typeface (Spectral,
which ships with the app) with tracked capitals for titles, tabs, buttons and the menu, steel buttons, and red for
what's selected. Tables and file contents stay in the plain font, and file names keep their case. The community's
crest sits at the top centre of the frame, and on very wide windows a faint arcane circle sits beside the content.
This art is drawn for the app (no game images or fonts). Pick any other theme to go back.

The title bar is the app's own, so it follows the theme (in Grimoire: a gold name, steel buttons and a red close). It
works like the Windows one: drag it to move the window or snap it to a screen edge, double-click it to maximize or
restore, and drag the window's edges to resize. Hovering over maximize doesn't open Windows 11's snap layouts;
**Win+Z** does.

### Menu position

The menu sits on the left side by default. **Settings → Appearance → Menu position → Top** puts it in a row across the
top instead, just under the title bar and above the build picker and the search box, so pages get the full width of
the window. It works with every theme and changes at once. In a narrow window the row first shows Settings as an
icon, and only then moves the last sections into a **More** menu. The keyboard shortcuts and the tours work the same
in both positions.

Next: [Search and read files](search-and-files.md).
