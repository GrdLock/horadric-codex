// Technical help (the help panel's Technical tab): see TechTopic in ../types.ts.
import type { TechTopic } from '../types';

export const TECH_WORKBENCH: Record<string, TechTopic> = {
  'detective.variables': {
    source: [
      'Every row of every `GameBalance` file whose name ends in `DesignerVariables`, read from the export file (`ptData[].tEntries[]`, name and [[gbid|GBID]] from `tHeader`). The index keeps only row names and GBIDs (`gb_row`).',
      'Columns: `eScope`, `eType`, `ePlayerStorage`, `eGameReset`, `ePlayerReset`, `nResetDuration`, `nResetInterval`, `nDefaultValue`. Names for the numbers come from the [[enum]] table; ? marks an inferred or missing name.',
      'Reference fields whose key contains `Reset` (such as `snoResetQuest`) are shown by name.',
    ],
    links: [
      'Readers: files with a `DT_GBID` reference (`gbid_ref`) matching the row’s GBID and GameBalance type. All are counted; the first 5 are listed.',
      'Changed since pairs rows by table name and row name, not by GBID.',
    ],
    rules: [
      'Nothing reads it: no `gbid_ref` to the row in this build.',
      'Rare reset value: checked for `nResetDuration` and `nResetInterval` separately, non-zero values only. At most 2 variables use the value, and they are under 5 % of the variables that set that field.',
      'New: the older build has no row with that table and name. Changed: any plain-number field or reference name differs (a field missing on one side counts as —). Rows only the older build has are counted as gone.',
    ],
    limits: [
      'Only GBID references count as reading. A variable that only the server reads or sets shows as Nothing reads it.',
      'Reset values are shown as stored. The unit isn’t in the data; the seconds hint is a guess.',
    ],
  },
  'detective.servertext': {
    source: [
      '`label` rows (one per `StringTableEntry`) of StringList files that aren’t a file’s own list. A list is a file’s own when it is named `<Group>_<Name>` and that file exists (`Conv_` means Conversation); those pairs are in `strlist`.',
    ],
    links: [
      'By name: a `StringLabelHandleEx` naming the list’s SNO and the label (`label_ref`).',
      'By hash: a field whose key is `h` plus a capital letter holding the label’s ×33 hash (`hash_link`), other than the list itself. When several lists have a label with that hash, the hit may belong to another one.',
      'As a server message: any `szString` field equal to the label (`str_link`).',
    ],
    rules: [
      'No sender: no file uses the label in any of the three ways. Files counts distinct files over all three; the first 5 are listed.',
      'Blank template: at least one `{…}` placeholder and no letter or digit outside the braces.',
      'First in: the oldest earlier indexed build (history order) whose index has the same list name and label. New since keeps pairs the chosen build lacks. Edited text doesn’t count as new.',
    ],
    limits: [
      'No sender is inferred from the client files: the line may be unused, sent by the server, or named some way the index doesn’t record.',
      'Hash matches are by value only, so an unrelated number equal to the hash counts as a use.',
    ],
  },
  'detective.calendar': {
    source: [
      'Season tests: `Condition` files with a `sno_ref` to a file of the `Season` group, with the seasons they name.',
      'Days, dates and events: names of files in `Condition`, `Quest`, `WorldState`, `StringList`, `Season`, `Global` and `GameBalance`, plus every GameBalance row name (`gb_row`).',
      'Timers: the [[variable|designer variables]] report of the Variables screen.',
    ],
    links: [
      'Used by, for a file: distinct sources of `sno_ref` rows pointing at its SNO. For a row: files with a `gbid_ref` to its GBID and type. The first 5 are listed.',
    ],
    rules: [
      'A name is split into lowercase parts at `_`, spaces and marks, at lower-to-upper case changes and between letters and digits. A part must equal a word exactly (`Test_Dated` doesn’t match date).',
      'Event words, checked first: anniversary, holiday, festival, christmas, halloween, midwinter, lunar, valentine, easter. Date words, earlier ones winning: the seven weekdays, weekday, weekend, daily, weekly, calendar, date.',
      'A condition already listed as a season test isn’t listed again by name.',
      'Timer: a variable whose `nResetDuration` is non-zero and differs from the most common value (a tie goes to the smaller value). Rare is the Variables screen’s Rare reset value flag.',
    ],
    limits: [
      'The client files hold no calendar dates. Days and events are found by name only, so unnamed date logic is missed and some name hits are unrelated.',
      'When a season or event actually runs is decided outside the export.',
    ],
  },
  'detective.emotes': {
    source: [
      'Each `Emote` file (except `Axe Bad Data`) and the [[power]] its `.snoPower` names, from `sno_ref`.',
      'Every Quest file’s [[callback|callbacks]] (`arQuestPhases[].arCallbackSets[].arCallbacks[]`): `tScriptMessageMap.eEventType`, the filters in `arEventFilters[].pMessageFilter` and `snoCondition`.',
    ],
    links: [
      'A step listens when its event type is 57 (Power used) and a filter links to an emote’s power by name. Emotes that play the same power share its steps.',
      'Where to stand: markers in callbacks of event type 52 or 53 in the same phase. The zone is the Subzone listing the marker set in `arWorldMarkerSets`, or else a Subzone named like the set before ` (`. The position is the marker’s `transform.wp`, only when a world is known.',
      'What happens next: the phases the callback’s set leads to, with their text and objectives.',
      'Other files: groups other than Emote and Quest with a `sno_ref` to the power. Hash fields: `hash_link` values equal to the ×33 hash of the emote’s or power’s name, signed or unsigned.',
    ],
    rules: [
      'Unlocked by an emote condition: a callback whose `snoCondition` name contains emote (any case) and that isn’t a listener. The condition is spelled out with the conditions it names, one level down.',
      'No listener: no listening step and no hash field hit.',
    ],
    limits: [
      'The names of event types 52, 53 and 57 are inferred from how the data uses them.',
      'Rituals that count emotes in variables are only found through the condition name, and the server sets those variables.',
    ],
  },
  'detective.dormant': {
    source: [
      '[[markerset|Marker sets]] with a `sno_ref` at a path like `.tMarkerSet[].…Condition` (sets over 48 MB skipped). Each marker’s `ptBase` (not `tPrefabData`) is searched for SNOs whose key ends in `Condition` or whose group is Condition.',
      'Roles: `snoGizmoCondition` gizmo, `snoVisibilityCondition` and `snoPhasingVisibilityCondition` visibility, `snoCampaignEnableCondition` enable. The set’s own `snoCampaignEnableCondition` is added as a layer gate.',
      '`global_markers` entries with `snoCampaignEnableCondition`, a `ptData` `snoVisibilityCondition`, or portal phasing or gizmo conditions.',
    ],
    links: [
      'Each Condition is walked as the logic view renders it, following referenced conditions up to 8 deep. `all` takes the worst part (Can’t be met yet, season, server), `any` and `atLeast` the best (open, season, server). A row’s gates combine like `all`.',
      'NOT turns Can’t be met yet into open; other verdicts stay. Evidence is the lines of the parts that gave the result.',
    ],
    rules: [
      'Can’t be met yet: `AlwaysFalseSubcondition`, or `KeyedDungeonIsActiveSubcondition` with `bCheckWorld` whose world isn’t in the `arDungeons` of the GameBalance row it names by GBID (listed: open).',
      'Season or date: `SeasonSubcondition`, a link to a Season file, or a linked name holding a date or event word other than daily and weekly (by name).',
      'Open: one of 24 player or game-mode types, such as `WorldTierSubcondition`, `PlayerClassSubcondition`, `PublicGameSubcondition`, current world, level or party size.',
      'The server decides: every other test, a keyed dungeon test without a usable key list, a loop, nesting past 8, or a condition that is missing, encrypted or unreadable.',
      'Only new: the marker set, actor or a gate’s condition isn’t a file in the older build.',
    ],
    limits: [
      'Open is not proof: the client can rule a condition out but never confirm it.',
      'Can’t be met yet is inferred from this build’s key lists.',
      'A set with only its own condition and no gated marker isn’t listed. Positions need a world-coordinate set with exactly one world.',
    ],
  },
  'detective.cipher': {
    source: [
      'Codes are typed, imported or taken from a pin layer. The Chat Gem’s codes are server-sent chat, not in the export.',
      'Game text: `label` rows, markup removed, one text per StringList and one page per row. Kinds come from the list’s file (`strlist`); Lore means Conversations a `Lore` file references. New since drops rows whose list, label and text the older build has.',
      'Own text: a `---` line starts a page. Names: words of 4+ letters in display names. File ids are looked up in `toc`.',
    ],
    links: [
      'Split: at the marks, pairs, digits, one number or fixed widths. Steps then reorder or change the numbers.',
      'A version is one choice per setting, times each text (and each start position for Running key). Over 500,000,000 is refused.',
      'Book cipher points coarse to fine at page, paragraph, line or sentence, word and letter (none picked: every coarse-to-fine naming). Running key combines each part with one key letter. Letter swap uses A = 1, A = 0, keypads or 5×5/6×6 squares.',
    ],
    rules: [
      'Every version gets a quick letter-pair or word score; the best 400 are judged in full and 200 distinct readings shown.',
      'Reads like English: letters are split into known words; the log chance is scaled from random letters (0) to slices of the chosen text (100) of the same length, 24 samples each. Words are 60 % the chosen text, 40 % a built-in common-word list.',
      'Score: the larger of English and fit (dates, times, ids, colours: share valid; map walk: how tightly ends cluster, plus crossings), plus 5 per name (max 20). Consistency multiplies by 0.5 + 0.5 × the share of repeated codes giving the same piece.',
      '[[control|Control]]: the same search on 3 shuffled code orders (fixed seed, up to 20). Beats control: above the best shuffled score. A finished run is saved Worth a look if its top reading beats it, else Ruled out.',
      '`chatCodes` cuts a leading time, [tags] and speaker, takes `label: digits` (1–4 then 4+ digits) as a code, label dropped, each once. Nine-digit numbers, Activated/Deactivated/Moo and other digit lines are skipped unless ticked. A split at the marks moves to pairs.',
    ],
    limits: [
      'Order-free readings (dates, times, ids, colours) score the same shuffled, so they never beat the control.',
      'Under 8 codes, chance readings often look like words.',
    ],
  },
};
