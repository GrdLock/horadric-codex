# Play detective

**Detective** has tools for following clues across a whole build, listed on the left in four groups: **Keep watch**,
**Find**, **Check** and **Workbench**. It works on the build selected at the top left. When the window is narrow, the
tables stack each row's cells under their column names instead of squeezing the columns.

## Tripwires

A **tripwire** is a fact you want to hear about the moment it stops being true. Watch lists (in
[Compare](compare.md)) match file names; tripwires check what is inside the files. There are six kinds:

- **the files referencing** a file: tell me when anything starts referencing it, when the number changes, or when a
  file outside today's list references it;
- **a field of** a file: tell me when it stops being a value. Every value at that field path must match;
- **a row list in** a GameBalance table: tell me when a row's list (its entries, by name) changes;
- **the logic of** a condition or quest: tell me when its plain-English text changes. The text uses the app's
  built-in enum names, so renaming an enum in Settings doesn't trip it;
- **the labels matching a pattern in** a string list: `*` matches any text and `?` one character;
- **whether a file exists**: tell me when it appears or disappears.

Click **New tripwire** and fill in the sentence ("Tell me when the files referencing … stop being 0"), or click the
eye button on a file's header, on a GameBalance row, or on a selected value in the Fields view. The expected answer
comes from the build you are looking at; you can change the number or value before saving, and add a note on why you
set it.

Tripwires are checked on the newest build after every index, and whenever you open the page or click **Check
again**. A tripwire is "changed" when the fact no longer holds in the newest build; what the build before held is shown
beside it for comparison. Changed ones come first. Home shows "N
tripwires changed" while any are. They are saved in `tripwires.json` in the app data folder.

## Nearby IDs

**Nearby IDs** lists the SNO ids on either side of one, exported or not. The export has no dates, but files made in
the same batch get neighbouring ids, so this is the best clue to what was made together. The list opens scrolled to the id you looked
up.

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

- Filter by parameter (`EVENT_TEST_SIGNAL`) or quest, and pick event types.
- Pick an older build to list only the callbacks that are new or changed since then.

Event names are inferred.

## Variables

**Variables** lists every designer variable: the counters, flags and timers the game keeps on a character. They live
in the GameBalance tables whose names end in `DesignerVariables`. Each row shows:

- the variable and its table;
- its scope, type and storage (raw numbers, with a **?** when the app doesn't know what a number means);
- how long until it resets (**Resets after**) and how often resets are checked (**Every**), as stored (hover for the
  value in hours or days, if the numbers are seconds);
- the files that read it.

Flags point at the odd ones: **Nothing reads it** (no file in the build checks it; the server may still use it),
**Rare reset value** (a reset value at most two variables use, and under 5% of the variables that set one), and,
when you pick an older build under **Changed since**, **New** and **Changed** (hover to see the old and new values).
The build before the selected one is picked for you. Click a row to open its table with the row's fields.

## Server text

**Server text** lists the lines of string lists that belong to no file of their own (the ones that aren't an item's
or a quest's own strings), with how many files use each label:

- **by name**: a field that names the list and the label;
- **by hash**: a field holding the label's hash (if several lists have a label of that name, the match may be one of
  the others; hover the count to see);
- **as a server message**: a quest step waiting for a message equal to the label.

A line with **No sender** is used none of these ways, so if players ever see it, the server sends it. **Blank
templates** are lines that are only placeholders, such as `{param1}: {param2}`. **First in** names the earliest indexed
build that has the line, and **New since** keeps only the lines an older build doesn't have.

## Calendar

**Calendar** lists everything that depends on the real-world clock, in four kinds:

- **Season tests**: conditions that name a season;
- **Days and dates**, and **Events and anniversaries**: files and GameBalance rows whose name has a word such as a
  weekday, "daily", "anniversary" or "holiday" as one of its parts (only in condition, quest, world state, string
  list, season, global and GameBalance files). The game files hold no calendar dates, so these are found by name
  only, and the list says so;
- **Timers**: designer variables whose reset time differs from the one most variables share, with rare values
  marked.

Each row shows where it lives and what uses it (the files that reference it, or read the row). Click a row to open it.

## Emotes

**Emotes** lists the quest steps that wait for a player to use an emote. Each emote plays a power, and a quest step
can wait for that power to be used. For each step you see:

- the emote and the quest step (with the condition that has to hold, if any);
- **where to stand**: the marker of the "marker reached" step in the same quest phase, the zone it is in, and a map
  button that opens the map at that spot;
- **what happens next**: the journal text and objectives of the phase the step leads to.

Click an emote button to see only its steps, or switch on **Show every emote** to list emotes no step waits for.
Hover over an emote for the other files that name its power (usually animation sets).

Below, **Steps unlocked by an emote condition** lists steps gated by a condition whose name mentions emotes, with
the condition spelled out. Some rituals count emotes in variables instead of waiting for them, and the server sets
those variables.

When no quest step waits for an emote and no file holds its name's hash, the page says so: reactions to it from
animals or townspeople, if any, aren't in the game files.

## Dormant interactables

**Dormant interactables** lists things already placed in the world that wait on a condition: every gizmo, portal or
global marker with a gizmo, visibility or enable condition (or a layer that only shows under one). Each row shows what
it is, where it stands (with a map button), each condition in plain English, and a **verdict** with its evidence:

| Verdict | Means |
|---|---|
| **Can't be met yet** | The game files rule it out. Example: the condition needs a keyed dungeon to be active in a world that no key list holds. This is an inference, and the evidence says which list was checked. |
| **Depends on the season or date** | A season test, or a state named after a day or an event (judged by name only). |
| **The server decides** | A variable, quest state or world state the client doesn't set. The files can't tell whether it is ever met. |
| **Nothing in the client rules it out** | Every test is about the player or the game (world tier, level, a public game). The client can rule things out but can't prove a thing can be met, so this isn't a promise. |

When a row has several conditions, the strictest verdict wins. The tabs show how many rows each verdict holds.
The search box finds any part of a name: the actor, marker set, condition, world or level area (internal name, in-game
name or SNO id), a condition's text or the evidence. The tab counts follow the search, and a search with nothing on
the open tab moves to the first tab that has matches. Pick an older build under **New since** and switch on **Only new** to see rows whose marker set, actor or condition
wasn't in that build, or narrow the list to one of your watch lists.

The first visit reads every marker set that has a gated marker, which takes a few seconds (longer on a cold disk).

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

## Cipher bench

**Cipher bench** (under **Workbench**) is built for the **Chat Gem**'s codes, and works for any set of numbers, such
as numbers found on signs or in item text. It tests ways of reading them without writing code.

The bar at the top says the whole recipe as one sentence, how many versions it covers and about how long they take,
and holds **Run** (a run can be paused or cancelled). A run that would take too long asks you to narrow a setting
first. **Presets** sets every choice at once (**Single choices** or **Try all on everything**); **Recipes** saves the
codes and settings under a name, loads one or deletes one.

Below it are four steps. Each folds away and shows a one-line summary when closed:

1. **The codes.** Type or paste them, or:
   - **Import Chat Gem lines…**: paste the chat lines as they are, or open a saved text file. The time, tags in
     brackets and speaker names are dropped first. The gem prints its codes as a short number, a colon and a run of
     digits (`99: 123456`); each code is taken once, without the number before the colon. Its Activated, Deactivated
     and Moo lines are skipped, and so are its nine-digit numbers and digits on other lines. Tick a box to keep the
     number before the colon as the first part, to keep repeats, or to take the nine-digit numbers or other lines
     too. The dialog counts each kind of line and shows the codes before you use them (replace the codes or add to
     them). Gem codes are one run of digits, so an import switches the split from "at the marks" to pairs. The Chat
     Gem's messages come from the game's server, so they aren't in the export files.
   - **From a pin layer…**: take a column from one of [your pin layers](map-and-textures.md#your-pins); each code then
     keeps its place on the map.

   Choose how each code splits into parts: at the marks (`12-3-4`), into pairs or single digits, as one number, or in
   fixed widths.
2. **How to read them.** Pick a card:
   - **Book cipher**: the parts point at a page, paragraph, line, sentence, word or letter of a text.
   - **Running key**: each number is combined with the letters of a text, starting at any position.
   - **Letter swap**: A = 1, phone keys, a 5×5 or 6×6 square, a keyword alphabet, shifts and Atbash.
   - **List lookup**: one part picks a list (your own, the build's text, or files linked to files), the other an item.
   - **Read as numbers**: character codes, hex, dates, times, coordinates, file ids, colours, gaps or sums.
   - **Map reading**: each code is a direction and a distance from its place; the bench checks where the walks end.
   - **Reorder first** and **Build your own** add steps before the method (sort, columns, rails, add, multiply,
     digit sums...). A method you build can be saved and shows up with the cards.
3. **The text to read.** Game text from the build (books and lore, conversations, quests, items, places, other).
   **Narrow the game text** limits it to text new since an older build, to names containing a word, or to one list or
   file. **Add your own text…** takes a file or a pasted text (a line of `---` starts a new page). Methods that don't
   read a text still use it as the word list for "reads like English".
4. **How to judge a reading.** Reads like English, contains names from the build, and the same code gives the same
   piece every time. Each reading is also compared with the same search run on shuffled codes (the **control**).

Every setting has **Try all**, which tests each of its choices.

Results are sorted by score. **Beats control** means a reading scored higher than every shuffled copy; a reading
without it is most likely chance. With only a few codes (under 8) even shuffled copies often read like words, so expect ties. Open a row to see its settings and where each piece came from. Map walks show a
small plot of where they end, which you can save as a pin layer.

Finished runs are kept under **Runs so far**, marked **Ruled out** or **Worth a look** (you can change it), so a way of
reading already tried isn't tried again. **Export recipes and runs…** writes them all to one file to share;
**Import…** adds someone else's. Everything is saved in the app data folder.
