import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listResources, readResource } from "../keifu-resources.mjs";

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

const SAMPLE_URIS = [
  "keifu://samples/parts",
  "keifu://samples/coffee",
  "keifu://samples/camp-gear",
  "keifu://samples/meeting-ledger",
  "keifu://samples/flow",
  "keifu://samples/fridge",
  "keifu://grammar",
];

test("resources/list names the samples and the grammar", () => {
  const list = listResources();
  assert.deepEqual(list.map((r) => r.uri), SAMPLE_URIS);
  for (const r of list) {
    assert.ok(r.name && r.description, `${r.uri} carries a name and a description`);
    assert.ok(r.mimeType, `${r.uri} carries a mimeType`);
  }
});

test("each sample resource reads back as keifu data with the published shape", () => {
  const shapes = {
    "keifu://samples/parts": { nodes: 8, edges: 8 },
    "keifu://samples/coffee": { nodes: 7, edges: 6 },
    "keifu://samples/camp-gear": { nodes: 12, edges: 18 },
    "keifu://samples/meeting-ledger": { nodes: 11, edges: 10 },
    "keifu://samples/flow": { nodes: 7, edges: 20 },
    "keifu://samples/fridge": { nodes: 41, edges: 40 },
  };
  for (const [uri, shape] of Object.entries(shapes)) {
    const got = readResource(uri);
    assert.equal(got.mimeType, "application/json");
    const data = JSON.parse(got.text);
    assert.equal(data.nodes.length, shape.nodes, `${uri} nodes`);
    assert.equal(data.edges.length, shape.edges, `${uri} edges`);
  }
  // The camp sample's signature feature survives: one unweighed edge.
  const camp = JSON.parse(readResource("keifu://samples/camp-gear").text);
  assert.ok(camp.edges.some((e) => e.missing === "unweighed"));
  // The flow sample's day sets survive.
  const flow = JSON.parse(readResource("keifu://samples/flow").text);
  assert.ok(flow.edges.some((e) => e.day === 0) && flow.edges.some((e) => e.day === 1));
});

test("the grammar resource is the maintained document", () => {
  const got = readResource("keifu://grammar");
  assert.equal(got.mimeType, "text/markdown");
  assert.match(got.text, /keifu/);
  assert.match(got.text, /grammar/i);
});

test("an unknown resource is a named error", () => {
  assert.throws(() => readResource("keifu://samples/nope"), /unknown resource/);
  assert.throws(() => readResource("file:///etc/passwd"), /unknown resource/);
});

test("resources answer over stdio, and initialize advertises them", async () => {
  const [init, list, read, bad] = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    { jsonrpc: "2.0", id: 2, method: "resources/list" },
    { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "keifu://samples/coffee" } },
    { jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "keifu://samples/nope" } },
  ]);
  assert.ok(init.result.capabilities.resources, "resources capability advertised");
  assert.deepEqual(list.result.resources.map((r) => r.uri), SAMPLE_URIS);
  const contents = read.result.contents;
  assert.equal(contents.length, 1);
  assert.equal(JSON.parse(contents[0].text).nodes.length, 7);
  assert.equal(bad.error.code, -32602);
});

test("every sample resource loads as a served file and answers stats", async () => {
  const dir = mkdtempSync(join(tmpdir(), "keifu-res-"));
  for (const uri of SAMPLE_URIS.slice(0, 6)) {
    const { text } = readResource(uri);
    const file = join(dir, uri.split("/").pop() + ".json");
    writeFileSync(file, text);
    const [stats] = await rpc([
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "stats", arguments: {} } },
    ], file);
    assert.equal(stats.result.isError, undefined, `${uri} should load and answer`);
    const answer = JSON.parse(stats.result.content[0].text);
    assert.equal(answer.nodes, JSON.parse(text).nodes.length, `${uri} node count round-trips`);
  }
});
