# Changelog

## Unreleased

- Prototype tool `quick`: the minimal front door. Hand over
  data — a parent-child table as `text`, or a keifu JSON
  dataset as `data` — and the server profiles it, lets
  `propose` rank the family's views for its shape, draws the
  chart, measures it with `render_check`, and returns the
  picture together with the chosen view, its reasons, the
  measurement findings and the generated keifu JSON itself as
  a receipt. The picture drawn is the sheet, the one view this
  server renders; when the chosen view is another, the answer
  names where it is drawn and the receipt is its input. An
  ambiguous table returns the mapping proposal and stops —
  `quick` takes no mapping; `sheet_from_table` remains the
  explicit entrance. A dataset with no nodes returns
  `propose`'s no-fit, naming what is missing. Under review as
  a prototype; not yet in a numbered release.

## 0.7.0 (2026-12-23)

- New tool `propose`: the consultation layer. Describe a data
  profile (node/edge counts, quantities or not, undecided
  quantities, days, depth, revisions) and the answer ranks the
  family's views for that shape — each candidate with its
  reasons, the ruled-out views with theirs, and a draft keifu
  grammar for the top candidate. Deterministic rules over the
  profile; no data is read and nothing is drawn. When no view
  fits, the answer says so and names what is missing.
- New tool `render_check`: the measurement layer. Where the
  issues list checks the data, this checks the drawn chart —
  an edge whose line crosses a node that is neither its parent
  nor its child, an edge label that lands on a node, a label
  that runs off the canvas — measured with the renderer's own
  layout and text-width estimate, returned as structured
  findings.
- The family's published sample sheets are now MCP resources
  (`resources/list` / `resources/read`): six fictional datasets
  (parts, coffee, camp gear, a meeting ledger, a request flow,
  a fridge) extracted from the family's own published samples,
  plus `keifu://grammar`, the grammar as this server speaks it.
  The server now advertises the resources capability alongside
  tools.

## 0.6.0 (2026-12-22)

- New tool `from_transcript`: a meeting transcript in WebVTT or
  SRT form (as exported by Zoom, Meet or Teams) becomes a lineage —
  the meeting as root, each utterance a node, the speaker its
  group, and the silence before an utterance carried as data
  (gaps of 2 seconds or more are labelled on the edge).
  Utterances whose speaker cannot be told are kept, marked
  [不明]; nothing is dropped to make the chart cleaner.
- The table entrance now also reads Excel (.xlsx) and SQLite
  (.sqlite/.db) files, alongside CSV/TSV. A sheet or table (or
  view) is chosen with the `sheet` argument; the answer's source
  block lists what exists — SQLite entries carry their kind,
  table or view — and which one was read. Excel reading is a
  small built-in reader (zip + XML via Node's zlib); SQLite uses
  the built-in `node:sqlite` module (Node 22.5+), opened
  read-only. No new dependencies.
- Remote mode: `--http` serves the same tools over MCP
  Streamable HTTP. A bearer token is always required (one is
  generated and printed at startup when none is given), the
  Host header must name the bound host, file reading is confined
  to the `--root` directory, and each session holds its own
  converted table. At most 32 sessions may be open at once.
- Reader hardening: zip entries are size-checked before and
  during inflation (16 MiB per entry, 64 MiB total); Excel date
  cells are converted from serial numbers to ISO dates and
  merged cells are filled from their top-left value, both
  reported as warnings; formula cells without a cached value and
  error cells read as empty, with warnings; SQLite input is
  size-checked before opening and read under a 10,000-row cap,
  a WAL database read without its -wal sidecar warns that rows
  may be missing, and a locked database is refused as locked.

## 0.5.1 (2026-12-21)

- Documentation only: the README recipe section gains a short case
  from real work (a production parts lineage drawn with the
  first-sheet tools, described by shape and counts only). No code
  changes.

## 0.5.0 (2026-12-21)

- New first-sheet tools: `sheet_from_table` turns a parent-child
  table (CSV/TSV, pasted or read from the served directory) into a
  lineage chart in one call — convert, validate, render — and
  answers with a PNG image, the SVG original, the issues list, the
  converted JSON and a Mermaid fallback. `from_table` converts
  only; `render` redraws the loaded lineage. A converted table is
  held in the session only; nothing is written to disk.
- Column mapping uses a fixed header dictionary (English and
  Japanese). When the parent and child columns cannot be resolved
  unambiguously, a mapping proposal is returned and nothing is
  converted on a guess.
- New dependency `@resvg/resvg-js`, used only to rasterize the
  chart SVG to PNG: MCP hosts display raster images in the
  conversation, not SVG. PNG text is drawn with system fonts, so
  CJK labels can garble on machines without CJK fonts; the SVG
  is unaffected.

## 0.4.2 (2026-12-17)

- Metadata only: add `mcpName` to package.json for official MCP
  registry ownership verification, and add `server.json` for the
  registry listing. No functional changes.

## 0.4.1 (2026-12-16)

- Depend on `@taisukey/keifu-tui` ^0.14.0 (was ^0.12.0), so the
  core answers this server passes through match the published
  terminal tool, including missing quantities and the
  `--select-out` release line.
