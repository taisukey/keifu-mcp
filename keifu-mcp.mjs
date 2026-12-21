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
 * The first-sheet entrance (sheet_from_table / from_table / render,
 * keifu-table.mjs + keifu-render.mjs) converts a pasted CSV/TSV table
 * into a chart in one call; converted data is held in memory only and
 * nothing is written to disk, so the read-only claim stands.
 * from_transcript (keifu-transcript.mjs) is the same entrance for
 * meeting transcripts (WebVTT / SRT).
 */
import { createInterface } from "node:readline";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as core from "@taisukey/keifu-tui/core";
import { convertTable, MAX_TEXT_CHARS, MAX_FILE_BYTES } from "./keifu-table.mjs";
import { convertTranscript, MAX_TRANSCRIPT_CHARS, MAX_TRANSCRIPT_BYTES } from "./keifu-transcript.mjs";
import { renderChart } from "./keifu-render.mjs";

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

/** The first-sheet entrance: a parent-child table (CSV/TSV) becomes a
 *  chart in one call. The converted lineage is held in memory only
 *  (under the synthetic name below, made the default), so the query
 *  verbs can follow up on it; nothing is ever written to disk. */
export const SESSION_FILE = "(session table)";
const TABLE_PROPS = {
  text: { type: "string", description: "The CSV/TSV table itself, pasted. First row is the header." },
  file: { type: "string", description: "Or: a .csv/.tsv file inside the served data directory." },
  mapping: {
    type: "object",
    description: "Optional column mapping, header name or 0-based index per role: parent, child, qty, name, parent_name, child_name. " +
      "Without it, a fixed header dictionary is tried; if the parent/child columns cannot be resolved unambiguously, a mapping proposal is returned and nothing is converted.",
    additionalProperties: { type: ["string", "integer"] },
  },
};
tools.push(
  {
    name: "sheet_from_table",
    description: "Turn a parent-child table (CSV/TSV: parent code, child code, qty, name) into a lineage chart in one call: " +
      "convert, validate, render. Returns a PNG image (the face hosts display), the SVG original, the issues list, the converted keifu JSON and a Mermaid fallback. " +
      "The converted lineage is held in this session (file name \"(session table)\", made the default) for follow-up questions; nothing is written to disk.",
    inputSchema: { type: "object", properties: TABLE_PROPS },
  },
  {
    name: "from_table",
    description: "Convert a parent-child table (CSV/TSV) to keifu JSON only: the JSON and its issues. " +
      "The result is held in this session (file name \"(session table)\", made the default), so render and the query verbs can follow up.",
    inputSchema: { type: "object", properties: TABLE_PROPS },
  },
  {
    name: "render",
    description: "Render the loaded lineage as a chart: PNG image, SVG original and Mermaid fallback, with the issues list.",
    inputSchema: { type: "object", properties: { ...FILE_PROP } },
  },
  {
    name: "from_transcript",
    description: "Convert a meeting transcript (WebVTT or SRT, as exported by Zoom, Meet or Teams) to keifu JSON: " +
      "the meeting as root, each utterance a node labelled with its speaker, consecutive utterances chained with \"next\" edges " +
      "that carry the silence between them. Utterances without an attributed speaker are kept under \"[不明]\", never dropped; " +
      "when no cue carries attribution the conversion still succeeds and the answer's warnings say so. " +
      "The result is held in this session (file name \"(session table)\", made the default), so render and the query verbs can follow up.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The transcript itself, pasted (WebVTT or SRT)." },
        file: { type: "string", description: "Or: a .vtt/.srt file inside the served data directory." },
        title: { type: "string", description: "Optional label for the meeting root node." },
      },
    },
  },
);

/** Resolve a table file inside the served directory, same discipline
 *  as confineToDir but with its own fixed message and a .csv/.tsv
 *  extension requirement. */
export function confineTableFile(name, servedDir) {
  const reject = () => {
    throw new Error("table file must be a .csv or .tsv file inside the served data directory");
  };
  if (typeof name !== "string" || !name || !/\.(csv|tsv)$/i.test(name)) reject();
  for (const base of [servedDir, process.cwd()]) {
    let real;
    try { real = realpathSync(resolve(base, name)); } catch { continue; }
    if (real.startsWith(servedDir + sep)) return real;
  }
  reject();
}

function tableText(args) {
  if (typeof args.text === "string") {
    if (args.text.length > MAX_TEXT_CHARS)
      throw new Error(`table text is too large: ${args.text.length} characters (limit ${MAX_TEXT_CHARS})`);
    return args.text;
  }
  if (typeof args.file === "string") {
    const { dir } = served.get(defaultFile);
    const path = confineTableFile(args.file, dir);
    const buf = readFileSync(path);
    if (buf.length > MAX_FILE_BYTES)
      throw new Error(`table file is too large: ${buf.length} bytes (limit ${MAX_FILE_BYTES})`);
    return buf.toString("utf8");
  }
  throw new Error('needs "text" (pasted CSV/TSV) or "file" (a .csv/.tsv in the served directory)');
}

function issueText(p) {
  if (p.kind === "duplicate-id") return `duplicate id: ${p.id} appears ${p.count} times`;
  if (p.kind === "dangling-edge")
    return `dangling edge: ${p.from} -> ${p.to} (${p.missing === "both" ? "both ends" : p.missing} not in nodes)`;
  if (p.kind === "cycle") return `cycle: ${p.path.join(" -> ")}`;
  return JSON.stringify(p);
}

/** Convert the caller's table and hold the result as the session's
 *  default lineage. Returns { conv, problems } or { proposal }. */
function convertAndHold(args) {
  const conv = convertTable(tableText(args), args.mapping);
  if (!conv.ok) return { proposal: conv.proposal };
  const fallback = served.get(defaultFile);
  served.set(SESSION_FILE, { data: conv.data, dir: fallback.dir });
  defaultFile = SESSION_FILE;
  return { conv, problems: validate(conv.data) };
}

/** The chart bundle as MCP content blocks: PNG image (what hosts
 *  display), the summary + issues as JSON text, the SVG as an embedded
 *  resource (the keepable original), the keifu JSON, Mermaid text. */
async function chartContent(data, problems, extra = {}) {
  const { svg, png, pngNote } = await renderChart(data);
  const summary = {
    schema: 1,
    status: "ok",
    nodes: data.nodes.length,
    edges: data.edges.length,
    issues: problems.map((p) => ({ kind: p.kind, text: issueText(p) })),
    ...extra,
    ...(pngNote ? { png_note: pngNote } : {}),
  };
  const blocks = [];
  if (png) blocks.push({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
  blocks.push({ type: "text", text: JSON.stringify(summary) });
  blocks.push({
    type: "resource",
    resource: { uri: "keifu://chart.svg", mimeType: "image/svg+xml", text: svg },
  });
  blocks.push({ type: "text", text: "keifu JSON:\n" + JSON.stringify(data) });
  blocks.push({ type: "text", text: "Mermaid:\n```mermaid\n" + toMermaid(data) + "\n```" });
  return blocks;
}

async function sheetFromTable(args) {
  const { conv, problems, proposal } = convertAndHold(args);
  if (proposal) return [{ type: "text", text: JSON.stringify(proposal) }];
  return chartContent(conv.data, problems, {
    tool: "sheet_from_table",
    mapping: conv.mappingUsed,
    warnings: conv.warnings,
    held_as: SESSION_FILE,
  });
}

function fromTable(args) {
  const { conv, problems, proposal } = convertAndHold(args);
  if (proposal) return [{ type: "text", text: JSON.stringify(proposal) }];
  const summary = {
    schema: 1,
    tool: "from_table",
    status: "ok",
    nodes: conv.data.nodes.length,
    edges: conv.data.edges.length,
    issues: problems.map((p) => ({ kind: p.kind, text: issueText(p) })),
    mapping: conv.mappingUsed,
    warnings: conv.warnings,
    held_as: SESSION_FILE,
  };
  return [
    { type: "text", text: JSON.stringify(summary) },
    { type: "text", text: "keifu JSON:\n" + JSON.stringify(conv.data) },
  ];
}

/** Resolve a transcript file inside the served directory, same
 *  discipline as confineTableFile with .vtt/.srt extensions. */
export function confineTranscriptFile(name, servedDir) {
  const reject = () => {
    throw new Error("transcript file must be a .vtt or .srt file inside the served data directory");
  };
  if (typeof name !== "string" || !name || !/\.(vtt|srt)$/i.test(name)) reject();
  for (const base of [servedDir, process.cwd()]) {
    let real;
    try { real = realpathSync(resolve(base, name)); } catch { continue; }
    if (real.startsWith(servedDir + sep)) return real;
  }
  reject();
}

function transcriptText(args) {
  if (typeof args.text === "string") {
    if (args.text.length > MAX_TRANSCRIPT_CHARS)
      throw new Error(`transcript text is too large: ${args.text.length} characters (limit ${MAX_TRANSCRIPT_CHARS})`);
    return args.text;
  }
  if (typeof args.file === "string") {
    const { dir } = served.get(defaultFile);
    const path = confineTranscriptFile(args.file, dir);
    const buf = readFileSync(path);
    if (buf.length > MAX_TRANSCRIPT_BYTES)
      throw new Error(`transcript file is too large: ${buf.length} bytes (limit ${MAX_TRANSCRIPT_BYTES})`);
    return buf.toString("utf8");
  }
  throw new Error('needs "text" (pasted WebVTT/SRT) or "file" (a .vtt/.srt in the served directory)');
}

/** Convert the caller's transcript and hold the result as the
 *  session's default lineage, exactly like a converted table. */
function fromTranscript(args) {
  const conv = convertTranscript(transcriptText(args), { title: args.title });
  const fallback = served.get(defaultFile);
  served.set(SESSION_FILE, { data: conv.data, dir: fallback.dir });
  defaultFile = SESSION_FILE;
  const problems = validate(conv.data);
  const summary = {
    schema: 1,
    tool: "from_transcript",
    status: "ok",
    format: conv.format,
    nodes: conv.data.nodes.length,
    edges: conv.data.edges.length,
    speakers: conv.speakers,
    issues: problems.map((p) => ({ kind: p.kind, text: issueText(p) })),
    warnings: conv.warnings,
    held_as: SESSION_FILE,
  };
  return [
    { type: "text", text: JSON.stringify(summary) },
    { type: "text", text: "keifu JSON:\n" + JSON.stringify(conv.data) },
  ];
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function callTool(name, args = {}) {
  if (name === "sheet_from_table") return sheetFromTable(args);
  if (name === "from_table") return fromTable(args);
  if (name === "from_transcript") return fromTranscript(args);
  if (name === "render") {
    const { data } = pickFile(args);
    return chartContent(data, validate(data), { tool: "render" });
  }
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
  // Requests are handled one at a time, in arrival order: the server
  // was fully synchronous before the chart tools, and session state
  // (a converted table becoming the default) makes order semantic.
  let chain = Promise.resolve();
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    chain = chain.then(() => handleMessage(msg)).catch(() => {});
  });

  async function handleMessage(msg) {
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
        const out = await callTool(params?.name, params?.arguments);
        reply(id, { content: Array.isArray(out) ? out : [{ type: "text", text: out }] });
      } catch (e) {
        reply(id, { content: [{ type: "text", text: `error: ${e.message}` }], isError: true });
      }
    } else if (id !== undefined) {
      fail(id, -32601, `method not found: ${method}`);
    }
  }
}
