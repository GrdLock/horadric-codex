// One plain sentence per common group, for the Summary tab's "What it is". Groups not listed get a generic line.

const ABOUT: Record<string, string> = {
  Actor: 'Something that can be placed in the world: a monster, a person, a chest, a sign, a portal or an effect.',
  ActorGroup: 'A named set of actors that other files can pick from together.',
  Appearance: 'The 3D model of an actor or a scene tile, with its materials.',
  AnimSet: 'The set of animations an actor plays.',
  Condition: 'A yes/no test the game checks, such as a quest state, a season or a variable value.',
  Conversation: 'A conversation: the lines people say, in order, with the choices and conditions around them.',
  DungeonAffix: 'A modifier a dungeon can roll.',
  EffectGroup: 'A bundle of visual and sound effects played together.',
  GameBalance: 'A table of tuning rows. Other files point at its rows by GBID.',
  Global: 'A game-wide table that many systems read.',
  Item: 'An item: gear, a consumable, a quest item or a cosmetic.',
  LevelArea: 'A named area of a world, the name you see on the map.',
  Lore: 'A lore entry: text a player can collect and read.',
  MarkerSet: 'A list of things placed in a scene or a zone: actors, portals, lights and spawn points.',
  Material: 'How a surface looks: which textures a model uses and how they are blended.',
  Observer: 'A camera setup used by the game.',
  Power: 'A skill or an action, including emotes and effects that powers apply.',
  Quest: 'A quest: phases and steps, each waiting for events (talk, pick up, kill) before moving on.',
  Recipe: 'A crafting recipe: what goes in and what comes out.',
  Scene: 'One tile of a world, with its own layers of placed things.',
  Sound: 'A sound the game plays.',
  StoreProduct: 'Something offered in the shop.',
  StringList: 'A table of text lines: names, descriptions and dialogue, each under a label.',
  Subzone: 'A named region of a world, with its own sets of placed markers.',
  Texture: 'An image the game draws: an icon, map art or a surface.',
  TrackedReward: 'A reward the game tracks for a player.',
  World: 'A playable map: the overworld, a town or a dungeon.',
  wWiseSoundBank: 'A bank of sounds or voice lines.',
};

/** What a file of this group is, in one sentence. */
export function groupAbout(group: string | null | undefined): string {
  if (!group) return 'A file the build names but has no group for.';
  return ABOUT[group] ?? `A ${group} file.`;
}
