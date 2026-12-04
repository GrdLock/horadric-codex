# The graph

**Graph** (or the Graph tab of any file) draws a file and its neighbours: the files it references and the ones that
reference it. This page covers its settings, finding paths between files and saving what you see.

## Settings

- **Depth**, **direction** (References, Referenced by or Both ways), which **groups** to include and how many
  **nodes** to allow.
- **Hide art** drops textures, materials and similar files that mostly add clutter.

## Moving around

- Double-click a node to expand or collapse it, and click one to see its details.
- Drag a node to pin it where you want it; **Lay out again** leaves pinned nodes alone.
- **Find in this graph** (side panel) jumps to a node by name or SNO id.

## Find a path

**Find a path** looks for the shortest chain of references from the selected file (or the starting one) to any other
file, even one that isn't on the graph yet. It draws the chain with the field that holds each link. **Another path**
looks for a different chain.

## Save it

- Save the view as a PNG or SVG, or copy it.
- **Save layout** keeps the positions, pins and expanded nodes for that file. They come back the next time you open
  its graph with the same settings.
