# keifu-mcp

<p align="center"><img src="assets/icon.png" alt="keifu-mcp icon" width="88"></p>

<p align="center">
  <b>English</b> · <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@taisukey/keifu-mcp"><img src="https://img.shields.io/npm/v/@taisukey/keifu-mcp" alt="npm version"></a>
  <a href="https://github.com/taisukey/keifu-mcp/actions/workflows/ci.yml"><img src="https://github.com/taisukey/keifu-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/taisukey/keifu-mcp/blob/main/LICENSE"><img src="https://img.shields.io/github/license/taisukey/keifu-mcp" alt="License: MIT"></a> <a href="https://deepwiki.com/taisukey/keifu-mcp"><img src="https://devin.ai/assets/askdeepwiki.png" alt="Ask DeepWiki" height="20"></a>
</p>

An MCP server for [keifu](https://github.com/taisukey/keifu) lineage data.
Agents ask the lineage instead of driving a screen.

## What you can do

- **A table becomes a picture in one step** — paste a parent–child table (CSV/TSV, or an Excel `.xlsx` / SQLite file) and say: *"Turn this table into a lineage chart."* You get back a PNG, the SVG, and the data as keifu JSON. The same conversion runs in the browser as a [worked sample](https://taisukey.github.io/keifu/sample-convert.en.html).
- **A meeting transcript becomes a picture** — drop in a WebVTT/SRT file from Zoom, Meet or Teams and say: *"Chart this meeting, in order."* Each utterance becomes a node, and the silences stay on the edges between them. The same transcripts also play back as speech balloons in the [keifu-balloon demo](https://taisukey.github.io/keifu-balloon/index.en.html).
  ![The same meeting transcript, played back as speech balloons in keifu-balloon](assets/balloon-playback.en.gif)
- **Ask the lineage, get answers with evidence** — *"Where is this part used?"*, *"How many do we need in total?"*, *"What changed between these two revisions?"* Answers name the depth and the edges they came through.
- **Not sure which view fits? Ask first** — `propose` ranks the family's views (sheet, tree, cards, matrix, flow, sankey, diff) for your data's shape, with reasons, and adds a draft grammar for the top pick.
- **Have the finished picture measured** — `render_check` reports what only the picture shows: an edge crossing a node it does not touch, a label landing on a node, a label running off the canvas. An empty list means the picture is clean.
- **Start from a worked sample** — six sample datasets and the grammar itself are served as MCP resources (below), so your AI can copy a shape that already works. Some samples also live on public pages: [searching meeting transcripts](https://taisukey.github.io/chatmap/sample-meeting-search.en.html), [the Flow view](https://taisukey.github.io/keifu/sample-flow.en.html), [inside the fridge](https://taisukey.github.io/holon/sample-fridge.en.html).
- **In real use** — a working bill of materials (57 nodes / 18 edges, as of 2026-12-15) is read through this server. The real data never leaves its owner's machine, and no part names appear in public.

## Install — your first picture in about five minutes

- You need Node.js 18 or newer.
- **1. Get a lineage file.** Use your own keifu JSON, or start with the bundled sample:

```sh
curl -O https://raw.githubusercontent.com/taisukey/keifu-mcp/main/examples/sample-parts.json
```

- **2. Point your MCP client at the server.** Most clients (Claude Code, Cursor, and others) take this shape:

```json
{
  "mcpServers": {
    "keifu": {
      "command": "npx",
      "args": ["-y", "@taisukey/keifu-mcp", "/absolute/path/to/sample-parts.json"]
    }
  }
}
```

- Opencode takes the same command in its own `mcp` config shape. Only the config shape differs — the command is the same everywhere.
- **3. Ask for the picture.** Restart the client and say: *"Draw this lineage as a chart."* `render` answers with a PNG, the SVG original, and a Mermaid version.
- **No JSON file yet?** Once the server is running, paste a table and say *"Turn this into a lineage chart"*:

```csv
parent,child,qty,name
ENG,PST,1,Piston
ENG,CRK,1,Crankshaft
PST,RING,2,Piston ring
```

- **Remote instead of local** — `npx @taisukey/keifu-mcp your-lineage.json --http --root path/to/data-dir` serves the same tools over MCP Streamable HTTP on `127.0.0.1:8377`. A bearer token is always required, and file reads stay inside `--root`.

## Tools (19)

**Ask the lineage**

- `ancestors` — everything a node depends on, with depth and via edges
- `descendants` — everything below a node
- `path` — shortest directed path between two nodes, plus how many others exist
- `node` — one node's details, parents and children
- `search` — nodes matching id, label or code
- `roots` — nodes with no parents
- `leaves` — nodes with no children
- `stats` — counts, max depth, multi-parent nodes
- `where_used` — direct users of a node, with quantities
- `qty` — quantity roll-up for one unit (or one part only, with `of`)
- `diff` — added, removed and changed nodes and edges, against another file

**Turn data in**

- `sheet_from_table` — a parent–child table (CSV/TSV, `.xlsx`, `.sqlite`) to a chart in one call: PNG, SVG, issues, keifu JSON, Mermaid
- `from_table` — the same table to keifu JSON only, with its issues
- `from_transcript` — a meeting transcript (WebVTT/SRT) to keifu JSON, with its issues

**Draw**

- `render` — the loaded lineage as a chart (PNG, SVG, Mermaid)
- `to_mermaid` — the lineage as a Mermaid flowchart (text)
- `to_dot` — the lineage as Graphviz DOT (text)

**Before and after the drawing**

- `propose` — ranks the family's views for a described data profile, each with reasons; names what is missing when no view fits
- `render_check` — measures the drawn chart: edge crossings, label collisions, labels off the canvas

And, on every tool:

- List answers are paged (`limit`/`offset`, default 200) and carry `total` and `truncated`.
- The data file is validated at startup: duplicate ids, dangling edges and cycles are reported by name, and the server refuses to start.

## Resources (7)

- `keifu://samples/parts` — a small bill of materials: qty roll-up, kinds, groups, part codes
- `keifu://samples/coffee` — one cup of coffee, back to the cherry: life-unit amounts in meta, labelled edges
- `keifu://samples/camp-gear` — camp gear weighed in grams: qty towards a unit node, one `missing` (unweighed) edge
- `keifu://samples/meeting-ledger` — a meeting ledger: events and days, decision-carrying edges
- `keifu://samples/flow` — a support desk's request flow: qty and day sets on edges, for the Flow view
- `keifu://samples/fridge` — the contents of a fridge: a plain three-level nesting, no quantities
- `keifu://grammar` — the keifu grammar as this server speaks it (the repo's skill document)
- Every sample is fictional. Each resource's description names the view it demonstrates and the published sample its data comes from.

## Good to know

- **Read-only by design** — there are no write verbs. Converted tables live in the session's memory only, and nothing is written to disk. Your files are never modified.
- **Your data stays on your machine** — stdio mode is a local process. Remote mode is opt-in, binds localhost by default, always requires a token, and reads files only inside the root you name.
- **No guessing** — if a table's parent/child columns cannot be resolved, the tool returns a mapping proposal and stops. If no view fits your data, `propose` says so and names what is missing.
- **Small machinery** — the MCP transport is hand-rolled, with no MCP SDK. Excel workbooks are read by a small built-in zip/XML reader, and SQLite through Node's built-in `node:sqlite` (Node 22.5 or newer; on an older Node, the answer says so and suggests a CSV export). The one raster step, SVG to PNG, uses `@resvg/resvg-js`.
- **PNG note** — PNG text is drawn with system fonts. On a machine without CJK fonts, Japanese labels can garble in the PNG only; the SVG is unaffected.
- **Personal and experimental** — this is one person's working tool, published as it is. Every answer carries `"schema": 1`, and a mismatch is reported as an error rather than passing silently.
- **Security** — see [SECURITY.md](SECURITY.md) for how to report a problem.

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

## License

MIT

Maintained by [Studio Tico](https://studiotico.com/).
