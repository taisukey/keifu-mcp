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
 * parser's internals. Limits are enforced before memory is spent:
 * the zip's expanded size is capped per entry and in total before
 * anything is inflated, a SQLite file is size-checked before it is
 * opened and its rows are read with a cap, and anything the reader
 * had to interpret (dates converted from serial numbers, merged
 * ranges filled from their top-left cell, a truncated table) is
 * reported in warnings instead of passing silently.
 */
import { inflateRawSync } from "node:zlib";
import { existsSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { MAX_FILE_BYTES } from "./keifu-table.mjs";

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

/* ---------------- limits ------------------------------------------- */

/** One zip entry may expand to at most this many bytes. */
export const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
/** All entries of one workbook together may expand to at most this. */
export const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
/** Rows read from one SQLite table; more than this is reported as a
 *  truncation in warnings, never silently cut. */
export const MAX_ROWS = 10000;

/** An error whose message is a deliberate, fixed refusal (safe to show
 *  the caller as-is), as opposed to a parser internal that readXlsx /
 *  readSqlite collapse into their one fixed message. */
function fail(message) {
  const e = new Error(message);
  e.expose = true;
  return e;
}

function tooLarge(detail) {
  const e = new Error(
    `xlsx content is too large when expanded: ${detail} ` +
    `(limit ${MAX_ENTRY_BYTES} bytes per entry, ${MAX_UNCOMPRESSED_BYTES} bytes in total)`);
  e.expose = true;
  e.tooLarge = true;
  return e;
}

/* ---------------- .xlsx: a minimal read-only zip + XML reader -------- */

const EOCD_SIG = 0x06054b50, CEN_SIG = 0x02014b50, LOC_SIG = 0x04034b50;

/** Read a zip buffer into a Map of entry name -> Buffer (stored and
 *  deflated entries only). The uncompressed size declared in the
 *  central directory is checked against the caps before inflating,
 *  and inflation itself is bounded with maxOutputLength, so a header
 *  that lies about its size cannot bypass the cap either. Throws a
 *  plain Error on anything else. */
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
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== CEN_SIG) throw new Error("corrupt zip central directory");
    const method = buf.readUInt16LE(off + 10);
    const size = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    if (size === 0xffffffff || usize === 0xffffffff)
      throw new Error("zip64 archives are not supported");
    if (usize > MAX_ENTRY_BYTES)
      throw tooLarge(`entry ${JSON.stringify(name)} expands to ${usize} bytes`);
    total += usize;
    if (total > MAX_UNCOMPRESSED_BYTES)
      throw tooLarge(`the entries together expand past ${total} bytes`);
    if (buf.readUInt32LE(localOff) !== LOC_SIG) throw new Error("corrupt zip local header");
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataOff, dataOff + size);
    if (method === 0) {
      if (raw.length !== usize) throw new Error("corrupt zip entry data");
      out.set(name, Buffer.from(raw));
    } else if (method === 8) {
      let data;
      try {
        data = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
      } catch (e) {
        if (e?.code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError)
          throw tooLarge(`entry ${JSON.stringify(name)} expands past the per-entry limit`);
        throw new Error("corrupt zip entry data");
      }
      out.set(name, data);
    } else throw new Error(`unsupported zip compression method ${method}`);
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** XML entity decoding for the small surface xlsx uses (&…; plus
 *  numeric references). A numeric reference outside the Unicode
 *  scalar range (surrogates, above U+10FFFF) decodes to U+FFFD
 *  instead of throwing out of String.fromCodePoint. */
export function xmlUnescape(s) {
  return String(s).replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (m, body) => {
    if (body === "amp") return "&";
    if (body === "lt") return "<";
    if (body === "gt") return ">";
    if (body === "quot") return '"';
    if (body === "apos") return "'";
    const code = body[1] === "x" || body[1] === "X"
      ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
      return "�";
    return String.fromCodePoint(code);
  });
}

/** Attributes of one XML tag's source text, as a plain object. */
function tagAttrs(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) attrs[m[1]] = xmlUnescape(m[2]);
  return attrs;
}

/** All <t> text inside an XML fragment, concatenated (shared strings
 *  and inline strings keep rich-text runs as several <t> elements).
 *  Phonetic runs (<rPh>, the furigana Japanese Excel attaches to a
 *  string) are guides to the text, not part of it, and are dropped
 *  first — otherwise a name would come back with its reading glued
 *  on ("漢字カンジ" instead of "漢字"). */
function textOf(fragment) {
  const clean = String(fragment).replace(/<rPh(?:\s[^>]*)?>[\s\S]*?<\/rPh>/g, "");
  let s = "";
  for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += xmlUnescape(m[1]);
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

/* ---------------- number formats: dates ---------------------------- */

/** Built-in number-format ids that mean a date or a time. */
const BUILTIN_DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 57,
]);

/** A custom format code reads as a date when, outside quoted literals
 *  and [bracketed] sections, it carries a year/month/day/hour/second
 *  letter. (Elapsed-time codes like [mm]:ss also match; their serial
 *  values are small fractions and the conversion is disclosed in
 *  warnings, so a misread never passes silently.) */
function formatLooksDate(code) {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[ymdhs]/i.test(bare);
}

/** Parse xl/styles.xml into the set of cellXfs style indexes whose
 *  number format is a date format. */
function dateStyleIndexes(stylesXml) {
  const out = new Set();
  if (!stylesXml) return out;
  const custom = new Map();
  for (const m of stylesXml.matchAll(/<numFmt\s[^>]*>/g)) {
    const a = tagAttrs(m[0]);
    if (a.numFmtId !== undefined && a.formatCode) custom.set(Number(a.numFmtId), a.formatCode);
  }
  const xfs = /<cellXfs(?:\s[^>]*)?>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
  let idx = 0;
  for (const m of xfs.matchAll(/<xf\s[^>]*?(?:\/>|>)/g)) {
    const id = Number(tagAttrs(m[0]).numFmtId ?? 0);
    if (BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && formatLooksDate(custom.get(id))))
      out.add(idx);
    idx++;
  }
  return out;
}

/** An Excel serial number -> an ISO date ("YYYY-MM-DD"), or an ISO
 *  datetime when the serial carries a time of day. In the default
 *  1900 system serial 1 is 1900-01-01 and the fictitious 1900-02-29
 *  (serial 60) is skipped, so serial 60 reads as 1900-03-01. In the
 *  1904 system (workbookPr date1904) serial 0 is 1904-01-01 and no
 *  leap-year fiction exists; the two epochs differ by 1462 days, so
 *  reading a 1904 workbook on the 1900 epoch would shift every date
 *  by four years. */
function excelSerialToIso(serial, date1904 = false) {
  const totalSec = Math.round(serial * 86400);
  const days = Math.floor(totalSec / 86400);
  const secOfDay = totalSec - days * 86400;
  const adj = date1904 ? days : days > 60 ? days - 1 : days;
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const d = new Date(base + adj * 86400000);
  const ymd = [
    String(d.getUTCFullYear()).padStart(4, "0"),
    String(d.getUTCMonth() + 1).padStart(2, "0"),
    String(d.getUTCDate()).padStart(2, "0"),
  ].join("-");
  if (!secOfDay) return ymd;
  const hh = String(Math.floor(secOfDay / 3600)).padStart(2, "0");
  const mm = String(Math.floor((secOfDay % 3600) / 60)).padStart(2, "0");
  const ss = String(secOfDay % 60).padStart(2, "0");
  return `${ymd}T${hh}:${mm}:${ss}`;
}

/** Parse one worksheet's XML into rows plus what the parse had to
 *  interpret: how many date cells were converted from serial numbers,
 *  the merged ranges (whose top-left value is filled across the
 *  range, the only value the file itself stores), and how many cells
 *  had no readable value at all (a formula whose cached result the
 *  file does not carry, an error cell) and were read as empty.
 *  Rows are placed by their r number, not by document position:
 *  writers omit fully empty rows, and the merged-range fill below
 *  addresses rows by number, so a positional array would fill the
 *  wrong row on any sheet with a gap. */
function sheetRowsDetailed(xml, shared, dateStyles = new Set(), date1904 = false) {
  const rows = [];
  let datesConverted = 0, uncachedFormulas = 0, errorCells = 0;
  for (const rm of xml.matchAll(/<row(?:\s[^>]*)?(?:>([\s\S]*?)<\/row>|\/>)/g)) {
    const openTag = rm[0].slice(0, rm[0].indexOf(">") + 1);
    const rAttr = Number(tagAttrs(openTag).r);
    const rowIdx = Number.isInteger(rAttr) && rAttr >= 1 ? rAttr - 1 : rows.length;
    while (rows.length < rowIdx) rows.push([]);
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
      } else if (attrs.t === "e") {
        errorCells++; // an error literal (#DIV/0! etc.) is not a value
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        if (v) {
          value = xmlUnescape(v[1]);
          const styleIdx = attrs.s !== undefined ? Number(attrs.s) : -1;
          if (dateStyles.has(styleIdx) && /^-?\d+(\.\d+)?$/.test(value.trim())) {
            value = excelSerialToIso(Number(value), date1904);
            datesConverted++;
          }
        } else if (/<f(?:\s[^>]*)?(?:\/>|>)/.test(inner)) {
          uncachedFormulas++; // a formula with no cached result in the file
        }
      }
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
    }
    rows[rowIdx] = cells;
  }
  // Merged ranges: the file stores only the top-left cell's value.
  // Fill it across the range so the table the caller sees is the
  // table the spreadsheet shows, and report every range in warnings.
  const merges = [];
  for (const m of xml.matchAll(/<mergeCell\s[^>]*>/g)) {
    const ref = tagAttrs(m[0]).ref;
    const mm = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(ref ?? "");
    if (!mm) continue;
    merges.push(ref);
    const c1 = colIndex(mm[1]), r1 = Number(mm[2]) - 1;
    const c2 = colIndex(mm[3]), r2 = Number(mm[4]) - 1;
    while (rows.length <= r2) rows.push([]);
    const top = rows[r1][c1] ?? "";
    for (let r = r1; r <= r2; r++)
      for (let c = c1; c <= c2; c++) {
        while (rows[r].length <= c) rows[r].push("");
        rows[r][c] = top;
      }
  }
  // A merge range reaching past the data (or a stray far cell) pads
  // the array with empty rows; drop trailing rows that carry nothing
  // so the table ends at its last real row.
  while (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  const width = Math.max(0, ...rows.map((r) => r.length));
  for (const r of rows) while (r.length < width) r.push("");
  return { rows, datesConverted, merges, uncachedFormulas, errorCells };
}

/** Parse one worksheet's XML into rows of cell values (strings; numeric
 *  cells keep their literal text so keifu-table's Number() sees the
 *  same digits a CSV would carry — except date-formatted cells, whose
 *  serial numbers become ISO dates when readXlsx supplies the
 *  workbook's styles). Sparse cells are padded with "". */
export function sheetRows(xml, shared, dateStyles, date1904) {
  return sheetRowsDetailed(xml, shared, dateStyles, date1904).rows;
}

/** Read an .xlsx buffer. Returns { sheets: [names], name, rows,
 *  warnings } for the requested sheet (name or 0-based index; default
 *  the first). Any parse failure collapses into one fixed message;
 *  deliberate refusals (unknown sheet, expanded-size cap) keep their
 *  own fixed wording. */
export function readXlsx(buf, sheet) {
  try {
    return readXlsxInner(buf, sheet);
  } catch (e) {
    if (e?.expose) throw e;
    throw new Error("cannot read that file as an Excel workbook");
  }
}

function readXlsxInner(buf, sheet) {
  const files = unzip(buf);
  const workbook = files.get("xl/workbook.xml")?.toString("utf8");
  if (!workbook) throw new Error("no workbook part");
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
  if (!sheets.length) throw fail("the workbook has no sheets");
  let picked;
  if (sheet === undefined) picked = sheets[0];
  else if (Number.isInteger(sheet)) picked = sheets[sheet];
  else picked = sheets.find((s) => s.name === sheet);
  if (!picked) throw fail(`no such sheet: ${JSON.stringify(sheet)} (sheets: ${sheets.map((s) => s.name).join(", ")})`);
  let target = rels[picked.rid];
  if (!target) throw new Error("sheet has no relationship target");
  if (target.startsWith("/")) target = target.slice(1);
  else if (!target.startsWith("xl/")) target = "xl/" + target.replace(/^\.?\//, "");
  const sheetXml = files.get(target)?.toString("utf8");
  if (!sheetXml) throw new Error("sheet part missing");
  const shared = sharedStrings(files.get("xl/sharedStrings.xml")?.toString("utf8"));
  const dateStyles = dateStyleIndexes(files.get("xl/styles.xml")?.toString("utf8"));
  const prTag = /<workbookPr\s[^>]*>/.exec(workbook)?.[0] ?? "";
  const date1904 = /date1904\s*=\s*"(?:1|true)"/.test(prTag);
  const { rows, datesConverted, merges, uncachedFormulas, errorCells } =
    sheetRowsDetailed(sheetXml, shared, dateStyles, date1904);
  const warnings = [];
  if (datesConverted)
    warnings.push(`${datesConverted} date cell(s) were converted from Excel serial numbers to ISO dates`);
  if (date1904)
    warnings.push("the workbook uses the 1904 date system; serial dates were read on that epoch");
  if (merges.length)
    warnings.push(`merged cell range(s) ${merges.join(", ")}: the top-left value was filled across each range`);
  if (uncachedFormulas)
    warnings.push(`${uncachedFormulas} formula cell(s) had no cached value in the file and were read as empty`);
  if (errorCells)
    warnings.push(`${errorCells} error cell(s) were read as empty`);
  return { sheets: sheets.map((s) => s.name), name: picked.name, rows, warnings };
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

/** Read one table or view of a SQLite file (opened read-only) at
 *  `path`. The file's size is checked against the same cap as every
 *  other table file before anything is opened, and rows are iterated
 *  under MAX_ROWS instead of being materialized whole. Returns
 *  { tables: [names], entries: [{name, kind}], name, rows, warnings,
 *  truncated } for the
 *  requested table (name or 0-based index; default the first user
 *  table). */
/** Collapse a node:sqlite failure into a fixed refusal: the generic
 *  unreadable-file message, or the locked message when SQLite says
 *  the file is busy (a distinct, known condition — calling a locked
 *  database "unreadable" would be a wrong answer about the file). */
function sqliteRefusal(e) {
  if (e?.errcode === 5)
    return fail("the database is locked by another process; try again once it is free");
  return new Error("cannot read that file as a SQLite database");
}

/** A WAL-mode database keeps its newest rows in a "<file>-wal"
 *  sidecar until a checkpoint folds them into the main file. When
 *  the sidecar is present SQLite replays it itself, but a main file
 *  that was copied on its own reads back an older state with no sign
 *  that anything is missing. The header alone cannot prove rows were
 *  lost (a cleanly closed WAL database also has no sidecar), so the
 *  reader warns conditionally instead of staying silent. Returns the
 *  warning text, or null. */
function walSidecarWarning(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(20);
    if (readSync(fd, head, 0, 20, 0) < 20) return null;
    // Header bytes 18/19: file format write/read version; 2 = WAL.
    if (head[18] !== 2 || head[19] !== 2) return null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
  let sidecar = 0;
  try { sidecar = statSync(path + "-wal").size; } catch { /* absent */ }
  if (sidecar > 0) return null; // SQLite replays a present sidecar itself
  return "the database is in WAL mode and no -wal sidecar file was found; " +
    "if this file was copied without its sidecar, rows not yet checkpointed into the main file are missing";
}

export async function readSqlite(path, table) {
  let size;
  try { size = statSync(path).size; } catch {
    throw new Error("cannot read that file as a SQLite database");
  }
  if (size > MAX_FILE_BYTES)
    throw new Error(`table file is too large: ${size} bytes (limit ${MAX_FILE_BYTES})`);
  const sqlite = await loadSqlite();
  if (!sqlite) throw new Error(SQLITE_UNAVAILABLE);
  let db;
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true });
  } catch (e) { throw sqliteRefusal(e); }
  try {
    // Views are listed and readable alongside tables — a view is a
    // read-only SELECT by construction, so the same path serves both;
    // each entry carries its kind so the caller can tell them apart.
    const entries = db.prepare(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
    ).all().map((r) => ({ name: r.name, kind: r.type }));
    const tables = entries.map((e) => e.name);
    if (!entries.length) throw fail("the database has no tables or views");
    let name;
    if (table === undefined) name = tables[0];
    else if (Number.isInteger(table)) name = tables[table];
    else if (tables.includes(table)) name = table;
    if (!name) throw fail(`no such table: ${JSON.stringify(table)} (tables: ${entries.map((e) => `${e.name} (${e.kind})`).join(", ")})`);
    const stmt = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`);
    // Read INTEGERs as BigInt so ids beyond 2^53 keep every digit
    // (the String() below then stays exact).
    try { stmt.setReadBigInts?.(true); } catch { /* older shape: numbers only */ }
    const cols = stmt.columns().map((c) => c.name);
    const warnings = [];
    let blobs = 0;
    const rows = [cols];
    let truncated = false;
    for (const rec of stmt.iterate()) {
      if (rows.length - 1 >= MAX_ROWS) { truncated = true; break; }
      rows.push(cols.map((c) => {
        const v = rec[c];
        if (v === null || v === undefined) return "";
        if (typeof v === "number" || typeof v === "bigint") return String(v);
        if (typeof v === "string") return v;
        blobs++; // BLOB: no faithful text form; the cell is left empty
        return "";
      }));
    }
    if (truncated)
      warnings.push(`table ${JSON.stringify(name)} has more than ${MAX_ROWS} rows; only the first ${MAX_ROWS} were read`);
    if (blobs) warnings.push(`${blobs} BLOB cell(s) were read as empty (no text form)`);
    const wal = walSidecarWarning(path);
    if (wal) warnings.push(wal);
    return { tables, entries, name, rows, warnings, truncated };
  } catch (e) {
    if (e?.expose) throw e;
    throw sqliteRefusal(e);
  } finally {
    db.close();
  }
}
