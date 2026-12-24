/**
 * keifu-check — the measurement layer of keifu-mcp.
 *
 * issues() (in the keifu-tui core) checks the data and the grammar.
 * It cannot see the picture. This module measures the picture the
 * server's own renderer (keifu-render.mjs) draws, from the same
 * layout and the same text-width estimate the renderer sizes its
 * boxes with, and returns what only appears once a figure exists:
 *
 *   edge-crosses-node        an edge's line passes through the box
 *                            of a node that is neither its parent
 *                            nor its child (possible when an edge
 *                            spans more than one layer)
 *   edge-label-overlaps-node an edge's qty / missing label lands
 *                            on a node's box
 *   edge-label-outside-canvas an edge's label runs past the edge
 *                            of the canvas and is clipped
 *
 * Only what the layout geometry supports is measured. Node labels
 * are not reported: the renderer sizes each box from the label's
 * estimated width, so a node label cannot overflow its own box in
 * this layout, and claiming otherwise would be inventing a
 * measurement. Text widths use the renderer's estimate (a wide
 * glyph is one em, the rest 0.56 em) — findings are stated in
 * those terms, as estimates, never as font truth.
 *
 * The measurement also knows when it cannot stand: when the data
 * breaks the layout it measures (layoutBreakingProblems below),
 * render_check answers "undecided" with the reasons instead of a
 * verdict — the checking side of the grammar's missing. A
 * judgement the data cannot support is not fabricated.
 */
import { layoutChart, textWidth, edgeLabel, FONT_SIZE, BOX_H } from "./keifu-render.mjs";

const LABEL_FONT = 11;
const round1 = (v) => Math.round(v * 10) / 10;

/** Where a segment enters a box, or null. Slab method; the segment
 *  is (x1,y1)-(x2,y2), the box {x0,x1,y0,y1}. Returns the entry
 *  point (the start point if it begins inside). */
function segmentEntry(x1, y1, x2, y2, box) {
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  if (!clip(-dx, x1 - box.x0) || !clip(dx, box.x1 - x1) ||
      !clip(-dy, y1 - box.y0) || !clip(dy, box.y1 - y1)) return null;
  if (t0 > t1) return null;
  return { x: round1(x1 + t0 * dx), y: round1(y1 + t0 * dy) };
}

const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Measure the rendered chart of one lineage. Returns a list of
 *  findings (empty when the picture is clean). Dangling edges are
 *  skipped: with no box at one end there is no geometry, and the
 *  data problem itself is issues() territory, already reported. */
export function checkChart(data) {
  const { pos, width } = layoutChart(data);
  const cx = (id) => pos.get(id).x + width / 2;
  const boxOf = (id) => {
    const p = pos.get(id);
    return { x0: cx(id) - p.w / 2, x1: cx(id) + p.w / 2, y0: p.y, y1: p.y + BOX_H, depth: p.depth };
  };
  const boxes = new Map(data.nodes.map((n) => [n.id, boxOf(n.id)]));
  const findings = [];

  for (const e of data.edges) {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) continue;
    const x1 = cx(e.from), y1 = a.y + BOX_H;
    const x2 = cx(e.to), y2 = b.y - 2;

    // An edge spanning layers can cross the boxes between them.
    if (b.depth > a.depth + 1) {
      for (const n of data.nodes) {
        if (n.id === e.from || n.id === e.to) continue;
        const p = pos.get(n.id);
        if (!p || p.depth <= a.depth || p.depth >= b.depth) continue;
        const at = segmentEntry(x1, y1, x2, y2, boxes.get(n.id));
        if (at) findings.push({ kind: "edge-crosses-node", edge: { from: e.from, to: e.to }, node: n.id, at });
      }
    }

    // The edge's own label, where the renderer puts it: midpoint,
    // 4px right, baseline at the midpoint height, 11px text.
    const lab = edgeLabel(e);
    if (lab) {
      const mx = (x1 + x2) / 2, my = (y1 + b.y) / 2;
      const w = textWidth(lab) * (LABEL_FONT / FONT_SIZE);
      const labelBox = { x0: mx + 4, x1: mx + 4 + w, y0: my - LABEL_FONT, y1: my + 3 };
      if (labelBox.x1 > width)
        findings.push({
          kind: "edge-label-outside-canvas", edge: { from: e.from, to: e.to }, label: lab,
          extends_to: round1(labelBox.x1), canvas_width: width,
        });
      for (const n of data.nodes) {
        if (overlaps(labelBox, boxes.get(n.id)))
          findings.push({ kind: "edge-label-overlaps-node", edge: { from: e.from, to: e.to }, label: lab, node: n.id });
      }
    }
  }
  return findings;
}

/** The validate() problems that break the layout the measurement
 *  stands on. A duplicated id makes two nodes share one box in
 *  the layout's maps, so no measurement can say which node it
 *  measured; a cycle's nodes sit on a fallback layer the grammar
 *  does not define, so their depths — and every crossing or
 *  label position derived from them — are not the data's. When
 *  either is present, render_check returns these as the reasons
 *  for an "undecided" answer instead of findings. A dangling
 *  edge is deliberately not here: it has no geometry, the drawn
 *  rest still measures as drawn, and the problem itself is
 *  issues() territory, already reported. */
export function layoutBreakingProblems(problems) {
  return problems.filter((p) => p.kind === "duplicate-id" || p.kind === "cycle");
}
