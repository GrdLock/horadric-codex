# Play detective

**Detective** has six tools for following clues across a whole build. It works on the build selected at the top
left.

## Nearby IDs

**Nearby IDs** lists the SNO ids on either side of one, exported or not. The export has no dates, but files made in
the same batch get neighbouring ids, so this is the best clue to what was made together.

- Pick a group to see only its ids.
- Pick an older build to mark the ids it doesn't know as **New**.
- The button next to **Open in Graph** on a file's page opens this tool on that file.

## Values

**Values** finds every file holding a number and shows the fields that hold it, with array positions
(`.arCosts[2].nValue`). Integers match exactly; decimals match at six significant digits.

## Triggers

**Triggers** lists every quest callback by the event it waits for (server message, interact, pick up, equip, phase
started, and the rest), with its parameter (the message, actor, item or marker it filters on), its quest, phase and
condition.

- Filter by parameter (`EVENT_WORLD_SECRET_KILL`) or quest, and pick event types.
- Pick an older build to list only the callbacks that are new or changed since then.

Event names are inferred.

## Dangling references

**Dangling references** lists the files this build references but doesn't export, most referenced first, by status
(missing, encrypted, replaced, not exported) and by group, with the files that point at each one. Type in the filter
box to narrow it to an SNO id or part of a name, and click a target to open its page.

## Unreferenced files

**Unreferenced files** lists the files nothing references. These don't count:

- StringLists that belong to an entity;
- GameBalance tables used through GBIDs;
- the "Axe Bad Data" placeholders.

Groups that are 90% or more unreferenced (the game seems to load them by type) are left out unless you include them.

## Map coverage

**Map coverage** sorts every world by whether the map can draw it (from scene chunks, from linked tiles, or neither)
and lists the layer marker sets no world reaches.
