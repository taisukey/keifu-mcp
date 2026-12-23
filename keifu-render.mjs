/**
 * keifu-render — a small deterministic layered layout for keifu data,
 * rendered to SVG text and (via @resvg/resvg-js, the one raster
 * dependency, used only here) to PNG.
 *
 * Why both: the 2026-12-21 spike (SPIKE.md) showed no major MCP host
 * paints SVG image content in the conversation, while PNG is shown
 * reliably. So the PNG is the display face and the SVG rides along as
 * the keepable, editable original. Layout is layered top-down: depth
 * is the longest path from a root (Kahn topological order; nodes left
 * over by a cycle are placed on a final layer, so broken data still
 * renders and the issues list explains it). Ordering inside a layer
 * follows first appearance, then parent position — same input, same
 * picture, every time. Written for this repo; ohgi's browser renderer
 * is not imported (seat separation).
 */

export const FONT_SIZE = 13;
export const BOX_H = 30;
const PAD_X = 11;
const GAP_X = 24;
const GAP_Y = 48;
const MARGIN = 16;
/** Above this many nodes the chart is returned as SVG + Mermaid only. */
export const MAX_PNG_NODES = 600;

/** Display width of a label in px at FONT_SIZE: wide (CJK) glyphs take
 *  a full em, the rest roughly 0.56 em. An estimate for box sizing —
 *  the SVG text itself is drawn by the viewer's real font metrics. */
const WIDE_RANGES = [
  [0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f9ff],
  [0x20000, 0x3fffd],
];
export function textWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    const wide = WIDE_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
    w += wide ? FONT_SIZE : FONT_SIZE * 0.56;
  }
  return w;
}

const escXml = (t) => String(t ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

/** The label drawn on an edge: a missing qty by its reason, a qty
 *  other than 1 as "xN", otherwise nothing. Shared with the
 *  post-render check (keifu-check.mjs), which measures the same
 *  label this renderer draws. */
export function edgeLabel(e) {
  const q = Number(e.qty);
  return e.missing ? `? (${e.missing})` : Number.isFinite(q) && q !== 1 ? `x${q}` : "";
}

/** Layered positions: Map id -> { x, y, depth, w } (x/y = box centre /
 *  top), plus the canvas size. Deterministic for a given input. */
export function layoutChart(data) {
  const ids = data.nodes.map((n) => n.id);
  const order = new Map(ids.map((id, i) => [id, i]));
  const children = new Map(ids.map((id) => [id, []]));
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const e of data.edges) {
    if (!children.has(e.from) || !indegree.has(e.to)) continue;
    children.get(e.from).push(e.to);
    indegree.set(e.to, indegree.get(e.to) + 1);
  }
  // Kahn longest-path layering; the queue stays in first-appearance
  // order so ties never depend on hash or timing.
  const depth = new Map();
  const queue = ids.filter((id) => indegree.get(id) === 0);
  const pending = new Map(indegree);
  while (queue.length) {
    const v = queue.shift();
    const dv = depth.get(v) ?? 0;
    depth.set(v, dv);
    for (const w of children.get(v)) {
      depth.set(w, Math.max(depth.get(w) ?? 0, dv + 1));
      pending.set(w, pending.get(w) - 1);
      if (pending.get(w) === 0) {
        const at = queue.findIndex((q) => order.get(q) > order.get(w));
        if (at < 0) queue.push(w); else queue.splice(at, 0, w);
      }
    }
  }
  // Nodes a cycle kept out of the topological order: one last layer,
  // in first-appearance order. Their edges may run sideways — the
  // issues list returned with the chart says why.
  let maxDepth = Math.max(0, ...depth.values());
  for (const id of ids) if (!depth.has(id)) depth.set(id, ++maxDepth);
  const layers = new Map();
  for (const id of ids) {
    const d = depth.get(id);
    if (!layers.has(d)) layers.set(d, []);
    layers.get(d).push(id);
  }
  // One ordering pass: children follow their first parent's position
  // in the layer above, which untangles most crossings.
  const labelOf = new Map(data.nodes.map((n) => [n.id, n.label ?? n.id]));
  const widths = new Map(ids.map((id) => [id, Math.ceil(textWidth(labelOf.get(id))) + PAD_X * 2]));
  const pos = new Map();
  const sortedDepths = [...layers.keys()].sort((a, b) => a - b);
  let canvasW = 0;
  for (const d of sortedDepths) {
    const layer = layers.get(d);
    const firstParentX = (id) => {
      const ps = data.edges.filter((e) => e.to === id && pos.has(e.from));
      return ps.length ? Math.min(...ps.map((e) => pos.get(e.from).x)) : Infinity;
    };
    layer.sort((a, b) => (firstParentX(a) - firstParentX(b)) || (order.get(a) - order.get(b)));
    const total = layer.reduce((s, id) => s + widths.get(id), 0) + GAP_X * (layer.length - 1);
    canvasW = Math.max(canvasW, total);
    let x = -total / 2;
    for (const id of layer) {
      const w = widths.get(id);
      pos.set(id, { x: x + w / 2, y: MARGIN + d * (BOX_H + GAP_Y), depth: d, w });
      x += w + GAP_X;
    }
  }
  const height = MARGIN * 2 + (maxDepth + 1) * BOX_H + maxDepth * GAP_Y;
  return { pos, width: Math.ceil(canvasW + MARGIN * 2), height, maxDepth };
}

/** Render keifu data to a standalone SVG string. */
export function renderSvg(data) {
  const { pos, width, height } = layoutChart(data);
  const labelOf = new Map(data.nodes.map((n) => [n.id, n.label ?? n.id]));
  const cx = (id) => pos.get(id).x + width / 2;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#78716c"/></marker></defs>`,
  ];
  for (const e of data.edges) {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) continue;
    out.push(`<line x1="${cx(e.from)}" y1="${a.y + BOX_H}" x2="${cx(e.to)}" y2="${b.y - 2}" stroke="#78716c" stroke-width="1.2" marker-end="url(#arr)"/>`);
    const lab = edgeLabel(e);
    if (lab) {
      const mx = (cx(e.from) + cx(e.to)) / 2, my = (a.y + BOX_H + b.y) / 2;
      out.push(`<text x="${mx + 4}" y="${my}" font-size="11" fill="#b45309" font-family="sans-serif">${escXml(lab)}</text>`);
    }
  }
  for (const n of data.nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    out.push(`<rect x="${p.x + width / 2 - p.w / 2}" y="${p.y}" width="${p.w}" height="${BOX_H}" rx="6" fill="#fafaf9" stroke="#57534e"/>`);
    out.push(`<text x="${cx(n.id)}" y="${p.y + BOX_H / 2 + FONT_SIZE * 0.36}" font-size="${FONT_SIZE}" fill="#1c1917" text-anchor="middle" font-family="sans-serif">${escXml(labelOf.get(n.id))}</text>`);
  }
  out.push("</svg>");
  return { svg: out.join("\n"), width, height };
}

let resvgMod;
/** Rasterize an SVG string to a PNG buffer. The only place the
 *  @resvg/resvg-js dependency is touched; zoom targets a readable
 *  chat size without letting a wide chart explode. */
export async function svgToPng(svg, width) {
  resvgMod ??= await import("@resvg/resvg-js");
  const zoom = Math.min(2, Math.max(0.5, 1200 / Math.max(width, 1)));
  const resvg = new resvgMod.Resvg(svg, {
    fitTo: { mode: "zoom", value: zoom },
    font: { loadSystemFonts: true, defaultFontFamily: "sans-serif" },
    background: "#ffffff",
  });
  return Buffer.from(resvg.render().asPng());
}

/** The full chart bundle for one lineage: SVG always; PNG unless the
 *  lineage is too large to rasterize usefully. */
export async function renderChart(data) {
  const { svg, width, height } = renderSvg(data);
  if (data.nodes.length > MAX_PNG_NODES)
    return { svg, width, height, png: null, pngNote: `PNG skipped: ${data.nodes.length} nodes exceed the ${MAX_PNG_NODES}-node raster limit; the SVG and Mermaid carry the chart` };
  const png = await svgToPng(svg, width);
  return { svg, width, height, png, pngNote: null };
}
