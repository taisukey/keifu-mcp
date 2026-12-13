import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { checkSchema, EXPECTED_SCHEMA } from "../keifu-mcp.mjs";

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

test("contract: every tool answer carries schema 1", async () => {
  const calls = [
    ["ancestors", { id: "clip" }],
    ["descendants", { id: "eng" }],
    ["path", { from: "proj", to: "clip" }],
    ["node", { id: "clip" }],
    ["search", { term: "clip" }],
    ["roots", {}],
    ["leaves", {}],
    ["stats", {}],
    ["where_used", { id: "clip" }],
    ["qty", { id: "eng" }],
    ["diff", { other_file: "examples/sample-parts.json" }],
  ];
  const replies = await rpc(calls.map(([name, args], i) => ({
    jsonrpc: "2.0", id: i + 1, method: "tools/call",
    params: { name, arguments: args },
  })));
  replies.forEach((r, i) => {
    assert.equal(r.result.isError, undefined, `${calls[i][0]} should not error`);
    const answer = JSON.parse(r.result.content[0].text);
    assert.equal(answer.schema, EXPECTED_SCHEMA, `${calls[i][0]} answer schema`);
  });
});

test("qty with of answers one part; unknown part is an error", async () => {
  const [one, bad] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "qty", arguments: { id: "eng", of: "clip" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "qty", arguments: { id: "eng", of: "nope" } } },
  ]);
  const answer = JSON.parse(one.result.content[0].text);
  assert.equal(answer.schema, 1);
  assert.equal(answer.of, "clip");
  assert.equal(answer.qty, 4);
  assert.equal(bad.result.isError, true);
});

test("tools/list: qty of is optional, id required", async () => {
  const [list] = await rpc([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]);
  const qty = list.result.tools.find((t) => t.name === "qty");
  assert.deepEqual(qty.inputSchema.required, ["id"]);
  assert.equal(qty.inputSchema.properties.of.type, "string");
});

test("checkSchema names a mismatch instead of passing it through", () => {
  assert.equal(checkSchema('{"schema":1}', "qty"), '{"schema":1}');
  assert.throws(() => checkSchema("{}", "qty"), /schema mismatch in qty answer: expected schema 1, got undefined/);
  assert.throws(() => checkSchema('{"schema":2}', "diff"), /schema mismatch in diff answer: expected schema 1, got 2/);
  assert.throws(() => checkSchema("not json", "stats"), /schema mismatch in stats answer: not JSON/);
});
