#!/usr/bin/env node
/**
 * keifu-mcp — the keifu-tui --query verbs as MCP tools.
 * One dependency (@taisukey/keifu-tui, imported via its /core subpath);
 * the MCP transport itself is hand-rolled newline-delimited JSON-RPC 2.0
 * over stdio. Answers carry "schema": 1; a mismatch is reported to the
 * agent as an error instead of passing silently.
 * Usage: keifu-mcp <data.json>
 * Read-only by design: agents ask the lineage instead of driving the screen.
 */
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadData, validate, formatProblems, runQuery, runDiff, QUERY_VERBS } from "@taisukey/keifu-tui/core";

export const EXPECTED_SCHEMA = 1;

/** Verify a JSON answer from the keifu-tui core carries the schema this
 *  server was built against. Returns the text unchanged; throws a named
 *  error (surfaced to the agent as isError) on any mismatch. */
export function checkSchema(text, tool) {
  let answer;
  try { answer = JSON.parse(text); } catch {
    throw new Error(`schema mismatch in ${tool} answer: not JSON (expected schema ${EXPECTED_SCHEMA})`);
  }
  if (answer?.schema !== EXPECTED_SCHEMA) {
    throw new Error(
      `schema mismatch in ${tool} answer: expected schema ${EXPECTED_SCHEMA}, got ${JSON.stringify(answer?.schema)}` +
      ` — the installed @taisukey/keifu-tui core may not match this keifu-mcp`);
  }
  return text;
}

let data;

const DESCRIPTIONS = {
  ancestors: "Everything a node depends on (edges walked upward), with depth and via edges.",
  descendants: "Everything that hangs below a node, with depth and via edges.",
  path: "Shortest directed path between two nodes, plus how many other paths exist.",
  node: "One node's details: label, kind, group, day, role, note, parents, children.",
  search: "Find nodes by id, label or code substring.",
  roots: "Nodes with no parents.",
  leaves: "Nodes with no children.",
  stats: "Counts: nodes, edges, roots, leaves, max depth, multi-parent nodes.",
  "where-used": "Direct users of a node (parents), with edge quantities.",
  qty: "Quantity roll-up: how many of each descendant one unit of a node needs. Optional \"of\" asks for one part only.",
};
const ARGS = {
  ancestors: ["id"], descendants: ["id"], path: ["from", "to"], node: ["id"],
  search: ["term"], roots: [], leaves: [], stats: [], "where-used": ["id"], qty: ["id"],
};
const OPTIONAL_ARGS = { qty: ["of"] };
const tools = QUERY_VERBS.map((verb) => ({
  name: verb.replace(/-/g, "_"),
  description: DESCRIPTIONS[verb],
  inputSchema: {
    type: "object",
    properties: Object.fromEntries(
      [...ARGS[verb], ...(OPTIONAL_ARGS[verb] ?? [])].map((a) => [a, { type: "string" }])),
    required: ARGS[verb],
  },
}));
tools.push({
  name: "diff",
  description: "Compare the loaded lineage file against another keifu JSON file: added, removed and changed nodes and edges.",
  inputSchema: { type: "object", properties: { other_file: { type: "string" } }, required: ["other_file"] },
});

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

function callTool(name, args = {}) {
  if (name === "diff") {
    const other = loadData(args.other_file);
    const problems = validate(other);
    if (problems.length) throw new Error(formatProblems(problems, args.other_file));
    return checkSchema(runDiff(data, other, true), name);
  }
  const verb = name.replace(/_/g, "-");
  if (!QUERY_VERBS.includes(verb)) throw new Error(`unknown tool: ${name}`);
  const qargs = ARGS[verb].map((a) => {
    if (typeof args[a] !== "string") throw new Error(`tool ${name} needs string argument "${a}"`);
    return args[a];
  });
  const opts = {};
  if (verb === "qty" && args.of !== undefined) {
    if (typeof args.of !== "string") throw new Error(`tool ${name} needs string argument "of"`);
    opts.of = args.of;
  }
  return checkSchema(runQuery(data, verb, qargs, true, 100, opts), name);
}

const isMain = (() => {
  try {
    return !!process.argv[1] &&
      import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch { return false; }
})();

if (isMain) {
  const file = process.argv[2];
  if (!file) { console.error("usage: keifu-mcp <data.json>"); process.exit(2); }
  try {
    data = loadData(file);
    const problems = validate(data);
    if (problems.length) { console.error(formatProblems(problems, file)); process.exit(1); }
  } catch (e) { console.error(`keifu-mcp: cannot read ${file}: ${e.message}`); process.exit(1); }

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    if (method === "initialize") {
      reply(id, {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "keifu-mcp", version: "0.2.0" },
      });
    } else if (method === "notifications/initialized" || method === "notifications/cancelled") {
      // no reply
    } else if (method === "ping") {
      reply(id, {});
    } else if (method === "tools/list") {
      reply(id, { tools });
    } else if (method === "tools/call") {
      try {
        const text = callTool(params?.name, params?.arguments);
        reply(id, { content: [{ type: "text", text }] });
      } catch (e) {
        reply(id, { content: [{ type: "text", text: `error: ${e.message}` }], isError: true });
      }
    } else if (id !== undefined) {
      fail(id, -32601, `method not found: ${method}`);
    }
  });
}
