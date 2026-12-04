# Questions

Short answers to the questions people ask most: why the app reads JSON exports, how accurate the map is, encrypted
content and the inferred names.

## Why does it read JSON exports instead of the game files?

The game keeps its data in Blizzard's CASC archives: about 200 compressed files of 1 GB each, partly encrypted,
holding records in binary formats that change with every patch. Reading them means locating each record,
decompressing it and decoding it with the format definitions for that exact build. d4data already does that work
and keeps up with every patch, and its output is plain JSON with readable field names.

Horadric Codex is built for questions that touch the whole data set at once. Who references this file? Which files
contain this number? What changed across 46,000 modified files between two patches? Each of those means looking at
every one of the ~880,000 records.

Decoding them from the archives for every question would be far too slow. Instead, d4data decodes them once,
Horadric Codex indexes the JSON once into a local database, and from then on most questions take milliseconds.

Working from exports has other benefits too:

- **Several builds side by side.** Your game install only holds the current patch. An export folder keeps a patch
  around, so you can compare 3.2.4 with 3.3.0 long after you've updated, or look at a PTR build next to live.
- **No game needed.** Everything except the map's backdrops, scenery and 3D view, and the texture viewer, works
  without Diablo IV installed. For those, the app reads your install's files on disk, read-only; the game and
  Battle.net don't need to be running.
- **The same names everyone else uses.** File and field names are d4data's, so what you find lines up with what
  other dataminers and tools refer to.

## Is the map accurate? What about dungeons?

Open-world areas and fixed scenes are drawn as placed; dungeons are best effort, because the server assembles their
layouts. See [Accuracy](map-and-textures.md#accuracy).

## Can it show encrypted content?

No. Encrypted content can't be read, and nothing is ever decrypted. The app labels encrypted references (see
[Reference status](dataminer-notes.md#references)), draws encrypted models as grey boxes and shows encrypted
textures as their average colour (see [What needs an install](map-and-textures.md#what-needs-an-install)).

## Where do the names in the Logic views come from?

Some come from d4data's enum files; the rest are inferred from how the data uses them and marked with an orange
**?**. You can rename them. See [About the names in these views](search-and-files.md#about-the-names-in-these-views).
