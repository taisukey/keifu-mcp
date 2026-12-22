/**
 * keifu-workbook — Excel (.xlsx) and SQLite (.sqlite/.db) tables ->
 * delimited text, so the table entrance (keifu-table.mjs) can convert
 * them exactly like a pasted CSV/TSV. Both readers are dependency-free:
 * an .xlsx is a zip of XML, read here with a minimal central-directory
 * walk plus node:zlib; a SQLite file is read through the built-in
 * node:sqlite module (Node >= 22.5), opened read-only. Nothing is
 * written to disk and no dependency is added to package.json.
 *
 * Workbook shape mirrors the transcript/table discipline: the first
 * sheet (or table) is the default, the full list travels with the
 * answer so the caller can choose another with the "sheet" argument,
 * and an unreadable file fails with one fixed message instead of a
 * parser's internals.
 */
import { inflateRawSync } from "node:zlib";

/** Serialize rows of cell values as CSV text for keifu-table's parser.
 *  Cells containing a comma, quote or newline are quoted ("" escapes),
 *  so Japanese text, numbers and empty cells round-trip unchanged. */
export function rowsToCsv(rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return rows.map((r) => r.map(esc).join(",")).join("\n") + "\n";
}

/* ---------------- .xlsx: a minimal read-only zip + XML reader -------- */

const EOCD_SIG = 0x06054b50, CEN_SIG = 0x02014b50, LOC_SIG = 0x04034b50;

/** Read a zip buffer into a Map of entry name -> Buffer (stored and
 *  deflated entries only). Throws a plain Error on anything else. */
export function unzip(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  // The end-of-central-directory record sits in the last 64KiB + 22.
  let eocd = -1;
  const floor = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file (no end of central directory)");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== CEN_SIG) throw new Error("corrupt zip central directory");
    const method = buf.readUInt16LE(off + 10);
    const size = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    if (buf.readUInt32LE(localOff) !== LOC_SIG) throw new Error("corrupt zip local header");
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataOff, dataOff + size);
    if (method === 0) out.set(name, Buffer.from(raw));
    else if (method === 8) out.set(name, inflateRawSync(raw));
    else throw new Error(`unsupported zip compression method ${method}`);
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** XML entity decoding for the small surface xlsx uses (&…; plus
 *  numeric references). */
export function xmlUnescape(s) {
  return String(s).replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (m, body) => {
    if (body === "amp") return "&";
    if (body === "lt") return "<";
    if (body === "gt") return ">";
    if (body === "quot") return '"';
    if (body === "apos") return "'";
    const code = body[1] === "x" || body[1] === "X"
      ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : m;
  });
}

/** Attributes of one XML tag's source text, as a plain object. */
function tagAttrs(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) attrs[m[1]] = xmlUnescape(m[2]);
  return attrs;
}

/** All <t> text inside an XML fragment, concatenated (shared strings
 *  and inline strings keep rich-text runs as several <t> elements). */
function textOf(fragment) {
  let s = "";
  for (const m of fragment.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += xmlUnescape(m[1]);
  return s;
}

function sharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) out.push(textOf(m[1]));
  return out;
}

/** Column letters ("B", "AA") -> 0-based index. */
function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Parse one worksheet's XML into rows of cell values (strings; numeric
 *  cells keep their literal text so keifu-table's Number() sees the
 *  same digits a CSV would carry). Sparse cells are padded with "". */
export function sheetRows(xml, shared) {
  const rows = [];
  for (const rm of xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>|<row(?:\s[^>]*)?\/>/g)) {
    const body = rm[1] ?? "";
    const cells = [];
    for (const cm of body.matchAll(/<c\s[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = cm[0].slice(0, cm[0].indexOf(">") + 1);
      const attrs = tagAttrs(tag);
      const ref = /^([A-Z]+)\d+$/.exec(attrs.r ?? "");
      const idx = ref ? colIndex(ref[1]) : cells.length;
      const inner = cm[1] ?? "";
      let value = "";
      if (attrs.t === "s") {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        value = v ? (shared[Number(v[1])] ?? "") : "";
      } else if (attrs.t === "inlineStr") {
        value = textOf(inner);
      } else if (attrs.t === "b") {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        value = v && v[1] === "1" ? "TRUE" : "FALSE";
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        if (v) value = xmlUnescape(v[1]);
      }
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
    }
    rows.push(cells);
  }
  const width = Math.max(0, ...rows.map((r) => r.length));
  for (const r of rows) while (r.length < width) r.push("");
  return rows;
}

/** Read an .xlsx buffer. Returns { sheets: [names], name, rows } for
 *  the requested sheet (name or 0-based index; default the first). */
export function readXlsx(buf, sheet) {
  let files;
  try { files = unzip(buf); } catch { throw new Error("cannot read that file as an Excel workbook"); }
  const workbook = files.get("xl/workbook.xml")?.toString("utf8");
  if (!workbook) throw new Error("cannot read that file as an Excel workbook");
  const relsXml = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "";
  const rels = {};
  for (const m of relsXml.matchAll(/<Relationship\s[^>]*>/g)) {
    const a = tagAttrs(m[0]);
    if (a.Id && a.Target) rels[a.Id] = a.Target;
  }
  const sheets = [];
  for (const m of workbook.matchAll(/<sheet\s[^>]*>/g)) {
    const a = tagAttrs(m[0]);
    if (a.name) sheets.push({ name: a.name, rid: a["r:id"] });
  }
  if (!sheets.length) throw new Error("the workbook has no sheets");
  let picked;
  if (sheet === undefined) picked = sheets[0];
  else if (Number.isInteger(sheet)) picked = sheets[sheet];
  else picked = sheets.find((s) => s.name === sheet);
  if (!picked) throw new Error(`no such sheet: ${JSON.stringify(sheet)} (sheets: ${sheets.map((s) => s.name).join(", ")})`);
  let target = rels[picked.rid];
  if (!target) throw new Error("cannot read that file as an Excel workbook");
  if (target.startsWith("/")) target = target.slice(1);
  else if (!target.startsWith("xl/")) target = "xl/" + target.replace(/^\.?\//, "");
  const sheetXml = files.get(target)?.toString("utf8");
  if (!sheetXml) throw new Error("cannot read that file as an Excel workbook");
  const shared = sharedStrings(files.get("xl/sharedStrings.xml")?.toString("utf8"));
  return { sheets: sheets.map((s) => s.name), name: picked.name, rows: sheetRows(sheetXml, shared) };
}

/* ---------------- SQLite: the built-in node:sqlite, read-only -------- */

/** The built-in module, or null where the runtime is too old. Loaded
 *  lazily so the server itself still runs on Node < 22.5 (CSV/TSV and
 *  .xlsx inputs are unaffected); only SQLite input needs it. */
export async function loadSqlite() {
  try {
    const mod = await import("node:sqlite");
    return mod.DatabaseSync ? mod : null;
  } catch { return null; }
}

export const SQLITE_UNAVAILABLE =
  "SQLite input needs Node.js 22.5 or newer (the built-in node:sqlite module); export the table as CSV and use that instead";

/** Read one table of a SQLite file (opened read-only) at `path`.
 *  Returns { tables: [names], name, rows, warnings } for the requested
 *  table (name or 0-based index; default the first user table). */
export async function readSqlite(path, table) {
  const sqlite = await loadSqlite();
  if (!sqlite) throw new Error(SQLITE_UNAVAILABLE);
  let db;
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true });
  } catch { throw new Error("cannot read that file as a SQLite database"); }
  try {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
    ).all().map((r) => r.name);
    if (!tables.length) throw new Error("the database has no tables");
    let name;
    if (table === undefined) name = tables[0];
    else if (Number.isInteger(table)) name = tables[table];
    else if (tables.includes(table)) name = table;
    if (!name) throw new Error(`no such table: ${JSON.stringify(table)} (tables: ${tables.join(", ")})`);
    const stmt = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`);
    const cols = stmt.columns().map((c) => c.name);
    const warnings = [];
    let blobs = 0;
    const rows = [cols];
    for (const rec of stmt.all()) {
      rows.push(cols.map((c) => {
        const v = rec[c];
        if (v === null || v === undefined) return "";
        if (typeof v === "number" || typeof v === "bigint") return String(v);
        if (typeof v === "string") return v;
        blobs++; // BLOB: no faithful text form; the cell is left empty
        return "";
      }));
    }
    if (blobs) warnings.push(`${blobs} BLOB cell(s) were read as empty (no text form)`);
    return { tables, name, rows, warnings };
  } finally {
    db.close();
  }
}
