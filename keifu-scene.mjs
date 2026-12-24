/**
 * keifu-scene — the counterexample layer of keifu-mcp.
 *
 * issues() names a data problem; render_check names a picture
 * problem. A name alone asks the reader to take the check's word
 * for it. This module returns the scene the name is about: the
 * smallest piece of the caller's own data that contains the
 * flagged edge, node or problem, cut so it can be handed back
 * to render (or to sheet_from_table's "data") and drawn on its
 * own — the counterexample replayed, not just claimed.
 *
 * A finding's scene keeps every ancestor of the involved nodes,
 * with the edges among them: depth in the layered layout is the
 * longest path from a root, and every such path runs through
 * ancestors only, so the scene assigns the flagged nodes the
 * same depths they have in the full chart. Scenes are subsets
 * of the caller's data, node and edge objects unchanged;
 * nothing is invented, and a problem kind with no scene returns
 * null rather than a dressed-up guess.
 */

/** Every node that can reach one of the involved ids, the
 *  involved ids included. Edges naming a node that does not
 *  exist lead nowhere and are ignored. */
function ancestorClosure(data, involved) {
  const ids = new Set(data.nodes.map((n) => n.id));
  const parents = new Map();
  for (const e of data.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    if (!parents.has(e.to)) parents.set(e.to, []);
    parents.get(e.to).push(e.from);
  }
  const keep = new Set();
  const walk = [...involved];
  while (walk.length) {
    const id = walk.pop();
    if (keep.has(id) || !ids.has(id)) continue;
    keep.add(id);
    for (const p of parents.get(id) ?? []) walk.push(p);
  }
  return keep;
}

/** The kept nodes (first entry per id, in the data's order) with
 *  the given edges. */
function cut(data, keep, edges) {
  const seen = new Set();
  const nodes = [];
  for (const n of data.nodes) {
    if (keep.has(n.id) && !seen.has(n.id)) {
      seen.add(n.id);
      nodes.push(n);
    }
  }
  return { nodes, edges };
}

/** The scene one render_check finding is about: the flagged
 *  edge, the node it names (when it names one), and every
 *  ancestor of those nodes. */
export function sceneForFinding(data, finding) {
  const involved = [finding.edge.from, finding.edge.to];
  if (finding.node) involved.push(finding.node);
  const keep = ancestorClosure(data, involved);
  const edges = data.edges.filter((e) => keep.has(e.from) && keep.has(e.to));
  return cut(data, keep, edges);
}

/** The scene one validate() problem is about, or null when the
 *  problem kind carries no scene. */
export function sceneForProblem(data, problem) {
  if (problem.kind === "duplicate-id") {
    // The duplicated entries themselves are the counterexample;
    // edges naming the id are ambiguous, so none are claimed.
    return { nodes: data.nodes.filter((n) => n.id === problem.id), edges: [] };
  }
  if (problem.kind === "dangling-edge") {
    const ids = new Set(data.nodes.map((n) => n.id));
    const keep = new Set([problem.from, problem.to].filter((id) => ids.has(id)));
    const edge = data.edges.find((e) => e.from === problem.from && e.to === problem.to);
    return cut(data, keep, edge ? [edge] : []);
  }
  if (problem.kind === "cycle") {
    const keep = new Set(problem.path);
    const edges = [];
    for (let i = 0; i + 1 < problem.path.length; i++) {
      const e = data.edges.find((x) => x.from === problem.path[i] && x.to === problem.path[i + 1]);
      if (e && !edges.includes(e)) edges.push(e);
    }
    return cut(data, keep, edges);
  }
  return null;
}
