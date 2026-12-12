#!/usr/bin/env node
/**
 * keifu-mcp — the keifu-tui --query verbs as MCP tools.
 * One dependency (@taisukey/keifu-tui); the MCP transport itself is
 * hand-rolled newline-delimited JSON-RPC 2.0 over stdio.
 * Usage: keifu-mcp <data.json>
 * Read-only by design: agents ask the lineage instead of driving the screen.
 */
import { createInterface } from "node:readline";
import { loadData, validate, formatProblems, runQuery, runDiff, QUERY_VERBS } from "@taisukey/keifu-tui";

const file = process.argv[2];
if (!file) { console.error("usage: keifu-mcp <data.json>"); process.exit(2); }
let data;
try {
  data = loadData(file);
  const problems = validate(data);
  if (problems.length) { console.error(formatProblems(problems, file)); process.exit(1); }
} catch (e) { console.error(`keifu-mcp: cannot read ${file}: ${e.message}`); process.exit(1); }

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
  qty: "Quantity roll-up: how many of each descendant one unit of a node needs.",
};
const ARGS = {
  ancestors: ["id"], descendants: ["id"], path: ["from", "to"], node: ["id"],
  search: ["term"], roots: [], leaves: [], stats: [], "where-used": ["id"], qty: ["id"],
};
const tools = QUERY_VERBS.map((verb) => ({
  name: verb.replace(/-/g, "_"),
  description: DESCRIPTIONS[verb],
  inputSchema: {
    type: "object",
    properties: Object.fromEntries(ARGS[verb].map((a) => [a, { type: "string" }])),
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
    return runDiff(data, other, true);
  }
  const verb = name.replace(/_/g, "-");
  if (!QUERY_VERBS.includes(verb)) throw new Error(`unknown tool: ${name}`);
  const qargs = ARGS[verb].map((a) => {
    if (typeof args[a] !== "string") throw new Error(`tool ${name} needs string argument "${a}"`);
    return args[a];
  });
  return runQuery(data, verb, qargs, true);
}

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
      serverInfo: { name: "keifu-mcp", version: "0.1.0" },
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
