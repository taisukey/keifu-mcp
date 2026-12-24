---
name: keifu-mcp
description: Let an AI agent ask questions of keifu lineage data (parts/BOM, revisions, family or school lineages) through the Model Context Protocol, using the keifu-mcp server — nineteen tools over stdio: eleven read-only questions (ancestors, descendants, path, node, search, roots, leaves, stats, where_used, qty, diff) with answers that carry their evidence, two text renders (to_mermaid, to_dot), a table entrance (sheet_from_table, from_table, render) that turns a parent-child CSV/TSV into a chart held in the session only, a transcript entrance (from_transcript), a consultation tool (propose) that ranks the family's views for a described data profile, and a render check (render_check) that measures the drawn chart; the family's published sample sheets are also served as MCP resources. Use when the user wants an MCP client (Claude Code, Cursor, Opencode, or another agent) to query a lineage JSON file, check where a part is used, roll up quantities, diff two lineage files, turn a parent-child table into a lineage chart, or ask which view fits data they hold — without driving a screen and with no write access.
---

# keifu-mcp

keifu-mcp is an MCP server for [keifu](https://github.com/taisukey/keifu)
lineage data. keifu declares a lineage — a bill of materials, a
family tree, a dependency graph — as one JSON file. keifu-tui lets
a human check it in the terminal; keifu-mcp opens the same data to
AI agents through the Model Context Protocol: nineteen tools —
eleven read-only questions, answers with evidence (depth and the
edges they came through), two text renders, a table entrance
that turns a parent-child table into a chart, a transcript
entrance, a consultation tool that ranks the family's views for
a described data profile before anything is drawn, and a render
check that measures the drawn chart itself. The family's
published sample sheets are served as MCP resources, so an
arriving agent has worked examples, not just the grammar.
No write verbs, no screen driving.

The query engine is `@taisukey/keifu-tui`'s `/core`; the MCP
transport is hand-rolled newline-delimited JSON-RPC 2.0 over stdio
— no SDK. Current version: 0.7.0. MIT licensed. Requires Node.js
18 or later. Listed on the official MCP registry as
`io.github.taisukey/keifu-mcp`.

## When to use / when not to

keifu-family: agent layer, beta. Its seat is asking.

Use keifu-mcp when:

- An MCP client should answer questions about a lineage file —
  what a part contains, where it is used, how many are needed,
  what changed against another file — by calling tools.
- The answers need to carry evidence an agent can cite: depth and
  the edges walked, not a screenshot of a chart.
- Read-only is a requirement: the data must not be writable
  through the tool surface.

Do not use keifu-mcp when:

- A person wants to look at the lineage — in the browser that is
  keifu, in 3D over time keifu-3d, in the terminal keifu-tui.
- The caller is a shell script rather than an MCP client —
  keifu-tui's `--query` answers the same questions directly.
- The data is one tree whose composition should read at a glance —
  that is ohgi's seat; drilling in is holon's seat.

## Advise first, draw second

This skill is the advisor; the server only executes. Before calling a drawing tool, settle what the user is looking at and what they want from it — the flow below keeps the consultation in the open, where the user can correct it.

- **Read the shape before choosing anything.** What kind of data is it (a table, a transcript, an existing keifu JSON), how big, does it carry quantities, days, or two revisions?
- **When the view is unclear, ask `propose` first.** Pass the data profile; it ranks the family's views with reasons and drafts the grammar for the top candidate. Follow the ranking, or say plainly why you are departing from it.
- **Choose the entrance by the data, not by habit.** A parent–child table (CSV/TSV, Excel, SQLite) goes to `sheet_from_table`; a meeting transcript (WebVTT/SRT) goes to `from_transcript`; an existing keifu JSON is loaded and drawn with `render`, or questioned directly.
- **Two paths from a proposal.** If the sheet answers the question, `sheet_from_table` is the whole trip: table or dataset in, picture and the keifu JSON receipt back. If `propose` ranks a quantity-weighted view first (flow, sankey), that picture is drawn in the keifu browser viewer — hand it the receipt, the generated keifu JSON, as its input. The server never claims a view it did not draw.
- **After drawing, run `render_check`** and report its findings in plain words — an edge crossing a node it does not touch, a label on a node, a label off the canvas. An empty list means the picture is clean; say that too. Each finding carries the scene it is about — the smallest piece of the data that shows it, drawable on its own; lean on that scene when a finding needs showing, not just saying. If the status is "undecided", the data itself breaks the layout the check stands on (a duplicated id, a cycle): report that the check could not judge and give its reasons — do not call the picture clean or broken. The issues lists carry scenes the same way.
- **When the shape is unfamiliar, read an example first.** Pull the closest sample (`resources/read` on a `keifu://samples/…` URI) or `keifu://grammar` before writing grammar of your own.

Honesty rules the advisor holds:

- **Unresolved columns stop the work.** When a table's parent and child columns cannot be resolved unambiguously, the server returns a mapping proposal. Present it to the user and stop — never guess a mapping to keep moving.
- **A no-fit is an answer.** When `propose` finds no view that fits, relay what it says is missing instead of forcing the closest view onto the data.
- **`missing` stays missing.** Never invent a quantity for a `missing` edge. Quantity answers that include one cover the known part only, and say so.

Which view, in the user's words:

- **sheet** — "I want to see everything at once": the whole lineage on one page.
- **tree** — "follow this one part": its ancestors or descendants as branches.
- **cards** — "let me browse": nodes one by one, like a catalogue — also the only fit when there are no edges yet.
- **matrix** — "who connects to whom": the links as a grid, good for shallow, many-to-many data.
- **flow** — "where does the amount go": quantities moving along edges, set by set or day by day.
- **sankey** — "show the amounts adding up": widths that split and merge and must balance.
- **diff** — "what changed": two revisions of the same lineage, side by side in one answer.

Boundaries — do not bend this server to:

- **Plotting that is not a lineage.** Measurements, statistics and free-form charts (bars, scatters, time series of numbers) belong to a charting tool; keifu draws who-gave-rise-to-whom.
- **Changing the user's data.** Every tool is read-only and the session's conversions vanish with the server. If the user wants the lineage edited, that happens outside keifu-mcp.

## Run it

```sh
npx @taisukey/keifu-mcp@0.7.0 path/to/your-lineage.json
```

The server speaks MCP over stdio. Point your agent at it, for
example in Opencode (`~/.config/opencode/opencode.jsonc`):

```jsonc
"mcp": {
  "keifu": {
    "type": "local",
    "command": ["npx", "-y", "@taisukey/keifu-mcp@0.7.0", "/absolute/path/to/bom.json"],
    "enabled": true
  }
}
```

Claude Code, Cursor and other MCP clients take the same command in
their own config shape. Use an absolute path to the data file: the
server serves that one file, and `diff` only reads files inside
that file's directory.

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
| `sheet_from_table` | `text` or `file`, `mapping` (optional) | A parent-child table (CSV/TSV) as a chart, in one call: PNG, SVG, issues, JSON, Mermaid |
| `from_table` | `text` or `file`, `mapping` (optional) | A parent-child table converted to keifu JSON, with its issues |
| `render` | — | The loaded lineage as a chart (PNG, SVG, Mermaid) |
| `render_check` | — | Measurements of the chart itself: edges crossing untouched nodes, labels landing on nodes, labels off the canvas; each finding carries its scene, and a layout the data breaks answers "undecided" with reasons |
| `propose` | `nodes`, `edges`, and shape flags (optional) | The family's views ranked for a described data profile, with reasons and a draft grammar for the top candidate |
| `from_transcript` | `text` or `file`, `title` (optional) | A meeting transcript (WebVTT/SRT) converted to keifu JSON, with its issues |

The sample sheets are resources, not tools: `resources/list`
names six fictional datasets (a bill of materials, a cup of
coffee's lineage, camp gear in grams, a meeting ledger, a
request flow, a fridge's contents) and `keifu://grammar`, the
grammar as this server speaks it. Read one with `resources/read`
before writing grammar of your own, when an example would settle
the shape faster than the spec.

A converted table is held in the session only, under the file
name `(session table)`, and becomes the default for follow-up
questions; nothing is written to disk. Column mapping uses a
fixed header dictionary (English and Japanese); when the parent
and child columns cannot be resolved unambiguously, a mapping
proposal is returned and nothing is converted.

Every answer carries `"schema": 1`; a mismatch is reported to the
agent as an error rather than passing silently. List answers are
paged (`limit`/`offset`, default limit 200, with `total` and
`truncated` in the answer).

## The data

The keifu grammar, unchanged — the same JSON the other family
tools read:

```json
{
  "grammar": 1,
  "nodes": [{ "id": "eng", "label": "Engine assembly", "group": "design", "day": 0 }],
  "edges": [{ "from": "proj", "to": "eng", "qty": 1 }],
  "events": [{ "day": 0, "text": "Design" }],
  "dates": ["2026-01-01"]
}
```

- The data file is validated on startup: duplicate ids, dangling
  edges and cycles are reported by name and the server refuses to
  start. Nothing is repaired silently.
- A qty not decided yet is written as `missing` with a reason
  (`unweighed` / `unpriced` / `unknown`) on the edge; quantity
  answers then say they are the known part only. A blank qty means
  1; `0` means known to be absent — neither is `missing`.

## What it does not do

- No write verbs: no tool creates, edits or deletes nodes, edges
  or files. The table tools hold their conversion in session
  memory only — it vanishes when the server stops. To change the
  data, change the file by other means and restart the server.
- No screen driving: it never opens or operates keifu, keifu-tui
  or any other viewer. Agents ask the lineage; people look at it.
- No fetching and no other files: one served file, and `diff`
  stays inside that file's directory.
- No silent repair and no silent schema drift: invalid data stops
  startup by name, and a `"schema"` mismatch is an error, not a
  shrug.

## Common mistakes

- **Expecting a write tool.** There are nineteen tools and none
  of them writes to disk; the table tools keep their conversion
  in the session only. An agent that needs to change the lineage
  must say so outside this server.
- **Passing a relative data path.** Client configs start the
  server from an unrelated working directory. Give the absolute
  path to the lineage file.
- **Reading `missing` as zero.** A `missing` qty means not yet
  known, with a reason; `qty` answers that include it say they
  cover the known part only. Blank is 1, `0` is known-absent.
- **Ignoring `truncated`.** Long lists are paged. When an answer
  says `truncated`, continue with `offset` instead of treating
  the first page as the whole lineage.

## Try it

- npm: https://www.npmjs.com/package/@taisukey/keifu-mcp
- Source: https://github.com/taisukey/keifu-mcp

One grammar. Many small tools. The data passes between them
unchanged — the same file a person checks in keifu-tui is the file
agents ask here.
