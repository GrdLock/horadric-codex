# The graph

**Graph** (or the Graph tab of any file) draws a file and its neighbours: the files it references and the ones that
reference it. This page covers its settings, finding paths between files and saving what you see.

## Settings

- **Depth**, **direction** (References, Referenced by or Both ways), which **groups** to include and how many
  **nodes** to allow.
- **SNO** and **GBID** choose which kinds of reference to follow.
- **Hide art** drops textures, materials and similar files that mostly add clutter.
- **Name links** (on by default) adds dashed links between files that no reference field ties together but whose
  names do. Hover over one to read why it was made. See [Name links](#name-links).

## Name links

Some files belong together only by name. The graph draws these as dashed links, from the owner to the part:

| Link | Example (invented) |
|---|---|
| A scene and a layer marker set named "<Scene> (<Layer>)" that the scene's own layer list doesn't name | Test_Room_01 → "Test_Room_01 (Test_Ritual)" |
| A world and the layer sets, tilesets and own marker sets the [Dungeon view](map-and-textures.md#accuracy) gives it, with the same rules and evidence | Test_World → "Test_Room_01 (Test_Ritual)", because the layer shares the world's "Test_" family |
| A file and the string list that holds its text | Test_World → World_Test_World |
| A conversation and the sound bank of the same name (its voice lines) | Test_Talk → Test_Talk |

A file's **Referenced by** tab lists these under **Also linked by name**. The path finder leaves them out unless
you tick **Use name links**.

## Moving around

- Double-click a node to expand or collapse it, and click one to see its details.
- Drag a node to pin it where you want it; **Lay out again** leaves pinned nodes alone, and
  **Unpin all** frees them.
- **Find in this graph** (side panel) jumps to a node by name or SNO id.

## Find a path

**Find a path** looks for the shortest chain of references from the selected file (or the starting one) to any other
file, even one that isn't on the graph yet. It draws the chain with the field that holds each link. **Another path**
looks for a different chain. Tick **Use name links** to let the chain use [name links](#name-links) too.

## Save it

- Save the view as a PNG or SVG, or copy it. The picture gets the community mark and a small credit line in its
  bottom-left corner; **Settings → Sharing** turns it off. A picture added to a notebook has none.
- **Save layout** keeps the positions, pins and expanded nodes for that file. They come back the next time you open
  its graph with the same settings; **Forget saved layout** drops it.
