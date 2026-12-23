import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_TEXT_CHARS } from "../keifu-table.mjs";

/** One server process per conversation: session state (the held
 *  table) must persist across calls, exactly as a host would use it. */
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
const svgOf = (reply) => blocks(reply).find((b) => b.type === "resource");

const CLEAN_CSV = [
  "parent_code,child_code,qty,child_name",
  "ENG,PST,1,Piston",
  "ENG,CRK,1,Crankshaft",
  "PST,CLIP,2,Circlip",
  "CRK,CLIP,2,Circlip",
].join("\n");

test("sheet_from_table: clean CSV -> chart bundle, zero issues, session follow-up works", async () => {
  const [sheet, anc, stats] = await converse([
    call(1, "sheet_from_table", { text: CLEAN_CSV }),
    call(2, "ancestors", { id: "CLIP" }),
    call(3, "stats", {}),
  ]);
  assert.equal(sheet.result.isError, undefined);
  const png = pngOf(sheet);
  assert.ok(png, "PNG image block present (the face hosts display)");
  assert.equal(png.mimeType, "image/png");
  const pngBuf = Buffer.from(png.data, "base64");
  assert.equal(pngBuf.subarray(1, 4).toString(), "PNG");
  assert.ok(pngBuf.length > 1000, "PNG carries a real chart, not a stub");
  const svg = svgOf(sheet);
  assert.ok(svg, "SVG resource block present (the keepable original)");
  assert.equal(svg.resource.mimeType, "image/svg+xml");
  assert.ok(svg.resource.text.includes("<svg"));
  assert.ok(svg.resource.text.includes("Piston"));
  const summary = summaryOf(sheet);
  assert.equal(summary.status, "ok");
  assert.equal(summary.nodes, 4);
  assert.equal(summary.edges, 4);
  assert.deepEqual(summary.issues, []);
  assert.equal(summary.mapping.parent, "parent_code");
  assert.equal(summary.mapping.child_name, "child_name");
  assert.equal(summary.held_as, "(session table)");
  const jsonBlock = blocks(sheet).find((b) => b.type === "text" && b.text.startsWith("keifu JSON:"));
  const data = JSON.parse(jsonBlock.text.slice("keifu JSON:\n".length));
  assert.equal(data.grammar, 1);
  assert.equal(data.nodes.find((n) => n.id === "PST").label, "Piston");
  assert.equal(data.nodes.find((n) => n.id === "PST").meta.code, "PST");
  assert.equal(data.edges.find((e) => e.from === "PST" && e.to === "CLIP").qty, 2);
  const mermaid = blocks(sheet).find((b) => b.type === "text" && b.text.startsWith("Mermaid:"));
  assert.ok(mermaid.text.includes("flowchart TD"));
  // Follow-up questions run against the held table, not the startup file.
  const ancestors = JSON.parse(blocks(anc)[0].text);
  assert.deepEqual(ancestors.results.map((r) => r.id).sort(), ["CRK", "ENG", "PST"]);
  assert.equal(JSON.parse(blocks(stats)[0].text).nodes, 4);
});

test("sheet_from_table: ambiguous headers -> mapping proposal, nothing converted", async () => {
  const ambiguous = ["parent,from,child,qty", "A,B,C,1"].join("\n");
  const [sheet, stats] = await converse([
    call(1, "sheet_from_table", { text: ambiguous }),
    call(2, "stats", {}),
  ]);
  assert.equal(sheet.result.isError, undefined);
  assert.equal(pngOf(sheet), undefined, "no chart when the mapping is unresolved");
  const proposal = JSON.parse(blocks(sheet)[0].text);
  assert.equal(proposal.status, "needs_mapping");
  assert.deepEqual(proposal.candidates.parent.sort(), ["from", "parent"]);
  // The startup file is untouched: still its 8 nodes, not the table's.
  assert.equal(JSON.parse(blocks(stats)[0].text).nodes, 8);
  // And an explicit mapping settles it on the second call.
  const [settled] = await converse([
    call(1, "sheet_from_table", { text: ambiguous, mapping: { parent: "parent", child: "child", qty: "qty" } }),
  ]);
  assert.equal(summaryOf(settled).status, "ok");
  assert.equal(summaryOf(settled).nodes, 2); // A (parent) and C (child); the "from" column stays unused
});

test("sheet_from_table: cycle CSV -> issues reported alongside the chart", async () => {
  const cycle = ["parent,child", "A,B", "B,C", "C,A"].join("\n");
  const [sheet] = await converse([call(1, "sheet_from_table", { text: cycle })]);
  assert.equal(sheet.result.isError, undefined);
  assert.ok(pngOf(sheet), "chart is still returned");
  const summary = summaryOf(sheet);
  assert.equal(summary.status, "ok");
  assert.equal(summary.issues.length, 1);
  assert.equal(summary.issues[0].kind, "cycle");
  assert.match(summary.issues[0].text, /cycle: (A|B|C) -> (A|B|C) -> (A|B|C) -> \1/);
});

test("sheet_from_table: TSV with Japanese headers", async () => {
  const tsv = ["親品番\t子品番\t数量\t品名", "ENG-1\tPST-1\t2\tピストン", "ENG-1\tCYL-1\t1\tシリンダ"].join("\n");
  const [sheet] = await converse([call(1, "sheet_from_table", { text: tsv })]);
  assert.equal(sheet.result.isError, undefined);
  const summary = summaryOf(sheet);
  assert.equal(summary.status, "ok");
  assert.deepEqual(summary.issues, []);
  assert.equal(summary.mapping.parent, "親品番");
  assert.equal(summary.mapping.child_name, "品名");
  assert.ok(svgOf(sheet).resource.text.includes("ピストン"));
});

test("sheet_from_table: oversized paste is rejected with the limit named", async () => {
  const big = "parent,child\n" + "A,B\n".repeat(MAX_TEXT_CHARS);
  const [sheet] = await converse([call(1, "sheet_from_table", { text: big })]);
  assert.equal(sheet.result.isError, true);
  assert.match(blocks(sheet)[0].text, new RegExp(`limit ${MAX_TEXT_CHARS}`));
});

test("from_table converts and holds; render then draws the held lineage", async () => {
  const [conv, render] = await converse([
    call(1, "from_table", { text: CLEAN_CSV }),
    call(2, "render", {}),
  ]);
  assert.equal(pngOf(conv), undefined, "from_table alone returns no chart");
  const summary = summaryOf(conv);
  assert.equal(summary.status, "ok");
  assert.equal(summary.nodes, 4);
  assert.ok(pngOf(render), "render draws what from_table held");
  assert.equal(summaryOf(render).nodes, 4);
});

test("sheet_from_table: table file input is confined to the served directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "keifu-sheet-"));
  const served = join(root, "served");
  mkdirSync(served);
  writeFileSync(join(served, "data.json"),
    JSON.stringify({ grammar: 1, nodes: [{ id: "a", label: "A" }], edges: [] }));
  writeFileSync(join(served, "parts.csv"), CLEAN_CSV);
  writeFileSync(join(root, "outside.csv"), CLEAN_CSV);
  const [inside, escape] = await converse([
    call(1, "sheet_from_table", { file: "parts.csv" }),
    call(2, "sheet_from_table", { file: "../outside.csv" }),
  ], join(served, "data.json"));
  assert.equal(summaryOf(inside).status, "ok");
  assert.equal(summaryOf(inside).nodes, 4);
  assert.equal(escape.result.isError, true);
  assert.match(blocks(escape)[0].text, /inside the served data directory/);
});

test("sheet_from_table: keifu JSON handed over as data -> chart bundle, the dataset returns as the receipt", async () => {
  const dataset = {
    grammar: 1,
    nodes: [
      { id: "ENG", label: "Engine", meta: { code: "ENG" } },
      { id: "PST", label: "Piston", meta: { code: "PST" } },
      { id: "CRK", label: "Crankshaft", meta: { code: "CRK" } },
    ],
    edges: [
      { from: "ENG", to: "PST", qty: 1 },
      { from: "ENG", to: "CRK", qty: 1 },
    ],
  };
  const [sheet, stats] = await converse([
    call(1, "sheet_from_table", { data: dataset }),
    call(2, "stats", {}),
  ]);
  assert.equal(sheet.result.isError, undefined);
  assert.ok(pngOf(sheet), "PNG image block present");
  const summary = summaryOf(sheet);
  assert.equal(summary.status, "ok");
  assert.equal(summary.tool, "sheet_from_table");
  assert.equal(summary.input, "json");
  assert.equal(summary.nodes, 3);
  assert.equal(summary.edges, 2);
  assert.deepEqual(summary.issues, []);
  assert.equal(summary.held_as, "(session table)");
  // The receipt: the answer carries the dataset itself, unchanged.
  const jsonBlock = blocks(sheet).find((b) => b.type === "text" && b.text.startsWith("keifu JSON:"));
  assert.deepEqual(JSON.parse(jsonBlock.text.slice("keifu JSON:\n".length)), dataset);
  // Follow-up questions run against the held dataset, not the startup file.
  assert.equal(JSON.parse(blocks(stats)[0].text).nodes, 3);
});

test("sheet_from_table: data together with a table is refused, as is malformed or empty data", async () => {
  const [both, malformed, empty] = await converse([
    call(1, "sheet_from_table", { text: CLEAN_CSV, data: { grammar: 1, nodes: [{ id: "A", label: "A" }], edges: [] } }),
    call(2, "sheet_from_table", { data: { nodes: "not-an-array" } }),
    call(3, "sheet_from_table", { data: { grammar: 1, nodes: [], edges: [] } }),
  ]);
  assert.equal(both.result.isError, true);
  assert.match(blocks(both)[0].text, /not both/);
  assert.equal(malformed.result.isError, true);
  assert.match(blocks(malformed)[0].text, /keifu JSON object with "nodes" and "edges" arrays/);
  assert.equal(empty.result.isError, true);
  assert.match(blocks(empty)[0].text, /has no nodes/);
});
