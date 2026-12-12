import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

function rpc(requests) {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", ["keifu-mcp.mjs", "examples/sample-parts.json"]);
    let out = "";
    proc.stdout.on("data", (d) => { out += d; });
    proc.on("error", reject);
    proc.on("close", () => resolve(out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    for (const r of requests) proc.stdin.write(JSON.stringify(r) + "\n");
    proc.stdin.end();
  });
}

test("initialize and tools/list expose the 11 read-only tools", async () => {
  const [init, list] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ]);
  assert.equal(init.result.serverInfo.name, "keifu-mcp");
  assert.deepEqual(list.result.tools.map((t) => t.name), [
    "ancestors", "descendants", "path", "node", "search", "roots",
    "leaves", "stats", "where_used", "qty", "diff",
  ]);
});

test("where_used and qty answer with evidence", async () => {
  const [w, q] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "where_used", arguments: { id: "clip" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "qty", arguments: { id: "eng" } } },
  ]);
  const where = JSON.parse(w.result.content[0].text);
  assert.equal(where.count, 2);
  const qty = JSON.parse(q.result.content[0].text);
  assert.equal(qty.results.find((r) => r.id === "clip").qty, 4);
});

test("unknown id and unknown tool are errors, not crashes", async () => {
  const [bad, unknown] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "node", arguments: { id: "nope" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "explode", arguments: {} } },
  ]);
  assert.equal(bad.result.isError, true);
  assert.equal(unknown.result.isError, true);
});
