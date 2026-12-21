/**
 * keifu-table — CSV/TSV parent-child table -> keifu JSON conversion.
 * The first-sheet entrance for keifu-mcp: a user's data usually sleeps
 * in a spreadsheet-shaped edge table (parent code / child code / qty /
 * name), not in keifu JSON. Conversion is deterministic: a fixed header
 * dictionary first, an explicit mapping when given, and a structured
 * mapping proposal (never a silent guess) when the parent/child columns
 * cannot be resolved unambiguously. No dependencies, no disk writes.
 */

/** Pasted-table size cap (characters). A first sheet, not a bulk import. */
export const MAX_TEXT_CHARS = 262144;
/** Served-file table size cap (bytes). */
export const MAX_FILE_BYTES = 1048576;

const norm = (h) => String(h ?? "").trim().toLowerCase().replace(/[\s_\-]/g, "");

/** Header dictionary per role, in normalized form. Exact matches only. */
const DICTIONARY = {
  parentName: ["parentname", "親名称", "親品名", "親名", "上位品名"],
  childName: ["childname", "子名称", "子品名", "子名", "下位品名", "部品名", "部品名称"],
  parent: ["parent", "parentcode", "parentid", "parentpart", "from", "fromcode",
    "親", "親品番", "親コード", "親部品", "親id", "組立品番", "上位品番", "上位"],
  child: ["child", "childcode", "childid", "childpart", "to", "tocode",
    "子", "子品番", "子コード", "子部品", "子id", "部品品番", "下位品番", "下位", "構成品番"],
  qty: ["qty", "quantity", "count", "amount", "数量", "個数", "使用数", "員数", "数"],
  name: ["name", "label", "title", "名称", "品名", "名前"],
};
const ROLE_ORDER = ["parentName", "childName", "parent", "child", "qty", "name"];
const MISSING_WORDS = { unweighed: "unweighed", unpriced: "unpriced", unknown: "unknown", missing: "unknown" };

/** Split delimited text into rows of string cells. Handles a BOM, quoted
 *  fields ("" escapes, embedded delimiters and newlines) and CRLF. The
 *  delimiter is a tab when the first line contains one, else a comma. */
export function parseTable(text) {
  const src = String(text).replace(/^﻿/, "");
  const firstLine = src.split(/\r\n|\r|\n/, 1)[0] ?? "";
  const delim = firstLine.includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") {
      quoted = true;
    } else if (ch === delim) {
      row.push(cell); cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      rows.push(row); row = [];
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

/** Find one column index from a mapping value: a header name (exact,
 *  then normalized) or a 0-based index. Throws on an unknown column. */
function mappingColumn(headers, value, role) {
  if (Number.isInteger(value)) {
    if (value < 0 || value >= headers.length)
      throw new Error(`mapping ${role}: column index ${value} is out of range (${headers.length} columns)`);
    return value;
  }
  if (typeof value === "string") {
    const exact = headers.indexOf(value);
    if (exact >= 0) return exact;
    const n = norm(value);
    const byNorm = headers.findIndex((h) => norm(h) === n);
    if (byNorm >= 0) return byNorm;
  }
  throw new Error(`mapping ${role}: no such column: ${JSON.stringify(value)}`);
}

/** Resolve which column plays which role. Returns { ok, map, assumed }
 *  or { ok: false, proposal } when parent/child are unresolved or
 *  ambiguous. A lone generic name column is read as the child (part)
 *  name and disclosed in `assumed`, never silently. */
export function resolveMapping(headers, mapping) {
  const map = {};
  const assumed = {};
  const used = new Set();
  if (mapping !== undefined) {
    if (typeof mapping !== "object" || mapping === null || Array.isArray(mapping))
      throw new Error('mapping must be an object like {"parent": "<column>", "child": "<column>"}');
    for (const [key, role] of [["parent", "parent"], ["child", "child"], ["qty", "qty"],
      ["name", "name"], ["parent_name", "parentName"], ["child_name", "childName"],
      ["parentName", "parentName"], ["childName", "childName"]]) {
      if (mapping[key] !== undefined) {
        map[role] = mappingColumn(headers, mapping[key], key);
        used.add(map[role]);
      }
    }
    if (map.parent !== undefined && map.parent === map.child)
      throw new Error("mapping parent and child name the same column");
  }
  const candidates = {};
  for (const role of ROLE_ORDER) {
    if (map[role] !== undefined) continue;
    const dict = new Set(DICTIONARY[role]);
    candidates[role] = headers
      .map((h, i) => (dict.has(norm(h)) && !used.has(i) ? i : -1))
      .filter((i) => i >= 0);
    if (candidates[role].length === 1) {
      map[role] = candidates[role][0];
      used.add(map[role]);
    }
  }
  const ambiguous = (role) => candidates[role] && candidates[role].length > 1;
  if (map.parent === undefined || map.child === undefined || ambiguous("parent") || ambiguous("child")) {
    const names = (idxs) => (idxs ?? []).map((i) => headers[i]);
    return {
      ok: false,
      proposal: {
        schema: 1,
        status: "needs_mapping",
        message: "the parent/child columns could not be resolved unambiguously; " +
          "no conversion was made. Call again with a mapping, e.g. " +
          'mapping: {"parent": "<column>", "child": "<column>", "qty": "<column>", "name": "<column>"}.',
        headers,
        detected: {
          parent: map.parent !== undefined ? headers[map.parent] : null,
          child: map.child !== undefined ? headers[map.child] : null,
          qty: map.qty !== undefined ? headers[map.qty] : null,
          name: map.childName !== undefined ? headers[map.childName]
            : map.parentName !== undefined ? headers[map.parentName]
            : map.name !== undefined ? headers[map.name] : null,
        },
        candidates: { parent: names(candidates.parent), child: names(candidates.child) },
      },
    };
  }
  // A lone generic name column names the part on each row: the child.
  if (map.name !== undefined && map.childName === undefined) {
    map.childName = map.name;
    assumed.name_column_read_as = "child name";
  }
  return { ok: true, map, assumed };
}

/** Convert delimited text to keifu data ({ grammar: 1, nodes, edges }).
 *  Node id is the code itself; the label is the name column's value,
 *  falling back to the code; meta.code keeps the code. Rows with an
 *  empty parent declare a root; rows with an empty child are skipped
 *  and counted in warnings. Returns { ok, data, mappingUsed, warnings }
 *  or { ok: false, proposal }. */
export function convertTable(text, mapping) {
  const rows = parseTable(text);
  if (rows.length < 2)
    throw new Error("table needs a header row and at least one data row");
  const headers = rows[0].map((h) => String(h).trim());
  const resolved = resolveMapping(headers, mapping);
  if (!resolved.ok) return resolved;
  const { map, assumed } = resolved;
  const cell = (row, idx) => (idx === undefined ? "" : String(row[idx] ?? "").trim());
  const nodes = new Map();
  const edges = [];
  const warnings = [];
  let rootRows = 0, skippedRows = 0;
  const ensureNode = (code, name) => {
    let n = nodes.get(code);
    if (!n) {
      n = { id: code, label: name || code, meta: { code } };
      nodes.set(code, n);
    } else if (name && n.label === n.id) {
      n.label = name; // a later row names a node first seen bare
    }
    return n;
  };
  rows.slice(1).forEach((row, i) => {
    const line = i + 2; // 1-based, header is line 1
    const parent = cell(row, map.parent);
    const child = cell(row, map.child);
    if (!parent && !child) { skippedRows++; return; }
    if (!child) {
      warnings.push(`line ${line}: child is empty; row skipped`);
      skippedRows++;
      return;
    }
    ensureNode(child, cell(row, map.childName));
    if (!parent) { rootRows++; return; }
    ensureNode(parent, cell(row, map.parentName));
    const edge = { from: parent, to: child };
    const q = cell(row, map.qty);
    if (q !== "") {
      const num = Number(q);
      if (Number.isFinite(num)) edge.qty = num;
      else if (MISSING_WORDS[q.toLowerCase()]) edge.missing = MISSING_WORDS[q.toLowerCase()];
      else warnings.push(`line ${line}: qty ${JSON.stringify(q)} is not a number; treated as 1 (blank)`);
    }
    edges.push(edge);
  });
  if (!nodes.size) throw new Error("table produced no nodes");
  const mappingUsed = {
    parent: headers[map.parent],
    child: headers[map.child],
    qty: map.qty !== undefined ? headers[map.qty] : null,
    parent_name: map.parentName !== undefined ? headers[map.parentName] : null,
    child_name: map.childName !== undefined ? headers[map.childName] : null,
    ...(Object.keys(assumed).length ? { assumed } : {}),
  };
  if (rootRows) warnings.push(`${rootRows} row(s) with an empty parent were read as root declarations`);
  if (skippedRows) warnings.push(`${skippedRows} row(s) skipped (empty child or blank)`);
  return {
    ok: true,
    data: { grammar: 1, nodes: [...nodes.values()], edges },
    mappingUsed,
    warnings,
  };
}
