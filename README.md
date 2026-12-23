# keifu-mcp

<p align="center"><img src="assets/icon.png" alt="keifu-mcp icon" width="88"></p>

<p align="center">
  <a href="https://deepwiki.com/taisukey/keifu-mcp"><img src="https://devin.ai/assets/askdeepwiki.png" alt="Ask DeepWiki" height="20"></a>
</p>

An MCP server for [keifu](https://github.com/taisukey/keifu) lineage data.
Agents ask the lineage instead of driving a screen.

keifu declares a lineage — a bill of materials, a family tree, a
dependency graph — as one JSON file. keifu-tui lets a human check it in
the terminal. keifu-mcp opens the same data to AI agents through the
Model Context Protocol: nineteen tools — eleven read-only questions,
answers with evidence (depth and the edges they came through), two
text renders, a three-tool table entrance that turns a parent-child
table into a chart, a transcript entrance that does the same for
a meeting transcript, a consultation tool that ranks the family's
views for a described data profile before anything is drawn, and a
render check that measures the drawn chart itself. The family's
published sample sheets are served as MCP resources, so an arriving
agent has worked examples, not just the grammar. No write verbs,
no screen driving.

## Try it

```sh
npx @taisukey/keifu-mcp path/to/your-lineage.json
```

The server speaks MCP over stdio. Point your agent at it, for example
in Opencode (`~/.config/opencode/opencode.jsonc`):

```jsonc
"mcp": {
  "keifu": {
    "type": "local",
    "command": ["npx", "-y", "@taisukey/keifu-mcp", "/absolute/path/to/bom.json"],
    "enabled": true
  }
}
```

Claude Code, Cursor and other MCP clients take the same command in
their own config shape.

## Tools

| Tool | Arguments | Answers |
|---|---|---|
| `ancestors` | `id` | Everything a node depends on, with depth and via edges |
| `descendants` | `id` | Everything below a node |
| `path` | `from`, `to` | Shortest directed path, plus how many others exist |
| `node` | `id` | One node's details, parents and children |
| `search` | `term` | Nodes matching id, label or code |
| `roots` | — | Nodes with no parents |
| `leaves` | — | Nodes with no children |
| `stats` | — | Counts, max depth, multi-parent nodes |
| `where_used` | `id` | Direct users of a node, with quantities |
| `qty` | `id`, `of` (optional) | Quantity roll-up for one unit, or one part with `of` |
| `diff` | `other_file` | Added, removed and changed nodes and edges |
| `to_mermaid` | — | The lineage as a Mermaid flowchart (text) |
| `to_dot` | — | The lineage as Graphviz DOT (text) |
| `sheet_from_table` | `text` or `file`, `mapping` (optional), `sheet` (optional) | A parent-child table (CSV/TSV, or an .xlsx/.sqlite file) as a chart, in one call |
| `from_table` | `text` or `file`, `mapping` (optional), `sheet` (optional) | A parent-child table converted to keifu JSON, with its issues |
| `render` | — | The loaded lineage as a chart (PNG, SVG, Mermaid) |
| `render_check` | — | Measurements of the chart itself: an edge crossing a node it does not touch, an edge label landing on a node, a label running off the canvas |
| `propose` | `nodes`, `edges`, `qty` / `missing_qty` / `days` / `depth` / `roots` / `revisions` / `goal` (optional) | The family's views ranked for a described data profile, each with reasons, the ruled-out views with theirs, and a draft grammar for the top candidate |
| `from_transcript` | `text` or `file`, `title` (optional) | A meeting transcript (WebVTT/SRT, as exported by Zoom, Meet or Teams) converted to keifu JSON, with its issues |

The data file is validated on startup: duplicate ids, dangling edges
and cycles are reported by name and the server refuses to start.
Nothing is repaired silently, and nothing can be written through
these tools. List answers are paged (`limit`/`offset`, default limit
200, with `total` and `truncated` in the answer), and `diff` only
reads files inside the served data file's directory.

## Before and after the drawing

Two tools face the agent on either side of `render`:

- `propose` is the consultation before: describe the shape of
  data you hold — how many nodes and edges, whether the edges
  carry quantities, whether some quantities are undecided,
  whether the data carries days, how deep it runs, how many
  revisions exist — and it ranks the family's views (sheet, tree,
  cards, matrix, flow, sankey, diff) for that shape. Every
  candidate carries its reasons; views the profile rules out are
  named with theirs; the top candidate comes with a draft keifu
  grammar, a template showing the features that view leans on.
  The rules are deterministic and read only the profile — no data
  is read, nothing is drawn, and when no view fits the answer
  says so and names what is missing.
- `render_check` is the measurement after: the `issues` list
  checks the data and the grammar, but some things only a picture
  shows — an edge whose line crosses a node that is neither its
  parent nor its child, an edge label that lands on a node, a
  label that runs off the canvas. `render_check` measures the
  chart `render` would draw, using the renderer's own layout and
  text-width estimate, and returns the findings as structured
  data. An empty list means the picture is clean.

## Resources: the samples, open to agents

The family's sample sheets were published for people, as pages.
They are also MCP resources here, so an agent can read a worked
example before writing grammar of its own. All of them are
fictional; each resource's description names the view it
demonstrates, the grammar features it shows, and the published
sample its data comes from.

| Resource | What it demonstrates |
|---|---|
| `keifu://samples/parts` | A small bill of materials — qty roll-up, kinds, groups, part codes |
| `keifu://samples/coffee` | One cup of coffee back to the cherry — life-unit amounts in meta, labelled edges |
| `keifu://samples/camp-gear` | Camp gear weighed in grams — qty towards a unit node, one `missing` (unweighed) edge |
| `keifu://samples/meeting-ledger` | A meeting ledger — events and days, decision-carrying edges |
| `keifu://samples/flow` | A support desk's request flow — qty and day sets on edges, for the Flow view |
| `keifu://samples/fridge` | The contents of a fridge — a plain three-level nesting, no quantities |
| `keifu://grammar` | The keifu grammar as this server speaks it (the repo's skill document) |

## From a table: the first sheet

Most lineage data starts life as a table, not as keifu JSON. Paste
one and ask:

> Turn this CSV into a lineage chart. Columns: parent code / child
> code / qty / name.
>
> *(paste the CSV)*

- `sheet_from_table` makes the whole trip in one call — map the
  columns, convert, validate, render — and answers with a bundle:
  a PNG image (the face hosts display), the SVG original, the
  issues list, the converted keifu JSON and a Mermaid fallback.
- Column mapping is a fixed header dictionary (parent / child /
  qty / name, in English and Japanese). When the parent and child
  columns cannot be resolved unambiguously, the tool returns a
  mapping proposal and stops — nothing is converted on a guess.
  Pass `mapping` to settle it.
- `from_table` converts only (JSON + issues); `render` redraws
  the loaded lineage as the same PNG / SVG / Mermaid bundle.
- The `file` form also takes an Excel workbook (`.xlsx`) or a
  SQLite database (`.sqlite` / `.db`): the first sheet (or table)
  is read by default, the answer lists the rest — SQLite views
  are listed too, each marked with its kind — and `sheet`
  picks another by name or index. No dependency is added — the
  workbook is read by a small built-in zip/XML reader, and SQLite
  goes through Node's built-in `node:sqlite` (Node 22.5 or newer,
  opened read-only). On an older Node the SQLite form answers
  with that requirement and suggests a CSV export instead.
  What the reader had to interpret is always disclosed in the
  answer's warnings: date-formatted cells are converted from
  Excel serial numbers to ISO dates, a merged range is filled
  with its top-left value, and a SQLite table longer than
  10,000 rows is read up to the cap and reported as truncated.
  Sizes are capped before memory is spent — a workbook whose
  entries expand past the built-in limits (16 MiB per entry,
  64 MiB in total) is refused, and a database file is held to
  the same 1 MiB file cap as a CSV.
- A converted table is held in the session only, under the file
  name `(session table)`, and becomes the default, so the query
  tools above can follow up on it. Nothing is written to disk —
  the read-only claim stays literal.
- PNG text is drawn with system fonts: on a machine without CJK
  fonts, Japanese labels can garble in the PNG. The SVG is
  unaffected.
- The PNG step is the one place a second dependency enters:
  `@resvg/resvg-js` rasterizes the SVG, because MCP hosts display
  raster images in the conversation but not SVG. It is isolated
  in `keifu-render.mjs`.

## Remote mode (HTTP)

The same server can answer over MCP Streamable HTTP instead of
stdio, for hosts that cannot spawn a local process:

```sh
npx @taisukey/keifu-mcp path/to/your-lineage.json --http --root path/to/data-dir
# POST http://127.0.0.1:8377/mcp   (port: --port or KEIFU_MCP_PORT)
```

- stdio stays the default; `--http` is always explicit. The
  transport is MCP Streamable HTTP with sessions: `initialize`
  answers with an `Mcp-Session-Id` header, later requests present
  it (an unknown or expired id is a 404), `DELETE` ends the
  session, and a session idle for 30 minutes is discarded. A POST
  is answered as plain JSON, or as an SSE stream when the client
  asks for `text/event-stream` only; `GET` with a session opens
  the server-to-client SSE stream (this server never initiates
  messages, so the stream carries keepalives only). Each session
  holds its own converted table — one client's table never
  becomes another's default. At most 32 sessions may be open at
  once; a further `initialize` is refused.
- A bearer token is **always** required, localhost included:
  pass `--token` or `KEIFU_MCP_TOKEN`, or the server generates
  one at startup and prints it to stderr. An explicitly empty
  `--token ""` is refused at startup, never treated as "no
  token". The request `Host` header must also name the bound
  host, so a web page cannot reach the listener through DNS
  rebinding.
- The bind defaults to `127.0.0.1`. Binding anything else needs
  `--allow-nonlocalhost`; without it, the server refuses to
  start.
- File reading is confined to the allowed root given with
  `--root`: table, transcript and `diff` files are read only
  inside that directory. Start without `--root` and the
  file-reading tools refuse outright — pasted `text` input keeps
  working. The served data files themselves are still the ones
  named on the command line.
- Nothing changes about the tools: same answers, same read-only
  guarantee, converted data held in memory only.

### A case from real work

**A working bill of materials, read in the keifu grammar**

- A bill of materials (BOM) used in real work is converted into
  the keifu grammar (grammar 1) and used as-is
- Size of the converted data: 57 nodes / 18 edges (as of 2026-12-15)
- The conversion is read-only, and the real data stays on a local
  machine only (owner-only file permissions; never placed in a
  public repository)
- Through the agent-facing entrance (keifu-mcp), the BOM answers
  questions without opening a screen: where a part is used, how
  many are needed in total
- No part names or catalogue contents appear in this case study —
  only the shape and the counts

## The family

- [keifu](https://github.com/taisukey/keifu) — the grammar and the 2D renderer (reading)
- [keifu-3d](https://github.com/taisukey/keifu-3d) — the 3D renderer (viewing)
- [keifu-tui](https://github.com/taisukey/keifu-tui) — the terminal renderer (checking)
- keifu-mcp — the agent surface (asking) *(this repo)*
- [keifu-balloon](https://github.com/taisukey/keifu-balloon) — the expression layer (playing back)
- [keifu-quicklook](https://github.com/taisukey/keifu-quicklook) — the Quick Look surface in Finder (glancing)
- [ohgi](https://github.com/taisukey/ohgi) — fan-shaped hierarchy diagrams
- [holon](https://github.com/taisukey/holon) — nested zoom for hierarchies
- [chatmap](https://github.com/taisukey/chatmap) — a skill that maps chat threads
- The grammar itself: [keifu grammar 1](https://taisukey.github.io/keifu/grammar.md) — the spec in words, with the JSON Schema and the conformance guide.

One grammar, several readers. The readers now include agents.

## Development

```sh
npm install
npm test        # node --test (93 tests: stdio round trips, workbook fixtures, HTTP probes)
```

The query engine dependency is `@taisukey/keifu-tui`, imported
through its `/core` subpath; chart rendering adds
`@resvg/resvg-js` for the SVG-to-PNG step, isolated in
`keifu-render.mjs`. Every answer carries `"schema": 1`, and a mismatch is
reported to the agent as an error rather than passing silently. This
server exposes that query engine. The MCP transports are hand-rolled
too: newline-delimited JSON-RPC 2.0 over stdio, and Streamable
HTTP with sessions — no SDK.

## License

MIT
