import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkChart } from "../keifu-check.mjs";

function rpc(requests, file) {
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

const CHAIN = {
  nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }],
  edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "a", to: "c" }],
};

test("an edge spanning a layer is measured crossing the node between", () => {
  const findings = checkChart(CHAIN);
  assert.deepEqual(findings, [
    { kind: "edge-crosses-node", edge: { from: "a", to: "c" }, node: "b", at: { x: 31, y: 94 } },
  ]);
});

test("a label on a spanning edge is measured landing on the node it crosses", () => {
  const data = {
    nodes: CHAIN.nodes,
    edges: [...CHAIN.edges.slice(0, 2), { from: "a", to: "c", qty: 2 }],
  };
  const findings = checkChart(data);
  const overlap = findings.find((f) => f.kind === "edge-label-overlaps-node");
  assert.ok(overlap, "the x2 label overlaps b");
  assert.equal(overlap.node, "b");
  assert.equal(overlap.label, "x2");
});

test("a label that runs past the canvas is measured, with its extent", () => {
  const wide = "Wide wide wide";
  const data = {
    nodes: [
      { id: "l", label: wide }, { id: "r", label: "R" },
      { id: "w", label: wide }, { id: "c", label: "C" },
    ],
    edges: [{ from: "l", to: "w" }, { from: "r", to: "c", qty: 123456789 }],
  };
  const findings = checkChart(data);
  const outside = findings.find((f) => f.kind === "edge-label-outside-canvas");
  assert.ok(outside, "the long qty label leaves the canvas");
  assert.deepEqual(outside.edge, { from: "r", to: "c" });
  assert.ok(outside.extends_to > outside.canvas_width);
});

test("the bundled sample draws clean: no findings", () => {
  const parts = JSON.parse(readFileSync(new URL("../examples/sample-parts.json", import.meta.url), "utf8"));
  assert.deepEqual(checkChart(parts), []);
});

test("dangling edges have no geometry and are left to issues()", () => {
  const data = {
    nodes: [{ id: "a", label: "A" }],
    edges: [{ from: "a", to: "ghost", qty: 5 }],
  };
  assert.deepEqual(checkChart(data), []);
});

test("render_check answers over stdio: findings for a crossing file, ok for a clean one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "keifu-check-"));
  const crossFile = join(dir, "cross.json");
  writeFileSync(crossFile, JSON.stringify({ grammar: 1, ...CHAIN }));
  const [cross] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "render_check", arguments: {} } },
  ], crossFile);
  const answer = JSON.parse(cross.result.content[0].text);
  assert.equal(answer.schema, 1);
  assert.equal(answer.tool, "render_check");
  assert.equal(answer.status, "findings");
  assert.equal(answer.findings[0].kind, "edge-crosses-node");

  const [clean] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "render_check", arguments: {} } },
  ], "examples/sample-parts.json");
  const cleanAnswer = JSON.parse(clean.result.content[0].text);
  assert.equal(cleanAnswer.status, "ok");
  assert.deepEqual(cleanAnswer.findings, []);
});
