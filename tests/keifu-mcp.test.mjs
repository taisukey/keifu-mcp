import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSchema, EXPECTED_SCHEMA, VERSION } from "../keifu-mcp.mjs";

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

test("initialize and tools/list expose the 20 tools", async () => {
  const [init, list] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ]);
  assert.equal(init.result.serverInfo.name, "keifu-mcp");
  assert.deepEqual(list.result.tools.map((t) => t.name), [
    "ancestors", "descendants", "path", "node", "search", "roots",
    "leaves", "stats", "where_used", "qty", "to_mermaid", "to_dot", "diff",
    "sheet_from_table", "from_table", "render", "render_check", "propose", "from_transcript", "quick",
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

test("list answers are paged with total/truncated and compact JSON", async () => {
  const [page, rest, all] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "descendants", arguments: { id: "eng", limit: 2 } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "descendants", arguments: { id: "eng", limit: 2, offset: 4 } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "descendants", arguments: { id: "eng" } } },
  ]);
  const p = JSON.parse(page.result.content[0].text);
  assert.equal(p.total, 6);
  assert.equal(p.count, 2);
  assert.equal(p.results.length, 2);
  assert.equal(p.truncated, true);
  assert.ok(!page.result.content[0].text.includes("\n"), "compact JSON, no pretty indent");
  const r = JSON.parse(rest.result.content[0].text);
  assert.equal(r.results.length, 2);
  assert.equal(r.truncated, false);
  const a = JSON.parse(all.result.content[0].text);
  assert.equal(a.limit, 200);
  assert.equal(a.truncated, false);
});

test("bad limit/offset are named errors", async () => {
  const [badLimit, badOffset] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "roots", arguments: { limit: 0 } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "roots", arguments: { offset: -1 } } },
  ]);
  assert.equal(badLimit.result.isError, true);
  assert.match(badLimit.result.content[0].text, /"limit"/);
  assert.equal(badOffset.result.isError, true);
  assert.match(badOffset.result.content[0].text, /"offset"/);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "keifu-mcp-"));
  const served = join(root, "served");
  mkdirSync(served);
  const data = JSON.stringify({ nodes: [{ id: "a", label: "A" }], edges: [] });
  writeFileSync(join(served, "data.json"), data);
  writeFileSync(join(served, "other.json"), data);
  writeFileSync(join(served, "broken.json"), "TOKEN=sk-leak-12345 not json");
  writeFileSync(join(root, "secret.txt"), "root:x:0:0:secret");
  symlinkSync(join(root, "secret.txt"), join(served, "link.json"));
  return { root, served, file: join(served, "data.json") };
}

test("diff is confined to the served directory and leaks nothing", async () => {
  const { root, file } = fixture();
  const attempts = [
    "../secret.txt",
    join(root, "secret.txt"),
    "/etc/passwd",
    "link.json",
    "missing.json",
    "broken.json",
  ];
  const replies = await rpc(attempts.map((other_file, i) => ({
    jsonrpc: "2.0", id: i + 1, method: "tools/call",
    params: { name: "diff", arguments: { other_file } },
  })), file);
  replies.forEach((r, i) => {
    assert.equal(r.result.isError, true, `${attempts[i]} should be rejected`);
    const text = r.result.content[0].text;
    assert.ok(!text.includes("root:x"), "no file fragment");
    assert.ok(!text.includes("sk-leak"), "no parse fragment");
    assert.ok(!/ENOENT|EISDIR/.test(text), "no existence oracle");
  });
  // Escape, absolute, symlink and missing all read identically.
  const texts = replies.slice(0, 5).map((r) => r.result.content[0].text);
  assert.ok(texts.every((t) => t === texts[0]), "one fixed rejection message");
  const [ok] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "diff", arguments: { other_file: "other.json" } } },
  ], file);
  assert.equal(ok.result.isError, undefined, "sibling file in served dir still diffs");
});

test("initialize negotiates protocolVersion and reports package version", async () => {
  const [echoed, fallback] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } },
  ]);
  assert.equal(echoed.result.protocolVersion, "2025-03-26");
  assert.equal(fallback.result.protocolVersion, "2025-06-18");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(echoed.result.serverInfo.version, pkg.version);
  assert.equal(VERSION, pkg.version);
});

test("several served files: file argument selects, default is first, unknown refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kmcp-"));
  const a = join(dir, "a.json"), b = join(dir, "b.json");
  writeFileSync(a, JSON.stringify({ grammar: 1, nodes: [{ id: "x", label: "x" }], edges: [] }));
  writeFileSync(b, JSON.stringify({ grammar: 1, nodes: [{ id: "y", label: "y" }, { id: "z", label: "z" }], edges: [{ from: "y", to: "z", qty: 3 }] }));
  const out = await new Promise((resolve, reject) => {
    const proc = spawn("node", ["keifu-mcp.mjs", a, b]);
    let buf = "";
    proc.stdout.on("data", (d) => { buf += d; });
    proc.on("error", reject);
    proc.on("close", () => resolve(buf.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    const call = (id, args) => proc.stdin.write(JSON.stringify(
      { jsonrpc: "2.0", id, method: "tools/call", params: { name: "stats", arguments: args } }) + "\n");
    call(1, {}); call(2, { file: "b.json" }); call(3, { file: "nope.json" });
    proc.stdin.end();
  });
  assert.equal(JSON.parse(out[0].result.content[0].text).nodes, 1);
  assert.equal(JSON.parse(out[1].result.content[0].text).nodes, 2);
  assert.equal(out[2].result.isError, true);
});
