#!/usr/bin/env python3
"""Partline SQLite -> keifu grammar JSON (read-only, local use).

Usage: partline-to-keifu.py <partline.db> <out.json> [project_code]
Parts become nodes (id = item_no, meta.code = item_no), parent_id/qty
become edges. The output is real data: keep it in a gitignored place
(e.g. local-data/) and point keifu-mcp at it locally. Never commit it.
"""
import json, sqlite3, sys

db, out = sys.argv[1], sys.argv[2]
project = sys.argv[3] if len(sys.argv) > 3 else None
conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
conn.row_factory = sqlite3.Row
q = "SELECT p.* FROM parts p"
args = []
if project:
    q += " JOIN projects pr ON pr.id = p.project_id WHERE pr.code = ?"
    args.append(project)
rows = conn.execute(q, args).fetchall()
by_id = {r["id"]: r for r in rows}
nodes, edges = [], []
for r in rows:
    node = {"id": r["item_no"], "label": r["name"] or r["item_no"],
            "meta": {"code": r["item_no"]}}
    if r["category"]:
        node["group"] = r["category"]
    if r["notes"]:
        node["meta"]["note"] = r["notes"]
    nodes.append(node)
    if r["parent_id"] in by_id:
        edges.append({"from": by_id[r["parent_id"]]["item_no"],
                      "to": r["item_no"], "qty": r["qty"] if r["qty"] is not None else 1})
json.dump({"grammar": 1, "nodes": nodes, "edges": edges},
          open(out, "w"), ensure_ascii=False, indent=1)
print(f"{len(nodes)} nodes, {len(edges)} edges -> {out}")
