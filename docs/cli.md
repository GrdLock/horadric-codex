# The command-line tool

`hcodex` uses the same index as the app and prints JSON, which makes it handy for scripts and AI assistants. This
page lists its commands, grouped by task.

## Get it

The installer puts `hcodex.exe` next to the app, and the portable zip has it too (see
[Install the app](install-and-index.md#install)). To build it yourself:

```powershell
cargo build --release -p codex-cli
$env:Path += ";$PWD\target\release"
```

`hcodex --help` and `hcodex <command> --help` describe every option. Set `HORADRIC_CODEX_HOME` to use a different
data folder, for example to keep test indexes apart from your real ones.

## Builds

```powershell
hcodex index D:\d4data\json --label "3.3.0 live"         # Ctrl+C stops; run again to resume
hcodex builds
hcodex snapshot --build "3.3.0 live"                       # keep a compressed copy (run again to update/resume)
hcodex validate --build "3.3.0 live"                      # check references against d4data's list
```

## Search and read

```powershell
hcodex search "humming lantern" --build "3.3.0 live"
hcodex get Quest/QST_Example --build "3.3.0 live"         # header, strings and references
hcodex refs Actor/Example --in --build "3.3.0 live"       # who references it, per group
hcodex graph QST_Example --depth 2 --build "3.3.0 live"
hcodex path Quest/QST_Example LevelArea/Example --build "3.3.0 live"   # shortest reference chain (--implied: use name links)
hcodex implied World/Example --build "3.3.0 live"                      # files tied to it only by name (graph: --no-implied)
hcodex placements Actor/Example --explain --build "3.3.0 live"     # with the gating conditions in English
hcodex cond Some_Condition --text --build "3.3.0 live"    # also: quest, entrances (aliases of logic)
hcodex enums                                              # enum names in use; enum-set to rename one
hcodex hash Alpha_Row                                     # the ×33 hash used for GBIDs and labels
hcodex row PopupRift --build "3.3.0 live"                 # GameBalance rows by part of a name
hcodex fields "Recipe.bRecipeIsHidden = 1" --build "3.3.0 live"   # files whose field matches (--list Quest: a group's fields)
hcodex history Quest/QST_Example                          # one file across every indexed build
```

## Compare

```powershell
hcodex compare "3.2.4 live" "3.3.0 live" --fields         # pair the files, then diff the modified ones
hcodex compare "3.2.4 live" "3.3.0 live" --verdict real --group Quest
hcodex compare "3.2.4 live" "3.3.0 live" --patterns --group Quest   # files grouped by what changed
hcodex compare "3.2.4 live" "3.3.0 live" --markers                  # marker sets with gameplay changes
hcodex compare "3.2.4 live" "3.3.0 live" --global-markers           # entrances added, removed, changed
hcodex watch "New seasons" "^S1[0-9]_"                              # save a watch list (no arguments: list them)
hcodex compare "3.2.4 live" "3.3.0 live" --watch "New seasons"      # matching files by what happened to them
hcodex compare "3.2.4 live" "3.3.0 live" --report new-dangling      # also unreferenced, newly-referenced,
                                                                    # refs-changed, unlocked, newly-encrypted
hcodex diff QST_Example --build "3.3.0 live" --vs "3.2.4 live"
```

## Detective

```powershell
hcodex near QST_Example --vs "3.2.4 live" --build "3.3.0 live"     # ids made around the same time
hcodex values 1250 --build "3.3.0 live"                            # files holding a number, with fields
hcodex dangling --status missing --build "3.3.0 live"
hcodex orphans --group Item --build "3.3.0 live"                   # files nothing references
hcodex triggers --param EVENT_TEST_SIGNAL --build "3.3.0 live"   # quest callbacks waiting on it
hcodex variables --flag unread --vs "3.2.4 live" --build "3.3.0 live"  # designer variables, flagged
hcodex server-text --no-sender --new-since "3.2.4 live" --build "3.3.0 live"  # lines no file sends
hcodex calendar --kind timer --rare --build "3.3.0 live"                # what depends on the clock
hcodex emotes --text wave --build "3.3.0 live"                         # quest steps that wait for an emote
hcodex versions MarkerSet/Example --build "3.3.0 live"                # markers on one spot picked by condition
hcodex unusual Item/Example --build "3.3.0 live"                      # rare fields, rare words, lists unlike its siblings
hcodex area-history --set "Example_Tile (Game)"                         # what changed at one place, build by build
hcodex area-history --world World_Example --box 0,0,96,96
hcodex near-spot --world World_Example --at 120,-40 --radius 20         # everything placed near a spot
hcodex near-spot --set "Zone_Example (Game)" --marker 12                # near a marker, with its facing line
hcodex pins list                                                       # your saved pin layers
hcodex pins match "Test Keep" "120, -40" --world World_Example         # where pin rows would land
hcodex dormant --verdict blocked --vs "3.2.4 live" --build "3.3.0 live"  # placed things waiting on a condition
hcodex tripwire                                                        # your tripwires, newest build vs the one before
hcodex tripwire --add '{"kind":"refCount","file":"Item/Example","rule":{"rule":"zero"}}' --note "why"
```

## Map and textures

These read your Diablo IV install, read-only, and only print.

```powershell
hcodex casc installs                                      # Diablo IV installs found on this PC
hcodex map worlds --build "3.3.0 live"                    # worlds made of tiles, largest first
hcodex map coverage --build "3.3.0 live"                  # which worlds the map can draw, and how
hcodex map dungeon World/Example --build "3.3.0 live"     # a generated world's tiles, sets and entrances
hcodex map find "some town" --build "3.3.0 live"          # worlds, zones, areas and scenes by name
hcodex map place LevelArea/Example --build "3.3.0 live"   # the tiles and markers where a place is
hcodex map area --world Some_World --center -400,-240 --tiles 3 --build "3.3.0 live"
hcodex map texture Texture/Example --info --build "3.3.0 live"     # mips, atlas frames, decode check
hcodex map formats --candidates --build "3.3.0 live"               # how well each texture format decodes
```

[Texture captures](map-and-textures.md#texture-captures) work the same way; `take` writes only to the app data folder:

```powershell
hcodex captures take --build "3.3.0 live" --label "before the patch"   # content keys plus copies of watched textures
hcodex captures list                                                   # saved captures, oldest first
hcodex captures compare "before the patch" "after the patch" --status changed
hcodex captures regions "before the patch" "after the patch" 9001      # where one kept texture changed
hcodex captures watch --add "test_rune_*" --side 256                   # which textures keep copies
hcodex captures remove <id>
```

The [Cipher bench](detective.md#cipher-bench) runs recipe files (the JSON **Export recipes and runs…** writes holds
them, or save one recipe on its own):

```powershell
hcodex cipher estimate my-recipe.json --build "3.3.0 live"         # how many versions and about how long
hcodex cipher run my-recipe.json --build "3.3.0 live" --limit 10   # the best readings (--save keeps the run)
hcodex cipher runs                                                 # finished runs, newest first
hcodex cipher recipes                                              # saved recipes and methods
```

## Extract

```powershell
hcodex extract --defs D:\d4data --out E:\d4-export # build JSON from your install
```

This is the command-line version of [Build from your install](getting-data.md#build-from-your-install). The first
run prints the disclaimer and stops; read it, then run the command again with `--accept-risk`. It's printed again
whenever its wording changes.

## AI assistants

`hcodex mcp` serves the read-only commands to AI assistants; see [Use it from an AI assistant](mcp.md).
