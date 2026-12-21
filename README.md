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
Model Context Protocol: eleven read-only tools, answers with evidence
(depth and the edges they came through), no write verbs, no screen
driving.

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

The data file is validated on startup: duplicate ids, dangling edges
and cycles are reported by name and the server refuses to start.
Nothing is repaired silently, and nothing can be written through
these tools. List answers are paged (`limit`/`offset`, default limit
200, with `total` and `truncated` in the answer), and `diff` only
reads files inside the served data file's directory.

## The family

- [keifu](https://github.com/taisukey/keifu) — the grammar and the 2D renderer (reading)
- [keifu-3d](https://github.com/taisukey/keifu-3d) — the 3D renderer (viewing)
- [keifu-tui](https://github.com/taisukey/keifu-tui) — the terminal renderer (checking)
- keifu-mcp — the agent surface (asking) *(this repo)*
- [keifu-quicklook](https://github.com/taisukey/keifu-quicklook) — the Quick Look surface in Finder (glancing)
- [ohgi](https://github.com/taisukey/ohgi) — fan-shaped hierarchy diagrams
- [holon](https://github.com/taisukey/holon) — nested zoom for hierarchies
- [chatmap](https://github.com/taisukey/chatmap) — a skill that maps chat threads
- The grammar itself: [keifu grammar 1](https://taisukey.github.io/keifu/grammar.md) — the spec in words, with the JSON Schema and the conformance guide.

One grammar, several readers. The readers now include agents.

## Development

```sh
npm install
npm test        # node --test (11 tests, real stdio round trips)
```

The only dependency is `@taisukey/keifu-tui`, imported through its
`/core` subpath; every answer carries `"schema": 1`, and a mismatch is
reported to the agent as an error rather than passing silently. This
server exposes that query engine. The MCP transport itself is hand-rolled
newline-delimited JSON-RPC 2.0 — no SDK.

## License

MIT
