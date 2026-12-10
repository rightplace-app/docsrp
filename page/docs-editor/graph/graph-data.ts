// Graph data of the Docs 2D graph (Obsidian design Step 4). For now only the generated sample used by the
// 4.0 parity check: N notes with preferential-attachment links (a few hub notes, like real vaults),
// copied from the research demo (obsidian-benchmark-research.md section 6, scratch demo data.js).

export interface GraphNode {
  id: string;
  group: number;
  /** Number of links to and from the note. */
  deg: number;
}

export interface GraphLink {
  source: string;
  target: string;
}

export interface GraphData {
  nodes: GraphNode[];
  links: GraphLink[];
}

export const GROUP_COLORS = ["#7c6cf2", "#3ba272", "#e0a23b", "#e05b5b", "#3b8fe0", "#c45bd6", "#7a8a99"] as const;

/** Deterministic: the same `n` and `seed` always give the same graph, so two machines compare like with like. */
export function makeSampleGraph(n: number, linksPer = 2, seed = 7): GraphData {
  let state = seed;
  const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const targets: number[] = [];
  for (let i = 0; i < n; i += 1) {
    nodes.push({ id: `note-${i}`, group: i % GROUP_COLORS.length, deg: 0 });
    const count = i === 0 ? 0 : Math.min(i, linksPer);
    for (let j = 0; j < count; j += 1) {
      const target = targets.length ? targets[Math.floor(random() * targets.length)] : 0;
      links.push({ source: `note-${i}`, target: `note-${target}` });
      targets.push(target);
    }
    targets.push(i);
  }
  for (const link of links) {
    nodes[Number(link.source.slice(5))].deg += 1;
    nodes[Number(link.target.slice(5))].deg += 1;
  }
  return { nodes, links };
}
