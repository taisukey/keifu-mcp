import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Start the server in --http mode on an ephemeral port and wait for
 *  its stderr listening line. The bearer token is always on in HTTP
 *  mode: an explicit --token wins, otherwise the token the server
 *  generated and printed to stderr is recovered from that output. */
function startServer(args, env = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", ["keifu-mcp.mjs", ...args], { env: { ...process.env, ...env } });
    let err = "";
    const timer = setTimeout(() => reject(new Error("server did not start: " + err)), 20000);
    proc.stderr.on("data", (d) => {
      err += d;
      const m = /http listening on http:\/\/[^:]+:(\d+)\/mcp/.exec(err);
      if (m) {
        clearTimeout(timer);
        const gen = /generated one for this run: (\S+)/.exec(err);
        const ti = args.indexOf("--token");
        resolve({
          base: `http://127.0.0.1:${m[1]}/mcp`, proc,
          token: gen ? gen[1] : ti >= 0 ? args[ti + 1] : null,
          stderr: () => err,
        });
      }
    });
    proc.on("error", (e) => { clearTimeout(timer); reject(e); });
    proc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited early (${code}): ${err}`)); });
  });
}

const call = (id, name, args) => ({
  jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args },
});
const summaryOf = (reply) => JSON.parse(
  reply.result.content.find((b) => b.type === "text" && b.text.startsWith('{"schema"')).text);

/** A spec-shaped Streamable HTTP client: sends the Accept pair a
 *  real client sends, captures the Mcp-Session-Id from the
 *  initialize response, and presents it (and the token) afterwards. */
class Client {
  constructor(base, token) {
    this.base = base;
    this.token = token;
    this.sid = null;
  }
  async request(body, { accept = "application/json, text/event-stream", headers = {} } = {}) {
    const h = { "content-type": "application/json", accept, ...headers };
    if (this.token) h.authorization = `Bearer ${this.token}`;
    if (this.sid) h["mcp-session-id"] = this.sid;
    const res = await fetch(this.base, {
      method: "POST", headers: h,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    if ((res.headers.get("content-type") ?? "").includes("application/json") && text) {
      try { json = JSON.parse(text); } catch { /* SSE or empty: caller reads text */ }
    }
    return { status: res.status, headers: res.headers, text, json };
  }
  async init(id = 1) {
    const r = await this.request({
      jsonrpc: "2.0", id, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "0" } },
    });
    this.sid = r.headers.get("mcp-session-id");
    return r;
  }
  async call(id, name, args) { return this.request(call(id, name, args)); }
  async initialized() {
    return this.request({ jsonrpc: "2.0", method: "notifications/initialized" });
  }
}

const CSV = ["parent,child,qty", "A,B,2", "A,C,1"].join("\n");
const VTT = [
  "WEBVTT", "",
  "00:00.000 --> 00:02.000", "<v Alice>Hello.</v>", "",
  "00:03.000 --> 00:05.000", "<v Bob>Hi there.</v>", "",
].join("\n");

/** Root layout: the served data file sits in root/serve/, the table
 *  file directly in root/ — inside the allowed root but outside the
 *  served directory, which is exactly the remote-mode distinction.
 *  A second keifu file and a transcript also live in root/ (for the
 *  diff / from_transcript confinement checks), and namesakes of all
 *  three live OUTSIDE the root, in its parent directory. */
function rootLayout() {
  const root = mkdtempSync(join(tmpdir(), "keifu-http-"));
  const serve = join(root, "serve");
  mkdirSync(serve);
  writeFileSync(join(serve, "data.json"),
    JSON.stringify({ grammar: 1, nodes: [{ id: "a", label: "A" }], edges: [] }));
  writeFileSync(join(root, "parts.csv"), CSV);
  writeFileSync(join(root, "other.json"),
    JSON.stringify({ grammar: 1, nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b" }] }));
  writeFileSync(join(root, "meeting.vtt"), VTT);
  const parent = join(root, "..");
  writeFileSync(join(parent, "keifu-http-outside.csv"), CSV);
  writeFileSync(join(parent, "keifu-http-outside.json"),
    JSON.stringify({ grammar: 1, nodes: [{ id: "a", label: "A" }], edges: [] }));
  writeFileSync(join(parent, "keifu-http-outside.vtt"), VTT);
  return { root, dataFile: join(serve, "data.json") };
}

test("http: spec flow — initialize issues a session, calls run under it", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const c = new Client(base, token);
  // Before initialize: a call without a session id is a 400, and a
  // made-up session id is a 404.
  const early = await c.request(call(9, "stats", {}));
  assert.equal(early.status, 400);
  const bogus = new Client(base, token);
  bogus.sid = "no-such-session";
  assert.equal((await bogus.request({ jsonrpc: "2.0", id: 9, method: "tools/list" })).status, 404);
  const init = await c.init();
  assert.equal(init.status, 200);
  assert.ok(c.sid, "initialize response carries Mcp-Session-Id");
  assert.equal(init.json.result.protocolVersion, "2025-06-18");
  assert.equal(init.json.result.serverInfo.name, "keifu-mcp");
  assert.equal((await c.initialized()).status, 202);
  const list = await c.request({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = list.json.result.tools.map((x) => x.name);
  assert.ok(names.includes("sheet_from_table") && names.includes("from_transcript"));
  // A real call: the CSV inside the allowed root converts.
  const sheet = await c.call(3, "sheet_from_table", { file: "parts.csv" });
  assert.equal(sheet.json.result.isError, undefined);
  assert.equal(summaryOf(sheet.json).status, "ok");
  assert.equal(summaryOf(sheet.json).nodes, 3);
  // Session state persists across POSTs of the same session.
  const stats = await c.call(4, "stats", {});
  assert.equal(JSON.parse(stats.json.result.content[0].text).nodes, 3);
});

test("http: sessions are isolated — one client's table is not another's default", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const a = new Client(base, token);
  const b = new Client(base, token);
  await a.init(1);
  await b.init(1);
  assert.notEqual(a.sid, b.sid);
  const conv = await a.call(2, "from_table", { text: CSV });
  assert.equal(conv.json.result.isError, undefined);
  const aStats = await a.call(3, "stats", {});
  assert.equal(JSON.parse(aStats.json.result.content[0].text).nodes, 3, "A sees its table");
  const bStats = await b.call(3, "stats", {});
  assert.equal(JSON.parse(bStats.json.result.content[0].text).nodes, 1, "B still sees the startup file");
  // Ending A's session discards its state; B is unaffected.
  const del = await fetch(base, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}`, "mcp-session-id": a.sid },
  });
  assert.equal(del.status, 200);
  assert.equal((await a.request({ jsonrpc: "2.0", id: 4, method: "tools/list" })).status, 404);
  assert.equal((await b.request({ jsonrpc: "2.0", id: 4, method: "tools/list" })).status, 200);
});

test("http: no token configured — the server generates one and demands it", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token, stderr } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  assert.ok(token, "a token was generated and printed to stderr");
  assert.match(stderr(), /generated one for this run/);
  const anon = new Client(base, null);
  assert.equal((await anon.request({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  const c = new Client(base, token);
  assert.equal((await c.init()).status, 200);
});

test("http: an explicitly empty --token is refused at startup, never treated as no-auth", async () => {
  const proc = spawn("node",
    ["keifu-mcp.mjs", "examples/sample-parts.json", "--http", "--port", "0", "--token", ""]);
  let err = "";
  proc.stderr.on("data", (d) => { err += d; });
  const code = await new Promise((resolve) => proc.on("exit", resolve));
  assert.equal(code, 2);
  assert.match(err, /empty value/);
});

test("http: a foreign Host header is refused (DNS rebinding cannot reach the listener)", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const u = new URL(base);
  const status = await new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: "127.0.0.1", port: u.port, path: "/mcp", method: "POST",
      headers: {
        "content-type": "application/json",
        host: "evil.example",
        authorization: `Bearer ${token}`,
      },
    }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject);
    req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  });
  assert.equal(status, 403);
});

test("http: a POST answered as SSE when the client asks for the stream only", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const c = new Client(base, token);
  const init = await c.init();
  assert.equal(init.status, 200);
  const r = await c.request({ jsonrpc: "2.0", id: 2, method: "tools/list" },
    { accept: "text/event-stream" });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/event-stream/);
  assert.match(r.text, /event: message\ndata: /);
  const data = JSON.parse(r.text.split("\n").find((l) => l.startsWith("data: ")).slice(6));
  assert.ok(data.result.tools.length >= 17);
});

test("http: GET opens the session's SSE stream", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  // Without a session there is no stream to open.
  const noSession = await fetch(base, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(noSession.status, 405);
  const c = new Client(base, token);
  await c.init();
  const ctl = new AbortController();
  const res = await fetch(base, {
    headers: {
      authorization: `Bearer ${token}`,
      "mcp-session-id": c.sid,
      accept: "text/event-stream",
    },
    signal: ctl.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const reader = res.body.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /session stream/);
  ctl.abort();
});

test("http: a path outside the allowed root is refused", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const c = new Client(base, token);
  await c.init();
  const esc = await c.call(1, "sheet_from_table", { file: "../keifu-http-outside.csv" });
  assert.equal(esc.json.result.isError, true);
  assert.match(esc.json.result.content[0].text, /allowed root directory/);
});

test("http: diff and from_transcript files are confined to the root too", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const c = new Client(base, token);
  await c.init();
  const diffIn = await c.call(1, "diff", { other_file: "other.json" });
  assert.equal(diffIn.json.result.isError, undefined, diffIn.json.result.content[0].text);
  const diffOut = await c.call(2, "diff", { other_file: "../keifu-http-outside.json" });
  assert.equal(diffOut.json.result.isError, true);
  assert.match(diffOut.json.result.content[0].text, /allowed root directory/);
  const trIn = await c.call(3, "from_transcript", { file: "meeting.vtt" });
  assert.equal(trIn.json.result.isError, undefined, trIn.json.result.content[0].text);
  assert.equal(summaryOf(trIn.json).status, "ok");
  const trOut = await c.call(4, "from_transcript", { file: "../keifu-http-outside.vtt" });
  assert.equal(trOut.json.result.isError, true);
  assert.match(trOut.json.result.content[0].text, /allowed root directory/);
});

test("http: without --root, file tools refuse but pasted text still works", async (t) => {
  const { base, proc, token } = await startServer(["examples/sample-parts.json", "--http", "--port", "0"]);
  t.after(() => proc.kill());
  const c = new Client(base, token);
  await c.init();
  const byFile = await c.call(1, "from_table", { file: "parts.csv" });
  assert.equal(byFile.json.result.isError, true);
  assert.match(byFile.json.result.content[0].text, /disabled in remote mode without an allowed root/);
  const byText = await c.call(2, "from_table", { text: CSV });
  assert.equal(byText.json.result.isError, undefined);
  assert.equal(summaryOf(byText.json).status, "ok");
});

test("http: a bearer token is enforced when configured", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc } = await startServer(
    [dataFile, "--http", "--port", "0", "--root", root, "--token", "sekret"]);
  t.after(() => proc.kill());
  const anon = new Client(base, null);
  assert.equal((await anon.request({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  const wrong = new Client(base, "wrong");
  assert.equal((await wrong.request({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  const ok = new Client(base, "sekret");
  const init = await ok.init();
  assert.equal(init.status, 200);
  const list = await ok.request({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.ok(list.json.result.tools.length >= 17);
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

test("http: unknown paths are 404", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const res = await fetch(base.replace("/mcp", "/elsewhere"),
    { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 404);
});

/* ---- loop-3 debug cycle: malformed payloads, scheme case, symlinks - */

test("http: a malformed JSON-RPC payload is an Invalid Request, not a silent 202", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const c = new Client(base, token);
  await c.init();
  for (const raw of ["42", "null", '"x"', "[]", "[null]", "[42]"]) {
    const r = await c.request(raw);
    assert.equal(r.status, 400, `body ${raw}`);
    assert.equal(r.json.error.code, -32600, `body ${raw}`);
  }
  const noMethod = await c.request({ jsonrpc: "2.0", id: 7 });
  assert.equal(noMethod.status, 400);
  assert.equal(noMethod.json.error.code, -32600, "an object with no method is invalid, not 'method not found: undefined'");
  // A well-formed call still works afterwards.
  assert.equal((await c.request({ jsonrpc: "2.0", id: 8, method: "tools/list" })).status, 200);
});

test("http: the Bearer scheme is case-insensitive; the token is not", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc } = await startServer(
    [dataFile, "--http", "--port", "0", "--root", root, "--token", "sekret"]);
  t.after(() => proc.kill());
  const lower = new Client(base, null);
  const init = await lower.request({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "0" } },
  }, { headers: { authorization: "bearer sekret" } });
  assert.equal(init.status, 200, "lowercase scheme is accepted (RFC 9110)");
  const wrongCase = new Client(base, null);
  const denied = await wrongCase.request(
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { headers: { authorization: "Bearer SEKRET" } });
  assert.equal(denied.status, 401, "the token itself stays case-sensitive");
});

test("http: at most 32 sessions may be open; the 33rd initialize is refused", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  // Open the full allowance of sessions (MAX_HTTP_SESSIONS in
  // keifu-mcp.mjs). Each initialize must succeed and carry an id.
  const clients = [];
  for (let i = 0; i < 32; i++) {
    const c = new Client(base, token);
    const r = await c.init(i + 1);
    assert.equal(r.status, 200, `initialize ${i + 1} succeeds`);
    assert.ok(c.sid, `initialize ${i + 1} carries a session id`);
    clients.push(c);
  }
  const extra = new Client(base, token);
  const refused = await extra.init(33);
  assert.equal(refused.status, 429);
  assert.equal(refused.json.error.code, -32000);
  assert.match(refused.json.error.message, /too many sessions: at most 32/);
  assert.equal(extra.sid, null, "no session id is issued past the cap");
  // Ending one session frees a slot again.
  const del = await fetch(base, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}`, "mcp-session-id": clients[0].sid },
  });
  assert.equal(del.status, 200);
  const again = new Client(base, token);
  assert.equal((await again.init(34)).status, 200, "a freed slot can be taken again");
});

test("http: a symlink created after startup cannot smuggle a file out of the root", async (t) => {
  const { root, dataFile } = rootLayout();
  const { base, proc, token } = await startServer([dataFile, "--http", "--port", "0", "--root", root]);
  t.after(() => proc.kill());
  const c = new Client(base, token);
  await c.init();
  const { symlinkSync } = await import("node:fs");
  // The link appears only now, after the root was configured: the
  // per-call realpath check is what has to catch it.
  symlinkSync(join(root, "..", "keifu-http-outside.csv"), join(root, "smuggled.csv"));
  const out = await c.call(1, "sheet_from_table", { file: "smuggled.csv" });
  assert.equal(out.json.result.isError, true);
  assert.match(out.json.result.content[0].text, /allowed root directory/);
  // A link whose target stays inside the root is fine.
  symlinkSync(join(root, "parts.csv"), join(root, "alias.csv"));
  const inside = await c.call(2, "sheet_from_table", { file: "alias.csv" });
  assert.equal(inside.json.result.isError, undefined);
  assert.equal(summaryOf(inside.json).status, "ok");
});
