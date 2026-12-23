/**
 * keifu-quick — the minimal front door of keifu-mcp.
 *
 * propose consults on a described profile, sheet_from_table
 * converts with an explicit mapping held up for inspection,
 * render draws what is already loaded. quick is the door for the
 * caller who has data and nothing else decided: hand over a table
 * or a keifu JSON dataset, and the server does the rest in one
 * call — profile the data (profileOf), let propose rank the
 * family's views for that shape, draw the chart, measure it.
 *
 * Two honesty rules keep the door from becoming a black box.
 * First, nothing is guessed: a table whose parent/child columns
 * cannot be resolved returns the conversion layer's mapping
 * proposal and stops — quick takes no mapping argument, so the
 * caller settles it at sheet_from_table, the explicit entrance.
 * Second, everything the server decided travels in the answer:
 * the profile it measured, the chosen view with propose's
 * reasons, and the keifu JSON the server produced, verbatim, as
 * a receipt the caller can keep, correct and hand back.
 *
 * The picture quick draws is the sheet — the one view this server
 * renders. When the pick (propose's, or the caller's own "view")
 * is another view, the answer says so and names where that view
 * is drawn (render_with); the receipt is that view's input.
 * Claiming the sheet was the chosen view when it was not would
 * be the quiet kind of misdirection this server does not make.
 */
import { propose, RENDER_WITH } from "./keifu-propose.mjs";
import { layoutChart } from "./keifu-render.mjs";

/** The family's views, in propose's tie-break order. */
export const VIEWS = Object.keys(RENDER_WITH);

/** The data profile propose ranks on, measured from the data
 *  itself: counts, whether edges carry quantities or undecided
 *  quantities, whether anything (node or edge) carries a day,
 *  the depth of the renderer's own layering, and how many roots
 *  stand alone. roots is omitted when a cycle leaves none:
 *  propose reads an absent field as "not known", which is the
 *  truth there. Depth comes from layoutChart, so the profile's
 *  depth is the drawn chart's depth, not a second opinion. */
export function profileOf(data) {
  const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
  const edges = Array.isArray(data?.edges) ? data.edges : [];
  const targets = new Set(edges.map((e) => e?.to));
  const roots = nodes.filter((n) => !targets.has(n?.id)).length;
  return {
    nodes: nodes.length,
    edges: edges.length,
    qty: edges.some((e) => e != null && e.qty !== undefined && e.qty !== null &&
      Number.isFinite(Number(e.qty))),
    missing_qty: edges.some((e) => !!e?.missing),
    days: nodes.some((n) => n?.day !== undefined) || edges.some((e) => e?.day !== undefined),
    depth: layoutChart({ nodes, edges }).maxDepth,
    ...(roots > 0 ? { roots } : {}),
  };
}

/** Decide the view for one dataset: propose's ranking, or the
 *  caller's named view when given. Returns { status: "no-fit",
 *  profile, missing, next_step } when the data has nothing to
 *  draw; otherwise { status: "ok", profile, answer, chosen },
 *  where answer is propose's full reply (candidates and the
 *  ruled-out views ride along, so the consultation stays
 *  inspectable) and chosen is { view, reasons, render_with },
 *  with the ranking's score when propose made the pick. Throws
 *  a named error on an unknown view name. */
export function planViews(data, view) {
  if (view !== undefined && (typeof view !== "string" || !VIEWS.includes(view)))
    throw new Error(`tool quick needs "view" to be one of: ${VIEWS.join(", ")}`);
  const profile = profileOf(data);
  const answer = propose(profile);
  if (answer.status === "no-fit")
    return { status: "no-fit", profile, missing: answer.missing, next_step: answer.next_step };
  const top = answer.candidates[0];
  const chosen = view !== undefined
    ? {
        view,
        reasons: ["named by the caller: the \"view\" argument overrides the server's ranking"],
        render_with: RENDER_WITH[view],
      }
    : { view: top.view, score: top.score, reasons: top.reasons, render_with: top.render_with };
  return { status: "ok", profile, answer, chosen };
}
