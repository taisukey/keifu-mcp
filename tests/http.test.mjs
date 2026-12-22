import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Start the server in --http mode on an ephemeral port and wait for
 *  its stderr listening line. Returns { base, proc }. */
function startServer(args, env = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", ["keifu-mcp.mjs", ...args], { env: { ...process.env, ...env } });
    let err = "";
    const timer = setTimeout(() => reject(new Error("server did not start: " + err)), 15000);
    proc.stderr.on("data", (d) => {
      err += d;
      const m = /http listening on http:\/\/[^:]+:(\d+)\/mcp/.exec(err);
      if (m) {
        clearTimeout(timer);
        resolve({ base: `http://127.0.0.1:${m[1]}/mcp`, proc });
      }
    });
    proc.on("error", (e) => { clearTimeout(timer); reject(e); });
    proc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited early (${code}): ${err}`)); });
  });
}

async function post(base, body, headers = {}) {
  const res = await fetch(base, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const call = (id, name, args) => ({
  jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args },
});
const summaryOf = (reply) => JSON.parse(
  reply.result.content.find((b) => b.type === "text" && b.text.startsWith('{"schema"')).text);

const CSV = ["parent,child,qty", "A,B,2", "A,C,1"].join("\n");

/** Root layout: the served data file sits in root/serve/, the table
 *  file directly in root/ — inside the allowed root but outside the
 *  served directory, which is exactly the remote-mode distinction. */
function rootLayout() {
  const root = mkdtempSync(join(tmpdir(), "keifu-http-"));
  const serve = join(root, "serve");
  mkdirSync(serve);
  writeFileSync(join(serve, "data.json"),
    JSON.stringify({ grammar: 1, nodes: [{ id: "a", label: "A" }], edges: [] }));
  writeFileSync(join(root, "parts.csv"), CSV);
  const outside = join(root, "..", "keifu-http-outside.csv");
  writeFileSync(outside, CSV);
  return { root, dataFile: join(serve, "data.json") };
}

test("http: initialize, tools/list and a real tools/call over POST", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const init = await post(base, {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "0" } },
  });
  assert.equal(init.status, 200);
  assert.equal(init.json.result.protocolVersion, "2025-06-18");
  assert.equal(init.json.result.serverInfo.name, "keifu-mcp");
  const list = await post(base, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = list.json.result.tools.map((x) => x.name);
  assert.ok(names.includes("sheet_from_table") && names.includes("from_transcript"));
  // A notification is accepted with no body.
  const note = await post(base, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(note.status, 202);
  // A real call: the CSV inside the allowed root converts.
  const sheet = await post(base, call(3, "sheet_from_table", { file: "parts.csv" }));
  assert.equal(sheet.status, 200);
  assert.equal(sheet.json.result.isError, undefined);
  assert.equal(summaryOf(sheet.json).status, "ok");
  assert.equal(summaryOf(sheet.json).nodes, 3);
  // Session state persists across POSTs: stats now sees the held table.
  const stats = await post(base, call(4, "stats", {}));
  assert.equal(JSON.parse(stats.json.result.content[0].text).nodes, 3);
});

test("http: a path outside the allowed root is refused", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const esc = await post(base, call(1, "sheet_from_table", { file: "../keifu-http-outside.csv" }));
  assert.equal(esc.json.result.isError, true);
  assert.match(esc.json.result.content[0].text, /allowed root directory/);
});

test("http: without --root, file tools refuse but pasted text still works", async (t) => {
  const { base, proc } = await startServer(["examples/sample-parts.json", "--http", "--port", "0"]);
  t.after(() => proc.kill());
  const byFile = await post(base, call(1, "from_table", { file: "parts.csv" }));
  assert.equal(byFile.json.result.isError, true);
  assert.match(byFile.json.result.content[0].text, /disabled in remote mode without an allowed root/);
  const byText = await post(base, call(2, "from_table", { text: CSV }));
  assert.equal(byText.json.result.isError, undefined);
  assert.equal(summaryOf(byText.json).status, "ok");
});

test("http: a bearer token is enforced when configured", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc } = await startServer(
    [dataFile, "--http", "--port", "0", "--root", root, "--token", "sekret"]);
  t.after(() => proc.kill());
  const noAuth = await post(base, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(noAuth.status, 401);
  const wrong = await post(base, { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { authorization: "Bearer wrong" });
  assert.equal(wrong.status, 401);
  const ok = await post(base, { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { authorization: "Bearer sekret" });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.result.tools.length >= 17);
});

test("http: binding beyond localhost without the explicit flag is refused at startup", async () => {
  const proc = spawn("node",
    ["keifu-mcp.mjs", "examples/sample-parts.json", "--http", "--host", "0.0.0.0", "--port", "0"]);
  let err = "";
  proc.stderr.on("data", (d) => { err += d; });
  const code = await new Promise((resolve) => proc.on("exit", resolve));
  assert.equal(code, 2);
  assert.match(err, /without --allow-nonlocalhost/);
});

test("http: GET on /mcp is 405 and other paths are 404", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  assert.equal((await fetch(base)).status, 405);
  assert.equal((await fetch(base.replace("/mcp", "/elsewhere"))).status, 404);
});
