import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { propose } from "../keifu-propose.mjs";

function rpc(requests, file = "examples/sample-parts.json") {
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

const views = (r) => r.candidates.map((c) => c.view);

test("quantities make Flow the top candidate, Sankey second", () => {
  const r = propose({ nodes: 12, edges: 18, qty: true });
  assert.equal(r.schema, 1);
  assert.equal(r.status, "ok");
  assert.deepEqual(views(r), ["flow", "sankey", "sheet"]);
  assert.ok(r.candidates[0].reasons.some((s) => /quantit/.test(s)));
  // The draft for a Flow top candidate carries qty on its edges.
  assert.ok(r.draft.edges.every((e) => e.qty !== undefined || e.missing !== undefined));
  assert.equal(r.draft.grammar, 1);
});

test("two revisions put diff on top", () => {
  const r = propose({ nodes: 10, edges: 9, revisions: 2 });
  assert.equal(r.candidates[0].view, "diff");
  assert.match(r.next_step, /diff/);
});

test("no quantities rule Flow and Sankey out, by name", () => {
  const r = propose({ nodes: 8, edges: 7 });
  assert.equal(r.candidates[0].view, "sheet");
  assert.deepEqual(r.not_recommended.map((a) => a.view), ["flow", "sankey"]);
});

test("no edges: cards is the only candidate, lineage views are ruled out", () => {
  const r = propose({ nodes: 5, edges: 0 });
  assert.deepEqual(views(r), ["cards"]);
  assert.deepEqual(
    r.not_recommended.map((a) => a.view),
    ["sheet", "tree", "matrix", "flow", "sankey"]);
});

test("no nodes: an honest no-fit, naming what is missing", () => {
  const r = propose({ nodes: 0, edges: 0 });
  assert.equal(r.status, "no-fit");
  assert.deepEqual(r.candidates, []);
  assert.equal(r.draft, null);
  assert.ok(r.missing[0].includes("nodes"));
});

test("a shallow composition earns the matrix; a deep one earns the tree and rules the matrix out", () => {
  const shallow = propose({ nodes: 12, edges: 11, depth: 2 });
  assert.equal(shallow.candidates[0].view, "matrix");
  const deep = propose({ nodes: 40, edges: 39, depth: 6 });
  assert.equal(deep.candidates[0].view, "tree");
  assert.ok(deep.not_recommended.some((a) => a.view === "matrix"));
});

test("days and undecided quantities stack onto Flow, and the draft shows both", () => {
  const r = propose({ nodes: 7, edges: 20, qty: true, days: true, missing_qty: true });
  const flow = r.candidates[0];
  assert.equal(flow.view, "flow");
  assert.equal(flow.score, 75);
  assert.ok(r.draft.edges.some((e) => e.day !== undefined));
  assert.ok(r.draft.edges.some((e) => e.missing === "unknown"));
});

test("the goal is carried into the answer, not ranked on", () => {
  const r = propose({ nodes: 8, edges: 7, goal: "show the structure to a new hire" });
  assert.equal(r.profile.goal, "show the structure to a new hire");
  assert.equal(r.candidates[0].view, "sheet");
});

test("a malformed profile is a named error", () => {
  assert.throws(() => propose({ edges: 1 }), /needs integer argument "nodes"/);
  assert.throws(() => propose({ nodes: "many", edges: 1 }), /needs integer "nodes" >= 0/);
  assert.throws(() => propose({ nodes: 3, edges: -1 }), /needs integer "edges" >= 0/);
  assert.throws(() => propose(null), /needs a profile object/);
});

test("propose answers over stdio, schema 1, without reading the served file", async () => {
  const [ok, bad] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "propose", arguments: { nodes: 12, edges: 18, qty: true } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "propose", arguments: { edges: 3 } } },
  ]);
  const answer = JSON.parse(ok.result.content[0].text);
  assert.equal(answer.schema, 1);
  assert.equal(answer.tool, "propose");
  assert.equal(answer.candidates[0].view, "flow");
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /"nodes"/);
});
