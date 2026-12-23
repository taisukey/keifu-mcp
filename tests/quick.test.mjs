import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { profileOf, planViews } from "../keifu-quick.mjs";

/** One server process per conversation, as a host would use it:
 *  what quick holds must be there for the follow-up call. */
function converse(requests, file = "examples/sample-parts.json") {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", ["keifu-mcp.mjs", file]);
    let out = "";
    proc.stdout.on("data", (d) => { out += d; });
    proc.on("error", reject);
    proc.on("close", () => resolve(out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    for (const r of requests) proc.stdin.write(JSON.stringify(r) + "\n");
    proc.stdin.end();
  });
}
const call = (id, name, args) => ({
  jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args },
});
const blocks = (reply) => reply.result.content;
const summaryOf = (reply) => JSON.parse(blocks(reply).find((b) => b.type === "text" && b.text.startsWith('{"schema"')).text);
const pngOf = (reply) => blocks(reply).find((b) => b.type === "image");
const receiptOf = (reply) => JSON.parse(
  blocks(reply).find((b) => b.type === "text" && b.text.startsWith("keifu JSON:")).text.slice("keifu JSON:\n".length));

const TINY_CSV = [
  "parent,child,qty,name",
  "ENG,PST,1,Piston",
  "ENG,CRK,1,Crankshaft",
  "PST,RING,2,Piston ring",
].join("\n");

test("profileOf measures the shape propose ranks on", () => {
  const p = profileOf({
    nodes: [{ id: "a", day: 0 }, { id: "b" }, { id: "c" }],
    edges: [
      { from: "a", to: "b", qty: 3 },
      { from: "b", to: "c", missing: "unknown" },
    ],
  });
  assert.deepEqual(p, {
    nodes: 3, edges: 2, qty: true, missing_qty: true,
    days: true, depth: 2, roots: 1,
  });
});

test("planViews: an unknown view name is a named error", () => {
  assert.throws(
    () => planViews({ nodes: [{ id: "a" }], edges: [] }, "pie"),
    /tool quick needs "view" to be one of/);
});

test("quick: tiny CSV end to end — picture, consultation, receipt", async () => {
  const [q, stats] = await converse([
    call(1, "quick", { text: TINY_CSV }),
    call(2, "stats", {}),
  ]);
  assert.equal(q.result.isError, undefined);
  const png = pngOf(q);
  assert.ok(png, "PNG image block present");
  assert.equal(png.mimeType, "image/png");
  const summary = summaryOf(q);
  assert.equal(summary.schema, 1);
  assert.equal(summary.tool, "quick");
  assert.equal(summary.status, "ok");
  assert.equal(summary.input, "table");
  assert.equal(summary.nodes, 4);
  assert.equal(summary.edges, 3);
  assert.deepEqual(summary.issues, []);
  assert.equal(summary.mapping.parent, "parent");
  assert.equal(summary.held_as, "(session table)");
  // The consultation: quantities make Flow the pick; the picture
  // drawn here is the sheet, and the answer says both, plainly.
  assert.equal(summary.profile.qty, true);
  assert.equal(summary.profile.depth, 2);
  assert.equal(summary.chosen_view.view, "flow");
  assert.ok(summary.chosen_view.reasons.some((s) => /quantit/.test(s)));
  assert.equal(summary.candidates[0].view, "flow");
  assert.equal(summary.drawn_view, "sheet");
  assert.match(summary.view_note, /the picture in this answer is the sheet/);
  // The measurement rides along, in render_check's own shape.
  assert.ok(["ok", "findings"].includes(summary.render_check.status));
  assert.ok(Array.isArray(summary.render_check.findings));
  // The receipt: the exact keifu JSON the server produced.
  const receipt = receiptOf(q);
  assert.equal(receipt.grammar, 1);
  assert.equal(receipt.nodes.length, 4);
  assert.equal(receipt.edges.length, 3);
  assert.equal(receipt.edges.find((e) => e.from === "PST" && e.to === "RING").qty, 2);
  assert.equal(receipt.nodes.find((n) => n.id === "RING").label, "Piston ring");
  // Follow-up questions run against what quick held.
  assert.equal(JSON.parse(blocks(stats)[0].text).nodes, 4);
});

test("quick: JSON input without quantities chooses and draws the sheet", async () => {
  const data = {
    grammar: 1,
    nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
    edges: [{ from: "a", to: "b" }],
  };
  const [q] = await converse([call(1, "quick", { data })]);
  assert.equal(q.result.isError, undefined);
  assert.ok(pngOf(q), "PNG image block present");
  const summary = summaryOf(q);
  assert.equal(summary.input, "json");
  assert.equal(summary.chosen_view.view, "sheet");
  assert.equal(summary.drawn_view, "sheet");
  assert.equal(summary.view_note, undefined, "no note when the pick is the drawn view");
  assert.deepEqual(summary.not_recommended.map((a) => a.view), ["flow", "sankey"]);
  assert.deepEqual(receiptOf(q), data, "the receipt is the dataset as given");
});

test("quick: a named view overrides the ranking, and the answer says so", async () => {
  const [q] = await converse([call(1, "quick", { text: TINY_CSV, view: "tree" })]);
  assert.equal(q.result.isError, undefined);
  const summary = summaryOf(q);
  assert.equal(summary.chosen_view.view, "tree");
  assert.match(summary.chosen_view.reasons[0], /named by the caller/);
  assert.match(summary.chosen_view.render_with, /keifu-tui/);
  // The server's own ranking is still in the answer, unedited.
  assert.equal(summary.candidates[0].view, "flow");
  assert.equal(summary.drawn_view, "sheet");
});

test("quick: an ambiguous table returns the proposal and stops", async () => {
  const ambiguous = ["parent,from,child,qty", "A,B,C,1"].join("\n");
  const [q, stats] = await converse([
    call(1, "quick", { text: ambiguous }),
    call(2, "stats", {}),
  ]);
  assert.equal(q.result.isError, undefined);
  assert.equal(pngOf(q), undefined, "no picture when the mapping is unresolved");
  assert.equal(blocks(q).length, 1, "the proposal is the whole answer");
  const proposal = JSON.parse(blocks(q)[0].text);
  assert.equal(proposal.status, "needs_mapping");
  assert.equal(proposal.tool, "quick");
  assert.match(proposal.note, /sheet_from_table/);
  // Nothing was held: the startup file is still the default.
  assert.equal(JSON.parse(blocks(stats)[0].text).nodes, 8);
});

test("quick: an empty dataset is an honest no-fit, with no picture", async () => {
  const [q] = await converse([call(1, "quick", { data: { grammar: 1, nodes: [], edges: [] } })]);
  assert.equal(q.result.isError, undefined);
  assert.equal(pngOf(q), undefined);
  assert.equal(blocks(q).length, 1);
  const answer = JSON.parse(blocks(q)[0].text);
  assert.equal(answer.schema, 1);
  assert.equal(answer.tool, "quick");
  assert.equal(answer.status, "no-fit");
  assert.equal(answer.profile.nodes, 0);
  assert.ok(answer.missing[0].includes("nodes"));
});

test("quick: missing input and a malformed dataset are errors, not crashes", async () => {
  const [none, badData] = await converse([
    call(1, "quick", {}),
    call(2, "quick", { data: [1, 2, 3] }),
  ]);
  assert.equal(none.result.isError, true);
  assert.match(blocks(none)[0].text, /needs "text"/);
  assert.equal(badData.result.isError, true);
  assert.match(blocks(badData)[0].text, /"data" to be a keifu JSON object/);
});
