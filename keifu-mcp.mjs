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
 * meeting transcripts (WebVTT / SRT). Table files may also be Excel
 * (.xlsx) or SQLite (.sqlite/.db), read by keifu-workbook.mjs with no
 * added dependency (a minimal zip/XML reader; the built-in
 * node:sqlite, opened read-only).
 * Three layers face the agent before and after the drawing: propose
 * (keifu-propose.mjs) ranks the family's views for a described data
 * profile before anything is drawn; render_check (keifu-check.mjs)
 * measures the drawn chart itself — crossings and label collisions
 * the grammar check cannot see; and the family's published sample
 * sheets are served as MCP resources (keifu-resources.mjs), so an
 * arriving agent has worked examples, not just the grammar.
 * quick (keifu-quick.mjs) is the minimal front door over all of
 * it: data in (a pasted table or a keifu JSON dataset), and out
 * come the consultation, the chart, its measurement, and the
 * generated keifu JSON itself as a receipt.
 * With --http the same tools are served over MCP Streamable HTTP,
 * bound to localhost by default. Remote mode is stricter in two
 * ways. Files: reads are confined to an explicitly configured
 * allowed root (--root), and without one the file-reading tools
 * refuse. Requests: a bearer token is always required — pass one
 * with --token or KEIFU_MCP_TOKEN, or the server generates one at
 * startup and prints it to stderr — and the Host header must name
 * the bound host, so a web page cannot reach the listener through
 * DNS rebinding. Each HTTP session (Mcp-Session-Id) holds its own
 * converted table; stdio is a single implicit session.
 */
import { createInterface } from "node:readline";
import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { basename, dirname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as core from "@taisukey/keifu-tui/core";
import { convertTable, MAX_TEXT_CHARS, MAX_FILE_BYTES } from "./keifu-table.mjs";
import { convertTranscript, MAX_TRANSCRIPT_CHARS, MAX_TRANSCRIPT_BYTES } from "./keifu-transcript.mjs";
import { readXlsx, readSqlite, rowsToCsv } from "./keifu-workbook.mjs";
import { renderChart } from "./keifu-render.mjs";
import { propose } from "./keifu-propose.mjs";
import { checkChart } from "./keifu-check.mjs";
import { planViews } from "./keifu-quick.mjs";
import { listResources, readResource } from "./keifu-resources.mjs";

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

/** File confinement state. Stdio mode (the default) never sets these:
 *  reads stay inside the served data directory, with relative paths
 *  also tried against the working directory. HTTP mode is stricter:
 *  an explicitly configured allowed root (--root) replaces the served
 *  directory as the one accepted tree, and without a root every file
 *  read is refused — the local premise does not carry over to a
 *  network listener unchanged. */
let allowedRoot = null;
let rootRequired = false;

function confineBases(servedDir) {
  if (rootRequired)
    throw new Error("file reading is disabled in remote mode without an allowed root: restart with --root <dir> to allow reads inside that directory");
  return allowedRoot ? [allowedRoot] : [servedDir, process.cwd()];
}
const insideDir = (real, dir) => real === dir || real.startsWith(dir + sep);
const areaName = () => (allowedRoot ? "allowed root directory" : "served data directory");

/** Resolve a diff target inside the served directory, or reject with one
 *  fixed message. Relative paths are tried against the served directory
 *  first, then the working directory; the realpath must stay inside. */
export function confineToDir(otherFile, servedDir) {
  const reject = () => {
    throw new Error(`diff other_file must be a keifu JSON file inside the ${areaName()}`);
  };
  if (typeof otherFile !== "string" || !otherFile) reject();
  const acceptDir = allowedRoot ?? servedDir;
  for (const base of confineBases(servedDir)) {
    let real;
    try { real = realpathSync(resolve(base, otherFile)); } catch { continue; }
    if (insideDir(real, acceptDir)) return real;
  }
  reject();
}

/** Served files by basename. One file = the original behaviour; several
 *  files = each tool takes an optional "file" argument naming one of them.
 *  Nothing outside this set is readable, except diff's other_file, which
 *  stays confined to the selected file's directory. The served set is
 *  startup configuration, shared by every session and never mutated.
 *
 *  What a session converts (a table or transcript held as "(session
 *  table)" and made its default) is per-session state: stdio has one
 *  implicit session, and each HTTP session id has its own, so one
 *  client's converted table never becomes another client's default. */
const served = new Map();
let initialDefaultName;
function newSessionState() {
  return { held: new Map(), defaultName: undefined };
}
function entryFor(session, name) {
  return session.held.get(name) ?? served.get(name);
}
function currentEntry(session) {
  return entryFor(session, session.defaultName ?? initialDefaultName);
}
function pickFile(session, args) {
  const name = args?.file ?? session.defaultName ?? initialDefaultName;
  const entry = entryFor(session, name);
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
  file: { type: "string", description: "Or: a .csv/.tsv, .xlsx or .sqlite/.db file inside the served data directory (in remote mode: inside the allowed root)." },
  sheet: {
    type: ["string", "integer"],
    description: "For .xlsx/.sqlite files: which sheet, table or view to read, by name or 0-based index. " +
      "Default is the first; the answer lists the available sheets/tables (SQLite views are marked as views) so another can be chosen.",
  },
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
      "The file form may also be an Excel workbook (.xlsx) or a SQLite database (.sqlite/.db); pick a sheet/table with \"sheet\". " +
      "The converted lineage is held in this session (file name \"(session table)\", made the default) for follow-up questions; nothing is written to disk.",
    inputSchema: { type: "object", properties: TABLE_PROPS },
  },
  {
    name: "from_table",
    description: "Convert a parent-child table (CSV/TSV, or an .xlsx sheet / SQLite table via \"file\") to keifu JSON only: the JSON and its issues. " +
      "The result is held in this session (file name \"(session table)\", made the default), so render and the query verbs can follow up.",
    inputSchema: { type: "object", properties: TABLE_PROPS },
  },
  {
    name: "render",
    description: "Render the loaded lineage as a chart: PNG image, SVG original and Mermaid fallback, with the issues list.",
    inputSchema: { type: "object", properties: { ...FILE_PROP } },
  },
  {
    name: "render_check",
    description: "Measure the chart render would draw, and report what only the picture shows: an edge whose line crosses a node that is " +
      "neither its parent nor its child, an edge label that lands on a node, an edge label that runs off the canvas. " +
      "Findings carry the measured geometry (the renderer's own layout and text-width estimate); an empty findings list means the picture is clean. " +
      "This checks the drawing, where the issues list in render checks the data.",
    inputSchema: { type: "object", properties: { ...FILE_PROP } },
  },
  {
    name: "propose",
    description: "Consult before drawing: describe your data's shape (counts, whether edges carry quantities, whether quantities are undecided, " +
      "whether the data carries days, its depth, how many revisions exist) and get back the family's views ranked for that shape — each with its reasons, " +
      "the views the profile rules out with their reasons, and a draft keifu grammar for the top candidate to refine. " +
      "Deterministic rules over the profile; no data is read and nothing is drawn. When no view fits, the answer says so and names what is missing.",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string", description: "What you want to show, in your own words. Carried into the answer; the ranking rules read the structured fields." },
        nodes: { type: "integer", minimum: 0, description: "How many nodes the data has." },
        edges: { type: "integer", minimum: 0, description: "How many edges the data has." },
        qty: { type: "boolean", description: "True when edges carry quantities (a count, a weight, an amount)." },
        missing_qty: { type: "boolean", description: "True when some quantities are not decided yet (the grammar's missing)." },
        days: { type: "boolean", description: "True when the data carries days or dates (a time dimension)." },
        depth: { type: "integer", minimum: 0, description: "The longest parent-to-leaf chain, if known." },
        roots: { type: "integer", minimum: 1, description: "How many roots (parentless nodes), if known." },
        revisions: { type: "integer", minimum: 1, default: 1, description: "How many revisions of the data exist to compare. 2 or more makes diff a candidate." },
      },
      required: ["nodes", "edges"],
    },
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

/** quick, the minimal front door: the whole pipeline behind one
 *  small schema — data in, consultation, chart, measurement and
 *  the grammar receipt out (keifu-quick.mjs decides the view). */
tools.push({
  name: "quick",
  description: "The minimal front door: hand over data — a parent-child table as \"text\" (CSV/TSV) or a keifu JSON dataset as \"data\" — and get a chart in one call. " +
    "The server profiles the data, lets propose rank the family's views for its shape, draws the chart, measures it (render_check), and returns the PNG, the SVG and Mermaid, " +
    "the chosen view with its reasons, the measurement findings, and the generated keifu JSON itself as a receipt to keep or correct. " +
    "\"view\" names the view to choose instead of the server's ranked pick. The picture drawn here is the sheet, the one view this server renders; " +
    "when the chosen view is another, the answer names where it is drawn and the receipt is its input. " +
    "A table whose columns cannot be resolved returns the mapping proposal and stops: quick takes no mapping — sheet_from_table is the entrance that takes one. " +
    "The data is held in this session (file name \"(session table)\", made the default) for follow-up questions; nothing is written to disk.",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "A parent-child table (CSV/TSV), pasted. First row is the header." },
      data: { type: "object", description: "Or: a keifu JSON dataset, {\"grammar\": 1, \"nodes\": [...], \"edges\": [...]}." },
      view: {
        type: "string",
        enum: ["diff", "flow", "sankey", "sheet", "matrix", "tree", "cards"],
        description: "Optional: choose this view instead of the server's ranked pick.",
      },
    },
  },
});

/** Resolve a table file inside the served directory, same discipline
 *  as confineToDir but with its own fixed message and an extension
 *  requirement (.csv/.tsv text, .xlsx workbook, .sqlite/.db database). */
export function confineTableFile(name, servedDir) {
  const reject = () => {
    throw new Error(`table file must be a .csv, .tsv, .xlsx or .sqlite file inside the ${areaName()}`);
  };
  if (typeof name !== "string" || !name || !/\.(csv|tsv|xlsx|sqlite|db)$/i.test(name)) reject();
  const acceptDir = allowedRoot ?? servedDir;
  for (const base of confineBases(servedDir)) {
    let real;
    try { real = realpathSync(resolve(base, name)); } catch { continue; }
    if (real.startsWith(acceptDir + sep)) return real;
  }
  reject();
}

/** The caller's table as delimited text plus its source description.
 *  Pasted text stays CSV/TSV; a file may also be .xlsx (first sheet by
 *  default) or .sqlite/.db (first table or view), read by keifu-workbook.mjs
 *  and serialized back to CSV so one conversion path serves all four
 *  formats. The source block (format, sheet/table list, which one was
 *  read) travels into the answer, so a caller can pick another sheet
 *  with the "sheet" argument instead of guessing. */
async function tableSource(session, args) {
  if (typeof args.text === "string") {
    if (args.text.length > MAX_TEXT_CHARS)
      throw new Error(`table text is too large: ${args.text.length} characters (limit ${MAX_TEXT_CHARS})`);
    return { text: args.text, source: { format: "text" } };
  }
  if (typeof args.file === "string") {
    const { dir } = currentEntry(session);
    const path = confineTableFile(args.file, dir);
    const ext = path.split(".").pop().toLowerCase();
    if (ext === "sqlite" || ext === "db") {
      // readSqlite applies the file-size cap itself, before opening.
      const book = await readSqlite(path, args.sheet);
      return {
        text: rowsToCsv(book.rows),
        source: {
          format: "sqlite", tables: book.entries, table_used: book.name,
          ...(book.truncated ? { truncated: true } : {}),
        },
        warnings: book.warnings,
      };
    }
    const buf = readFileSync(path);
    if (buf.length > MAX_FILE_BYTES)
      throw new Error(`table file is too large: ${buf.length} bytes (limit ${MAX_FILE_BYTES})`);
    if (ext === "xlsx") {
      const book = readXlsx(buf, args.sheet);
      return {
        text: rowsToCsv(book.rows),
        source: { format: "xlsx", sheets: book.sheets, sheet_used: book.name },
        warnings: book.warnings,
      };
    }
    return { text: buf.toString("utf8"), source: { format: ext } };
  }
  throw new Error('needs "text" (pasted CSV/TSV) or "file" (a .csv/.tsv/.xlsx/.sqlite in the served directory)');
}

function issueText(p) {
  if (p.kind === "duplicate-id") return `duplicate id: ${p.id} appears ${p.count} times`;
  if (p.kind === "dangling-edge")
    return `dangling edge: ${p.from} -> ${p.to} (${p.missing === "both" ? "both ends" : p.missing} not in nodes)`;
  if (p.kind === "cycle") return `cycle: ${p.path.join(" -> ")}`;
  return JSON.stringify(p);
}

/** Convert the caller's table and hold the result as the session's
 *  default lineage. Returns { conv, problems, source } or { proposal }
 *  (the proposal carries the source block too, so the caller learns
 *  which sheets/tables exist while settling the mapping). */
async function convertAndHold(session, args) {
  const { text, source, warnings } = await tableSource(session, args);
  const conv = convertTable(text, args.mapping);
  if (!conv.ok) return { proposal: { ...conv.proposal, source } };
  if (warnings?.length) conv.warnings = [...warnings, ...conv.warnings];
  const fallback = currentEntry(session);
  session.held.set(SESSION_FILE, { data: conv.data, dir: fallback.dir });
  session.defaultName = SESSION_FILE;
  return { conv, problems: validate(conv.data), source };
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

async function sheetFromTable(session, args) {
  const { conv, problems, proposal, source } = await convertAndHold(session, args);
  if (proposal) return [{ type: "text", text: JSON.stringify(proposal) }];
  return chartContent(conv.data, problems, {
    tool: "sheet_from_table",
    mapping: conv.mappingUsed,
    warnings: conv.warnings,
    source,
    held_as: SESSION_FILE,
  });
}

async function fromTable(session, args) {
  const { conv, problems, proposal, source } = await convertAndHold(session, args);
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
    source,
    held_as: SESSION_FILE,
  };
  return [
    { type: "text", text: JSON.stringify(summary) },
    { type: "text", text: "keifu JSON:\n" + JSON.stringify(conv.data) },
  ];
}

/** quick's JSON input, shape-guarded before validate() or the
 *  renderer see it, the way the table layer guards its text. */
function quickDataArg(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      !Array.isArray(value.nodes) || !Array.isArray(value.edges))
    throw new Error('tool quick needs "data" to be a keifu JSON object with "nodes" and "edges" arrays');
  return value;
}

/** quick: the minimal front door. Data in — a pasted table through
 *  the same conversion as sheet_from_table (held by convertAndHold),
 *  or a keifu JSON dataset as given — then the consultation
 *  (keifu-quick.mjs), the chart, its measurement, and the produced
 *  keifu JSON as a receipt, all in one answer. An ambiguous table
 *  returns the mapping proposal and stops, exactly as at the
 *  explicit entrance; a dataset with no nodes returns propose's
 *  no-fit, naming what is missing, with no picture — and nothing
 *  is held for it, so an empty answer never becomes the default. */
async function quick(session, args) {
  let data, problems, extra;
  if (args.data !== undefined) {
    data = quickDataArg(args.data);
    problems = validate(data);
    extra = { input: "json" };
  } else if (typeof args.text === "string") {
    const r = await convertAndHold(session, { text: args.text });
    if (r.proposal) {
      return [{
        type: "text",
        text: JSON.stringify({
          ...r.proposal, tool: "quick",
          note: "quick takes no mapping argument; call sheet_from_table with the mapping to settle it there, or fix the headers.",
        }),
      }];
    }
    data = r.conv.data;
    problems = r.problems;
    extra = {
      input: "table", mapping: r.conv.mappingUsed,
      warnings: r.conv.warnings, source: r.source,
    };
  } else {
    throw new Error('tool quick needs "text" (a pasted CSV/TSV table) or "data" (a keifu JSON object)');
  }
  const plan = planViews(data, args.view);
  if (plan.status === "no-fit") {
    return [{
      type: "text",
      text: JSON.stringify({
        schema: 1, tool: "quick", status: "no-fit", ...extra,
        profile: plan.profile, missing: plan.missing, next_step: plan.next_step,
      }),
    }];
  }
  if (extra.input === "json") {
    const fallback = currentEntry(session);
    session.held.set(SESSION_FILE, { data, dir: fallback.dir });
    session.defaultName = SESSION_FILE;
  }
  const findings = checkChart(data);
  return chartContent(data, problems, {
    tool: "quick",
    ...extra,
    held_as: SESSION_FILE,
    profile: plan.profile,
    chosen_view: plan.chosen,
    candidates: plan.answer.candidates,
    not_recommended: plan.answer.not_recommended,
    drawn_view: "sheet",
    ...(plan.chosen.view !== "sheet"
      ? {
          view_note: "the picture in this answer is the sheet — the one view this server draws. " +
            `${plan.chosen.view} is drawn by ${plan.chosen.render_with}; the keifu JSON in this answer is its input.`,
        }
      : {}),
    render_check: { status: findings.length ? "findings" : "ok", findings },
  });
}

/** Resolve a transcript file inside the served directory, same
 *  discipline as confineTableFile with .vtt/.srt extensions. */
export function confineTranscriptFile(name, servedDir) {
  const reject = () => {
    throw new Error(`transcript file must be a .vtt or .srt file inside the ${areaName()}`);
  };
  if (typeof name !== "string" || !name || !/\.(vtt|srt)$/i.test(name)) reject();
  const acceptDir = allowedRoot ?? servedDir;
  for (const base of confineBases(servedDir)) {
    let real;
    try { real = realpathSync(resolve(base, name)); } catch { continue; }
    if (real.startsWith(acceptDir + sep)) return real;
  }
  reject();
}

function transcriptText(session, args) {
  if (typeof args.text === "string") {
    if (args.text.length > MAX_TRANSCRIPT_CHARS)
      throw new Error(`transcript text is too large: ${args.text.length} characters (limit ${MAX_TRANSCRIPT_CHARS})`);
    return args.text;
  }
  if (typeof args.file === "string") {
    const { dir } = currentEntry(session);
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
function fromTranscript(session, args) {
  const conv = convertTranscript(transcriptText(session, args), { title: args.title });
  const fallback = currentEntry(session);
  session.held.set(SESSION_FILE, { data: conv.data, dir: fallback.dir });
  session.defaultName = SESSION_FILE;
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

/** Requests are handled one at a time, in arrival order, on either
 *  transport: session state (a converted table becoming the default)
 *  makes order semantic. One shared queue serializes both wires. */
let chain = Promise.resolve();
function enqueue(fn) {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

/** One JSON-RPC dispatcher bound to a transport's send function and
 *  to one session's state. The stdio transport writes
 *  newline-delimited JSON to stdout and owns the single stdio
 *  session; each HTTP session gets its own dispatcher over its own
 *  state. Tools and error shapes are identical on either wire. */
function makeHandler(send, session) {
  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  return async function handleMessage(msg) {
    const { id, method, params } = msg ?? {};
    if (method === "initialize") {
      const asked = params?.protocolVersion;
      reply(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(asked)
          ? asked
          : SUPPORTED_PROTOCOLS[SUPPORTED_PROTOCOLS.length - 1],
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "keifu-mcp", version: VERSION },
      });
    } else if (method === "notifications/initialized" || method === "notifications/cancelled") {
      // no reply
    } else if (method === "ping") {
      reply(id, {});
    } else if (method === "tools/list") {
      reply(id, { tools });
    } else if (method === "resources/list") {
      reply(id, { resources: listResources() });
    } else if (method === "resources/read") {
      try {
        reply(id, { contents: [readResource(params?.uri)] });
      } catch (e) {
        fail(id, -32602, e.message);
      }
    } else if (method === "tools/call") {
      try {
        const out = await callTool(session, params?.name, params?.arguments);
        reply(id, { content: Array.isArray(out) ? out : [{ type: "text", text: out }] });
      } catch (e) {
        reply(id, { content: [{ type: "text", text: `error: ${e.message}` }], isError: true });
      }
    } else if (id !== undefined) {
      fail(id, -32601, `method not found: ${method}`);
    }
  };
}

/** The one implicit session of the stdio transport. */
const stdioSession = newSessionState();
const stdioHandle = makeHandler(
  (msg) => process.stdout.write(JSON.stringify(msg) + "\n"), stdioSession);

/** POST body cap for the HTTP transport. */
export const MAX_HTTP_BYTES = 4194304;

/** An HTTP session idle longer than this is discarded, state and all. */
export const SESSION_TTL_MS = 30 * 60 * 1000;

/** At most this many HTTP sessions may be alive at once. A further
 *  initialize is refused with a fixed message instead of letting
 *  session state grow without bound. */
export const MAX_HTTP_SESSIONS = 32;

/** MCP Streamable HTTP. initialize opens a session: the response
 *  carries its id in the Mcp-Session-Id header, later requests must
 *  present it (an unknown or expired id is a 404, a missing one a
 *  400), and DELETE ends the session. A POST is answered as plain
 *  JSON, or as an SSE stream of message events when the client's
 *  Accept asks for text/event-stream without application/json; GET
 *  with a session and Accept: text/event-stream opens the
 *  server-to-client SSE stream (this server never initiates
 *  messages, so the stream carries only keepalive comments).
 *  A bearer token is required on every request — HTTP mode never
 *  runs unauthenticated — and the Host header must name the bound
 *  host, which is what keeps a web page from reaching this listener
 *  through DNS rebinding. Each session holds its own converted
 *  table; nothing leaks between sessions. At most MAX_HTTP_SESSIONS
 *  sessions may be open at once; a further initialize is refused. */
export function startHttp({ host, port, token }) {
  if (typeof token !== "string" || token === "")
    throw new Error("http mode requires a non-empty bearer token");
  const wildcard = host === "0.0.0.0" || host === "::";
  const allowedHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
  if (!wildcard) allowedHosts.add(String(host).toLowerCase());
  const hostOk = (req) => {
    if (wildcard) return true;
    const h = req.headers.host;
    if (!h) return false;
    const name = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0];
    return allowedHosts.has(name.toLowerCase());
  };
  const sessions = new Map();
  function endSession(id) {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    for (const res of s.streams) { try { res.end(); } catch {} }
    s.streams.clear();
  }
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions)
      if (now - s.lastUsed > SESSION_TTL_MS) endSession(id);
  }, 60000);
  sweep.unref?.();
  function liveSession(id) {
    const s = sessions.get(id);
    if (!s) return undefined;
    if (Date.now() - s.lastUsed > SESSION_TTL_MS) { endSession(id); return undefined; }
    return s;
  }
  function newHttpSession() {
    const s = {
      state: newSessionState(), lastUsed: Date.now(),
      streams: new Set(), collector: null, handler: null,
    };
    s.handler = makeHandler((msg) => { s.collector?.push(msg); }, s.state);
    return s;
  }
  /** Run one message through the shared queue under this session and
   *  return the response objects it produced (none for a
   *  notification). Requests are serialized, so one collector per
   *  session is safe. */
  function dispatch(s, msg) {
    return enqueue(async () => {
      s.collector = [];
      await s.handler(msg);
      const out = s.collector;
      s.collector = null;
      s.lastUsed = Date.now();
      return out;
    });
  }
  const server = createServer((req, res) => {
    const json = (code, obj, headers = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...headers });
      res.end(obj === undefined ? "" : JSON.stringify(obj));
    };
    if (!hostOk(req)) return json(403, { error: "forbidden host" });
    // The auth scheme is case-insensitive (RFC 9110); the token is
    // not. Compare the credential alone, in constant time.
    const credential = /^bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
    const got = Buffer.from(credential ?? "");
    const want = Buffer.from(token);
    if (credential === undefined || got.length !== want.length || !timingSafeEqual(got, want))
      return json(401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
    let pathname;
    try { pathname = new URL(req.url, "http://localhost").pathname; } catch { pathname = ""; }
    if (pathname !== "/mcp") return json(404, { error: "not found" });
    const sid = req.headers["mcp-session-id"];
    if (req.method === "DELETE") {
      if (sid && liveSession(sid)) { endSession(sid); return json(200); }
      return json(404, { error: "session not found" });
    }
    if (req.method === "GET") {
      if (!sid) return json(405, { error: "method not allowed" }, { allow: "POST, DELETE" });
      const s = liveSession(sid);
      if (!s) return json(404, { error: "session not found" });
      if (!(req.headers.accept ?? "").includes("text/event-stream"))
        return json(406, { error: "the GET stream requires Accept: text/event-stream" });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": keifu-mcp session stream\n\n");
      s.streams.add(res);
      s.lastUsed = Date.now();
      const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 25000);
      ping.unref?.();
      req.on("close", () => { clearInterval(ping); s.streams.delete(res); });
      return;
    }
    if (req.method !== "POST") return json(405, { error: "method not allowed" }, { allow: "POST, GET, DELETE" });
    const accept = req.headers.accept ?? "";
    if (accept && !accept.includes("application/json") &&
        !accept.includes("text/event-stream") && !accept.includes("*/*"))
      return json(406, { error: "not acceptable" });
    let size = 0, tooBig = false;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_HTTP_BYTES) tooBig = true;
      else chunks.push(c);
    });
    req.on("end", async () => {
      if (tooBig) return json(413, { error: "request too large" });
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); }
      const batch = Array.isArray(parsed);
      const messages = batch ? parsed : [parsed];
      // Every message must be a JSON-RPC request/notification object
      // (an object with a string method). Anything else — a scalar, a
      // null, an empty batch, an object with no method — is an
      // Invalid Request, refused whole with -32600 instead of being
      // silently accepted as a 202 with no answer. (MCP itself no
      // longer batches; the batch path here is JSON-RPC's, and a
      // malformed payload has no session to answer under anyway.)
      const isMessage = (m) => m !== null && typeof m === "object" &&
        !Array.isArray(m) && typeof m.method === "string";
      if (!messages.length || !messages.every(isMessage))
        return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } });
      let s, newSid;
      const initMsg = messages.find((m) => m?.method === "initialize" && m.id !== undefined);
      if (initMsg) {
        // Reap expired sessions first, so the cap counts only the living.
        const now = Date.now();
        for (const [id, old] of sessions)
          if (now - old.lastUsed > SESSION_TTL_MS) endSession(id);
        if (sessions.size >= MAX_HTTP_SESSIONS)
          return json(429, { jsonrpc: "2.0", id: initMsg.id, error: { code: -32000, message: `too many sessions: at most ${MAX_HTTP_SESSIONS} sessions may be open at once` } });
        newSid = randomUUID();
        s = newHttpSession();
        sessions.set(newSid, s);
      } else {
        if (!sid)
          return json(400, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "missing Mcp-Session-Id header (initialize first)" } });
        s = liveSession(sid);
        if (!s)
          return json(404, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "session not found" } });
      }
      const headers = newSid ? { "mcp-session-id": newSid } : {};
      const responses = [];
      for (const m of messages) responses.push(...await dispatch(s, m));
      if (!responses.length) return json(202, undefined, headers);
      if (accept.includes("text/event-stream") && !accept.includes("application/json")) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", ...headers });
        for (const r of responses) res.write(`event: message\ndata: ${JSON.stringify(r)}\n\n`);
        res.end();
        return;
      }
      return json(200, batch ? responses : responses[0], headers);
    });
    req.on("error", () => { try { res.destroy(); } catch {} });
  });
  server.listen(port, host, () => {
    const bound = server.address();
    console.error(
      `keifu-mcp: http listening on http://${host}:${bound.port}/mcp ` +
      `(root: ${allowedRoot ?? "none — file reading disabled"}, token: required)`);
  });
  return server;
}

async function callTool(session, name, args = {}) {
  if (name === "sheet_from_table") return sheetFromTable(session, args);
  if (name === "from_table") return fromTable(session, args);
  if (name === "from_transcript") return fromTranscript(session, args);
  if (name === "quick") return quick(session, args);
  // propose consults on a profile alone: no served file is read,
  // so it answers even before the caller has data in keifu form.
  if (name === "propose") return JSON.stringify(propose(args));
  if (name === "render") {
    const { data } = pickFile(session, args);
    return chartContent(data, validate(data), { tool: "render" });
  }
  if (name === "render_check") {
    const { data } = pickFile(session, args);
    const findings = checkChart(data);
    return JSON.stringify({
      schema: 1, tool: "render_check",
      status: findings.length ? "findings" : "ok",
      nodes: data.nodes.length, edges: data.edges.length,
      findings,
    });
  }
  const { data, dir: servedDir } = pickFile(session, args);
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
  const argv = process.argv.slice(2);
  const files = [];
  const opts = {
    http: false, host: "127.0.0.1",
    port: Number(process.env.KEIFU_MCP_PORT || 8377),
    root: null, token: process.env.KEIFU_MCP_TOKEN || null,
    allowNonlocalhost: false,
  };
  let tokenGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--http") opts.http = true;
    else if (a === "--allow-nonlocalhost") opts.allowNonlocalhost = true;
    else if (a === "--port") opts.port = Number(argv[++i]);
    else if (a === "--host") opts.host = argv[++i];
    else if (a === "--root") opts.root = argv[++i];
    else if (a === "--token") { opts.token = argv[++i]; tokenGiven = true; }
    else if (a.startsWith("--")) { console.error(`keifu-mcp: unknown option: ${a}`); process.exit(2); }
    else files.push(a);
  }
  if (!files.length) {
    console.error("usage: keifu-mcp <data.json> [more.json ...] [--http [--port N] [--host H] [--root DIR] [--token T] [--allow-nonlocalhost]]");
    process.exit(2);
  }
  if (opts.http) {
    if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
      console.error(`keifu-mcp: invalid --port: ${opts.port}`);
      process.exit(2);
    }
    if (tokenGiven && !opts.token) {
      console.error("keifu-mcp: --token was given an empty value; omit --token to have a token generated for the run");
      process.exit(2);
    }
    const local = ["127.0.0.1", "::1", "localhost"].includes(opts.host);
    if (!local && !opts.allowNonlocalhost) {
      console.error(`keifu-mcp: refusing to bind ${opts.host} without --allow-nonlocalhost`);
      process.exit(2);
    }
    // A token is mandatory in HTTP mode, localhost included: without
    // one, a web page could reach the listener through DNS rebinding.
    // Rather than refusing to start, generate one for the run and
    // print it where the operator can read it (stderr).
    if (!opts.token) {
      opts.token = randomBytes(24).toString("hex");
      console.error(`keifu-mcp: no bearer token configured; generated one for this run: ${opts.token}`);
      console.error("keifu-mcp: send it as the \"Authorization: Bearer <token>\" header, or choose your own with --token / KEIFU_MCP_TOKEN");
    }
    if (!local) console.error(`keifu-mcp: warning: serving beyond localhost (${opts.host})`);
    if (opts.root) {
      try { allowedRoot = realpathSync(resolve(opts.root)); }
      catch { console.error(`keifu-mcp: --root is not a readable directory: ${opts.root}`); process.exit(2); }
    } else {
      rootRequired = true;
    }
  }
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
  initialDefaultName = basename(files[0]);

  if (opts.http) {
    startHttp(opts);
  } else {
    const rl = createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      enqueue(() => stdioHandle(msg));
    });
  }
}
