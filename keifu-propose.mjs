/**
 * keifu-propose — the consultation layer of keifu-mcp.
 *
 * Until now the caller had to arrive with the view already chosen:
 * the server executed and grammar-checked, but never advised. The
 * `propose` tool answers the question before the drawing — "given
 * data shaped like this, which of the family's views fits, and
 * why?" — from a small structured profile of the caller's data
 * (counts and shape, never the data itself).
 *
 * The rules are deterministic and read straight off the profile:
 * no model is consulted, the same profile always earns the same
 * answer, and every candidate carries the reasons that scored it.
 * Views the profile rules out are named too, with the reason — a
 * consultation that only lists winners hides half of its work.
 * When nothing fits, the answer says so and names what is missing
 * instead of dressing up a bad fit.
 *
 * The draft grammar returned for the top candidate is a template:
 * a handful of placeholder nodes showing the grammar features that
 * view leans on (quantities for Flow/Sankey, days for day sets, a
 * missing qty where the profile says quantities are undecided).
 * It is a shape to refine, never the caller's data invented.
 */

/** The family's views, in the order ties break. render_with names
 *  the surface that draws the view, so the caller learns where the
 *  recommendation is carried out — this server renders the sheet
 *  itself; the other views live in the keifu browser viewer, and
 *  diff is this server's own tool. RENDER_WITH is exported so
 *  keifu-quick.mjs can name where a caller-chosen view is drawn. */
const VIEW_ORDER = ["diff", "flow", "sankey", "sheet", "matrix", "tree", "cards"];
export const RENDER_WITH = {
  diff: "keifu-mcp: the diff tool (two files in one directory)",
  flow: "keifu (browser viewer): the Flow view",
  sankey: "keifu (browser viewer): the Sankey view",
  sheet: "keifu-mcp: the render tool (also the keifu browser viewer)",
  matrix: "keifu (browser viewer): the Matrix view",
  tree: "keifu (browser viewer): the Tree view, or keifu-tui in the terminal",
  cards: "keifu (browser viewer): the Cards view",
};

function intArg(profile, name, { required = false, min } = {}) {
  const v = profile?.[name];
  if (v === undefined) {
    if (required) throw new Error(`tool propose needs integer argument "${name}"`);
    return undefined;
  }
  if (!Number.isInteger(v) || (min !== undefined && v < min))
    throw new Error(`tool propose needs integer "${name}" >= ${min}`);
  return v;
}

/** A small grammar skeleton for the recommended view, showing the
 *  features that view leans on. Placeholder ids throughout. */
function draftFor(view, { qty, missing, days }) {
  const nodes = [
    { id: "root", label: "Root", kind: "root" },
    { id: "a", label: "Part A" },
    { id: "b", label: "Part B" },
    { id: "a1", label: "Sub-part A1" },
  ];
  const edges = [];
  const e = (from, to, extra = {}) => edges.push({ from, to, ...extra });
  if (view === "flow" || view === "sankey") {
    e("root", "a", { qty: 30, ...(days ? { day: 0 } : {}) });
    e("root", "b", { qty: 12, ...(days ? { day: 0 } : {}) });
    e("a", "a1", { qty: 30, ...(days ? { day: 1 } : {}) });
    if (missing) e("b", "a1", { missing: "unknown" });
  } else {
    e("root", "a", { qty: 1 });
    e("root", "b", { qty: 2 });
    e("a", "a1", { qty: 3 });
  }
  return { grammar: 1, nodes, edges };
}

const NEXT_STEP = {
  diff: "Keep the two revisions as two keifu JSON files in one directory, serve one of them, and call diff with the other as other_file.",
  flow: "Refine the draft into your data, open it in the keifu browser viewer and choose the Flow view. Quantities on the edges size the bands; a day on an edge puts it in that day's set.",
  sankey: "Refine the draft into your data, open it in the keifu browser viewer and choose the Sankey view. Quantities on the edges are what flows.",
  sheet: "Refine the draft into your data and call render to draw it here — or sheet_from_table if your data is still a parent-child table.",
  matrix: "Refine the draft into your data, open it in the keifu browser viewer and choose the Matrix view: parents down the side, children across the top.",
  tree: "Refine the draft into your data and open it in the keifu browser viewer (Tree view) or keifu-tui; call render here when a flat chart is enough.",
  cards: "Refine the draft into your data, open it in the keifu browser viewer and choose the Cards view to browse the set one item at a time.",
};

/** Answer a data profile with ranked view candidates. Throws a
 *  named error on a malformed profile, in the server's style. */
export function propose(profile) {
  if (profile === null || typeof profile !== "object" || Array.isArray(profile))
    throw new Error("tool propose needs a profile object");
  const nodes = intArg(profile, "nodes", { required: true, min: 0 });
  const edges = intArg(profile, "edges", { required: true, min: 0 });
  const depth = intArg(profile, "depth", { min: 0 });
  const roots = intArg(profile, "roots", { min: 1 });
  const revisions = intArg(profile, "revisions", { min: 1 }) ?? 1;
  const qty = profile.qty === true;
  const missing = profile.missing_qty === true;
  const days = profile.days === true;
  const goal = typeof profile.goal === "string" ? profile.goal : undefined;

  const echo = {
    nodes, edges,
    ...(depth !== undefined ? { depth } : {}),
    ...(roots !== undefined ? { roots } : {}),
    qty, missing_qty: missing, days, revisions,
    ...(goal !== undefined ? { goal } : {}),
  };

  if (nodes === 0) {
    return {
      schema: 1, tool: "propose", status: "no-fit", profile: echo,
      candidates: [], not_recommended: [],
      missing: ["nodes: every view draws nodes; a profile with no nodes has nothing to propose for"],
      draft: null,
      next_step: "Describe the things first — once there are nodes (and the edges between them), propose can rank the views.",
    };
  }

  const scores = new Map();
  const add = (view, score, reason) => {
    const c = scores.get(view) ?? { view, score: 0, reasons: [] };
    c.score += score;
    c.reasons.push(reason);
    scores.set(view, c);
  };
  const against = [];
  const ruleOut = (view, reason) => against.push({ view, reason });

  if (revisions >= 2)
    add("diff", 100, "two or more revisions exist: diff names what was added, removed and changed instead of asking a person to compare two pictures");

  if (edges === 0) {
    add("cards", 30, "no edges: nothing hangs from anything, so a browsable set of cards is the one view that still reads");
    for (const v of ["sheet", "tree", "matrix", "flow", "sankey"])
      ruleOut(v, "draws a lineage, and a lineage needs edges; with none, every node stands alone");
  } else {
    add("sheet", 20, "the general lineage picture: every node and edge in one layered chart");
    if (nodes > 600)
      add("sheet", -10, "past 600 nodes the chart's PNG is skipped (the SVG and Mermaid still carry it), so the sheet reads as text first");
    if (qty) {
      add("flow", 40, "edges carry quantities: Flow bands are sized by qty, roll up per node, and leave an undecided qty out of the totals");
      add("sankey", 35, "edges carry quantities: a Sankey follows where the quantity goes, split by split");
      if (missing)
        add("flow", 10, "some quantities are not decided yet: Flow draws those as striped bands marked as unknown instead of silently counting them");
      if (nodes > 200)
        add("sankey", -15, "at this many nodes the Sankey's labels crowd; Flow keeps the same quantities readable");
    } else {
      ruleOut("flow", "Flow bands are sized by edge quantities; without them every band is the same width and the view says nothing");
      ruleOut("sankey", "a Sankey moves quantities; edges without qty give it nothing to move");
    }
    if (days)
      add("flow", 25, "the data carries days: Flow can switch the picture per day set, so change over time stays in one figure");
    if (depth !== undefined && depth <= 2 && nodes >= 4)
      add("matrix", 30, "a shallow composition (depth 2 or less): the matrix reads parents against children at a glance, quantities in the cells");
    if (depth !== undefined && depth > 3)
      ruleOut("matrix", "deeper than one composition step: the matrix shows a single parent-child step and the rest of the depth falls off it");
    if (depth !== undefined && depth >= 4)
      add("tree", 30, "a deep lineage: the tree unfolds level by level, without the crossing lines a flat chart collects");
    if (nodes >= 50)
      add("cards", 25, "many nodes: cards make the set browsable one item at a time, which a single chart stops being");
  }

  const candidates = [...scores.values()]
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || VIEW_ORDER.indexOf(a.view) - VIEW_ORDER.indexOf(b.view))
    .map((c) => ({ ...c, render_with: RENDER_WITH[c.view] }));

  const top = candidates[0];
  return {
    schema: 1, tool: "propose", status: "ok", profile: echo,
    candidates,
    not_recommended: against,
    draft: top ? draftFor(top.view, { qty, missing, days }) : null,
    draft_note: top
      ? "A template for the top candidate: placeholder ids and labels, showing the grammar features that view leans on. Refine it into your data; it is not your data."
      : undefined,
    next_step: top ? NEXT_STEP[top.view] : "No view fits this profile yet.",
  };
}
