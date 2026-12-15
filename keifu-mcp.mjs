#!/usr/bin/env node
/**
 * keifu-mcp — the keifu-tui --query verbs as MCP tools.
 * One dependency (@taisukey/keifu-tui, imported via its /core subpath);
 * the MCP transport itself is hand-rolled newline-delimited JSON-RPC 2.0
 * over stdio. Answers carry "schema": 1; a mismatch is reported to the
 * agent as an error instead of passing silently. List answers are paged
 * (limit/offset, default limit 200) and returned as compact JSON so a
 * large lineage cannot flood the agent's context. The diff tool only
 * reads files inside the served data file's directory.
 * Usage: keifu-mcp <data.json> [more.json ...]  (tools take optional "file")
 * Read-only by design: agents ask the lineage instead of driving the screen.
 */
import { createInterface } from "node:readline";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as core from "@taisukey/keifu-tui/core";

const { loadData, validate, formatProblems, runQuery, runDiff, QUERY_VERBS } = core;

export const EXPECTED_SCHEMA = 1;
export const SUPPORTED_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18"];
export const DEFAULT_LIMIT = 200;

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
export const VERSION = pkg.version;

/** Verify a JSON answer from the keifu-tui core carries the schema this
 *  server was built against. Returns the parsed answer; throws a named
 *  error (surfaced to the agent as isError) on any mismatch. */
export function parseAnswer(text, tool) {
  let answer;
  try { answer = JSON.parse(text); } catch {
    throw new Error(`schema mismatch in ${tool} answer: not JSON (expected schema ${EXPECTED_SCHEMA})`);
  }
  if (answer?.schema !== EXPECTED_SCHEMA) {
    throw new Error(
      `schema mismatch in ${tool} answer: expected schema ${EXPECTED_SCHEMA}, got ${JSON.stringify(answer?.schema)}` +
      ` — the installed @taisukey/keifu-tui core may not match this keifu-mcp`);
  }
  return answer;
}

/** Back-compat wrapper: verify and return the text unchanged. */
export function checkSchema(text, tool) {
  parseAnswer(text, tool);
  return text;
}

/** Page a list answer in place: slice `results`, stamp total/truncated.
 *  Non-list answers (node, path, stats, qty --of, diff) pass through. */
export function pageAnswer(answer, limit = DEFAULT_LIMIT, offset = 0) {
  if (!Array.isArray(answer?.results)) return answer;
  const total = answer.results.length;
  answer.results = answer.results.slice(offset, offset + limit);
  answer.count = answer.results.length;
  answer.total = total;
  answer.offset = offset;
  answer.limit = limit;
  answer.truncated = offset + answer.results.length < total;
  return answer;
}

function pageArgs(name, args) {
  const limit = args.limit ?? DEFAULT_LIMIT;
  const offset = args.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error(`tool ${name} needs integer "limit" >= 1`);
  if (!Number.isInteger(offset) || offset < 0)
    throw new Error(`tool ${name} needs integer "offset" >= 0`);
  return { limit, offset };
}

/** Fixed, fragment-free load error: never echo file content or fs detail. */
export function loadError() {
  return new Error("cannot read that file as keifu JSON");
}

function loadConfined(path) {
  try {
    return loadData(path);
  } catch (e) {
    // Structural errors from the core name fields, never content: keep them.
    // SyntaxError (JSON.parse, may quote a fragment) and fs errors (existence
    // oracle) collapse into one fixed message.
    if (e instanceof SyntaxError || e?.code) throw loadError();
    throw e;
  }
}

/** Resolve a diff target inside the served directory, or reject with one
 *  fixed message. Relative paths are tried against the served directory
 *  first, then the working directory; the realpath must stay inside. */
export function confineToDir(otherFile, servedDir) {
  const reject = () => {
    throw new Error("diff other_file must be a keifu JSON file inside the served data directory");
  };
  if (typeof otherFile !== "string" || !otherFile) reject();
  for (const base of [servedDir, process.cwd()]) {
    let real;
    try { real = realpathSync(resolve(base, otherFile)); } catch { continue; }
    if (real === servedDir || real.startsWith(servedDir + sep)) return real;
  }
  reject();
}

/** Served files by basename. One file = the original behaviour; several
 *  files = each tool takes an optional "file" argument naming one of them.
 *  Nothing outside this set is readable, except diff's other_file, which
 *  stays confined to the selected file's directory. */
const served = new Map();
let defaultFile;
function pickFile(args) {
  const name = args?.file ?? defaultFile;
  const entry = served.get(name);
  if (!entry) throw new Error(`unknown file: ${JSON.stringify(name)} (served: ${[...served.keys()].join(", ")})`);
  return entry;
}
const FILE_PROP = { file: { type: "string", description: "Which served data file to ask (basename). Omit for the first file given at startup." } };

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
const LIST_VERBS = new Set(["ancestors", "descendants", "search", "roots", "leaves", "where-used", "qty"]);
const OPTIONAL_ARGS = { qty: ["of"] };
const PAGE_PROPS = {
  limit: { type: "integer", minimum: 1, default: DEFAULT_LIMIT, description: "Max results to return." },
  offset: { type: "integer", minimum: 0, default: 0, description: "Results to skip before the page." },
};
const tools = QUERY_VERBS.map((verb) => ({
  name: verb.replace(/-/g, "_"),
  description: DESCRIPTIONS[verb] +
    (LIST_VERBS.has(verb) ? " Paged with limit/offset; the answer carries total and truncated." : ""),
  inputSchema: {
    type: "object",
    properties: {
      ...Object.fromEntries(
        [...ARGS[verb], ...(OPTIONAL_ARGS[verb] ?? [])].map((a) => [a, { type: "string" }])),
      ...(LIST_VERBS.has(verb) ? PAGE_PROPS : {}),
      ...FILE_PROP,
    },
    required: ARGS[verb],
  },
}));

export function toMermaid(d) {
  const esc = (t) => String(t ?? "").split('"').join("'").split("\n").join(" ").split("\r").join(" ");
  const mid = (id) => "n_" + String(id).replace(/[^A-Za-z0-9_]/g, "_");
  const lines = ["flowchart TD"];
  for (const n of d.nodes) lines.push(`  ${mid(n.id)}["${esc(n.label ?? n.id)}"]`);
  for (const e of d.edges) {
    const q = Number(e.qty);
    const lab = Number.isFinite(q) && q !== 1 ? `|x${q}|` : "";
    lines.push(`  ${mid(e.from)} -->${lab} ${mid(e.to)}`);
  }
  return lines.join("\n");
}

export function toDot(d) {
  const BS = String.fromCharCode(92);
  const esc = (t) => String(t ?? "").split(BS).join(BS + BS).split('"').join(BS + '"').split("\n").join(" ").split("\r").join(" ");
  const lines = ["digraph keifu {", "  rankdir=TB;"];
  for (const n of d.nodes) lines.push(`  "${esc(n.id)}" [label="${esc(n.label ?? n.id)}"];`);
  for (const e of d.edges) {
    const q = Number(e.qty);
    const lab = Number.isFinite(q) && q !== 1 ? ` [label="x${q}"]` : "";
    lines.push(`  "${esc(e.from)}" -> "${esc(e.to)}"${lab};`);
  }
  lines.push("}");
  return lines.join("\n");
}

tools.push(
  {
    name: "to_mermaid",
    description: "Render the loaded lineage as a Mermaid flowchart (deterministic text, safe to paste into docs).",
    inputSchema: { type: "object", properties: { ...FILE_PROP } },
  },
  {
    name: "to_dot",
    description: "Render the loaded lineage as Graphviz DOT (deterministic text).",
    inputSchema: { type: "object", properties: { ...FILE_PROP } },
  },
);
tools.push({
  name: "diff",
  description: "Compare the loaded lineage file against another keifu JSON file in the same directory: added, removed and changed nodes and edges.",
  inputSchema: { type: "object", properties: { other_file: { type: "string" }, ...FILE_PROP }, required: ["other_file"] },
});

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

function callTool(name, args = {}) {
  const { data, dir: servedDir } = pickFile(args);
  if (name === "to_mermaid") return toMermaid(data);
  if (name === "to_dot") return toDot(data);
  if (name === "diff") {
    const path = confineToDir(args.other_file, servedDir);
    const other = loadConfined(path);
    const problems = validate(other);
    if (problems.length) throw new Error(formatProblems(problems, args.other_file));
    return JSON.stringify(parseAnswer(runDiff(data, other, true), name));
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
  const answer = parseAnswer(runQuery(data, verb, qargs, true, 100, opts), name);
  if (LIST_VERBS.has(verb)) {
    const { limit, offset } = pageArgs(name, args);
    pageAnswer(answer, limit, offset);
  }
  return JSON.stringify(answer);
}

const isMain = (() => {
  try {
    return !!process.argv[1] &&
      import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch { return false; }
})();

if (isMain) {
  // Schema contract, checked once at startup when the core exports it.
  // Older cores (<= 0.10.0) lack SCHEMA_VERSION; parseAnswer still guards
  // every answer then, at no extra cost since answers are parsed anyway
  // for paging and compact output.
  if (core.SCHEMA_VERSION !== undefined && core.SCHEMA_VERSION !== EXPECTED_SCHEMA) {
    console.error(
      `keifu-mcp: schema mismatch: expected schema ${EXPECTED_SCHEMA}, ` +
      `installed @taisukey/keifu-tui core reports ${JSON.stringify(core.SCHEMA_VERSION)}`);
    process.exit(1);
  }
  const files = process.argv.slice(2);
  if (!files.length) { console.error("usage: keifu-mcp <data.json> [more.json ...]"); process.exit(2); }
  for (const file of files) {
    const name = basename(file);
    if (served.has(name)) { console.error(`keifu-mcp: duplicate served file name: ${name}`); process.exit(2); }
    try {
      const dir = dirname(realpathSync(resolve(file)));
      const data = loadConfined(file);
      const problems = validate(data);
      if (problems.length) { console.error(formatProblems(problems, file)); process.exit(1); }
      served.set(name, { data, dir });
    } catch (e) { console.error(`keifu-mcp: cannot read ${file}: ${e.message}`); process.exit(1); }
  }
  defaultFile = basename(files[0]);

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    if (method === "initialize") {
      const asked = params?.protocolVersion;
      reply(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(asked)
          ? asked
          : SUPPORTED_PROTOCOLS[SUPPORTED_PROTOCOLS.length - 1],
        capabilities: { tools: {} },
        serverInfo: { name: "keifu-mcp", version: VERSION },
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
