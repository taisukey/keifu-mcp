# Changelog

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
