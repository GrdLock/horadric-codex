// Layered layout for a quest's phases: columns by distance from the start trigger, rows in the order phases
// are reached. Small enough to do here (quests have a handful of phases), so no layout library is needed.

export interface FlowPhase {
  uid: number;
  kindValue: number;
  sets: { goesTo: number[] }[];
}

export interface FlowNode {
  uid: number;
  rank: number;
  row: number;
}

export interface FlowEdge {
  from: number;
  to: number;
  /** Goes to the same or an earlier column (drawn as a loop underneath). */
  back: boolean;
}

export interface FlowLayout {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Phases with no links in or out (global listeners, bonus objectives, empty phases). */
  unlinked: number[];
  ranks: number;
  rows: number;
}

/** Phase type 1 is the hidden start trigger (rules/enums.seed.toml, QuestPhase.eType). */
const START_TRIGGER = 1;

export function layoutFlow(phases: FlowPhase[]): FlowLayout {
  const known = new Set(phases.map((p) => p.uid));
  const out = new Map<number, number[]>();
  const incoming = new Map<number, number>();
  const edges: { from: number; to: number }[] = [];
  for (const p of phases) {
    const targets: number[] = [];
    for (const s of p.sets) {
      for (const to of s.goesTo) {
        if (known.has(to) && !targets.includes(to)) targets.push(to);
      }
    }
    out.set(p.uid, targets);
    for (const to of targets) {
      edges.push({ from: p.uid, to });
      incoming.set(to, (incoming.get(to) ?? 0) + 1);
    }
  }
  const linked = (uid: number) => (out.get(uid)?.length ?? 0) > 0 || (incoming.get(uid) ?? 0) > 0;

  let starts = phases.filter((p) => p.kindValue === START_TRIGGER && linked(p.uid)).map((p) => p.uid);
  if (starts.length === 0) starts = phases.filter((p) => linked(p.uid) && !incoming.get(p.uid)).map((p) => p.uid);
  if (starts.length === 0) {
    const first = phases.find((p) => linked(p.uid));
    if (first) starts = [first.uid];
  }

  const rank = new Map<number, number>();
  const order: number[] = [];
  const bfs = (from: number[]) => {
    const queue = [...from];
    for (const s of from) {
      if (!rank.has(s)) {
        rank.set(s, 0);
        order.push(s);
      }
    }
    while (queue.length > 0) {
      const uid = queue.shift() as number;
      const r = rank.get(uid) ?? 0;
      for (const to of out.get(uid) ?? []) {
        if (!rank.has(to)) {
          rank.set(to, r + 1);
          order.push(to);
          queue.push(to);
        }
      }
    }
  };
  bfs(starts);
  // Linked phases the start can't reach (e.g. a listener that jumps into the quest): lay them out from
  // themselves, in file order.
  for (const p of phases) {
    if (!rank.has(p.uid) && linked(p.uid)) bfs([p.uid]);
  }

  const rowsUsed = new Map<number, number>();
  const nodes: FlowNode[] = order.map((uid) => {
    const r = rank.get(uid) ?? 0;
    const row = rowsUsed.get(r) ?? 0;
    rowsUsed.set(r, row + 1);
    return { uid, rank: r, row };
  });
  const ranks = nodes.length === 0 ? 0 : Math.max(...nodes.map((n) => n.rank)) + 1;
  const rows = nodes.length === 0 ? 0 : Math.max(...rowsUsed.values());
  return {
    nodes,
    edges: edges.map((e) => ({ ...e, back: (rank.get(e.to) ?? 0) <= (rank.get(e.from) ?? 0) })),
    unlinked: phases.filter((p) => !linked(p.uid)).map((p) => p.uid),
    ranks,
    rows,
  };
}
