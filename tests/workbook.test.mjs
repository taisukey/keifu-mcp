import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { deflateRawSync } from "node:zlib";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readXlsx, readSqlite, rowsToCsv, xmlUnescape, MAX_ROWS } from "../keifu-workbook.mjs";
import { convertTable } from "../keifu-table.mjs";

const sqlite = await import("node:sqlite").catch(() => null);

/* ---- a minimal zip writer, so the .xlsx fixture is a real workbook
 * (zip of XML parts) built from known cell values, not a mock. ---- */
const crcTable = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const chunks = [], central = [];
  let off = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text, "utf8");
    const comp = deflateRawSync(data);
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc32(data), 16); cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(off, 42);
    central.push(cen, nameBuf);
    off += 30 + nameBuf.length + comp.length;
  }
  const cenBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cenBuf.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...chunks, cenBuf, eocd]);
}

const SHARED = ["parent_code", "child_code", "qty", "child_name",
  "ENG", "PST", "CRK", "CLIP", "ピストン", "クランク", "クリップ"];
const sst = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  SHARED.map((s) => `<si><t>${s}</t></si>`).join("") + "</sst>";
const S = (i) => `<v>${i}</v>`;
const sheetXml = (rows) => `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
  rows.map((cells, r) => `<row r="${r + 1}">` + cells.map((c, i) => {
    const ref = String.fromCharCode(65 + i) + (r + 1);
    return c === null ? "" : `<c r="${ref}"${c.t ? ` t="${c.t}"` : ""}>${c.v}</c>`;
  }).join("") + "</row>").join("") + "</sheetData></worksheet>";
const partsSheet = sheetXml([
  [{ t: "s", v: S(0) }, { t: "s", v: S(1) }, { t: "s", v: S(2) }, { t: "s", v: S(3) }],
  [{ t: "s", v: S(4) }, { t: "s", v: S(5) }, { v: "<v>1</v>" }, { t: "s", v: S(8) }],
  [{ t: "s", v: S(4) }, { t: "s", v: S(6) }, { v: "<v>2</v>" }, { t: "s", v: S(9) }],
  [{ t: "s", v: S(5) }, { t: "s", v: S(7) }, { v: "<v>2</v>" }, { t: "s", v: S(10) }],
]);
const ambiguousSheet = sheetXml([
  [{ t: "inlineStr", v: "<is><t>a</t></is>" }, { t: "inlineStr", v: "<is><t>b</t></is>" }],
  [{ t: "inlineStr", v: "<is><t>X</t></is>" }, { t: "inlineStr", v: "<is><t>Y</t></is>" }],
]);
const emptySheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData></sheetData></worksheet>`;
const workbookXml = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
  `<sheet name="Parts" sheetId="1" r:id="rId1"/><sheet name="Ambiguous" sheetId="2" r:id="rId2"/><sheet name="Empty" sheetId="3" r:id="rId3"/>` +
  "</sheets></workbook>";
const relsXml = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  [1, 2, 3].map((n) => `<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`).join("") +
  "</Relationships>";
const XLSX = zip([
  ["xl/workbook.xml", workbookXml],
  ["xl/_rels/workbook.xml.rels", relsXml],
  ["xl/sharedStrings.xml", sst],
  ["xl/worksheets/sheet1.xml", partsSheet],
  ["xl/worksheets/sheet2.xml", ambiguousSheet],
  ["xl/worksheets/sheet3.xml", emptySheet],
]);

function makeSqlite(path) {
  const db = new sqlite.DatabaseSync(path);
  db.exec("CREATE TABLE parts (parent_code TEXT, child_code TEXT, qty INTEGER, child_name TEXT)");
  const ins = db.prepare("INSERT INTO parts VALUES (?, ?, ?, ?)");
  ins.run("ENG", "PST", 1, "ピストン");
  ins.run("ENG", "CRK", 2, "クランク");
  ins.run("PST", "CLIP", 2, "クリップ");
  db.exec("CREATE TABLE loose (a TEXT, b TEXT)");
  db.prepare("INSERT INTO loose VALUES (?, ?)").run("X", "Y");
  db.close();
}

/** A served directory holding a data file plus the fixtures. */
function servedDir() {
  const dir = mkdtempSync(join(tmpdir(), "keifu-wb-"));
  writeFileSync(join(dir, "data.json"),
    JSON.stringify({ grammar: 1, nodes: [{ id: "a", label: "A" }], edges: [] }));
  writeFileSync(join(dir, "parts.xlsx"), XLSX);
  if (sqlite) makeSqlite(join(dir, "parts.db"));
  return dir;
}

function converse(requests, file) {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", ["keifu-mcp.mjs", file]);
    let out = "";
    proc.stdout.on("data", (d) => { out += d; });
    proc.on("error", reject);
    proc.on("close", () => resolve(out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    for (const r of requests) proc.stdin.write(JSON.stringify(r) + "\n");
    proc.stdin.end();
  });
}
const call = (id, name, args) => ({
  jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args },
});
const blocks = (reply) => reply.result.content;
const summaryOf = (reply) => JSON.parse(blocks(reply).find((b) => b.type === "text" && b.text.startsWith('{"schema"')).text);

test("readXlsx: sheets listed, first sheet default, values and Japanese intact", () => {
  const book = readXlsx(XLSX);
  assert.deepEqual(book.sheets, ["Parts", "Ambiguous", "Empty"]);
  assert.equal(book.name, "Parts");
  assert.deepEqual(book.rows[0], ["parent_code", "child_code", "qty", "child_name"]);
  assert.deepEqual(book.rows[1], ["ENG", "PST", "1", "ピストン"]);
  assert.equal(readXlsx(XLSX, "Ambiguous").rows[1][0], "X");
  assert.equal(readXlsx(XLSX, 1).name, "Ambiguous");
  assert.throws(() => readXlsx(XLSX, "Nope"), /no such sheet/);
  const conv = convertTable(rowsToCsv(book.rows));
  assert.equal(conv.ok, true);
  assert.equal(conv.data.nodes.length, 4);
  assert.equal(conv.data.edges.find((e) => e.to === "CLIP").qty, 2);
});

test("readXlsx: a non-workbook buffer fails with one fixed message", () => {
  assert.throws(() => readXlsx(Buffer.from("not a zip at all")), /cannot read that file as an Excel workbook/);
});

test("readSqlite: tables listed, first table default, types flattened to text",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = servedDir();
    const book = await readSqlite(join(dir, "parts.db"));
    assert.deepEqual(book.tables, ["parts", "loose"]);
    assert.equal(book.name, "parts");
    assert.deepEqual(book.rows[1], ["ENG", "PST", "1", "ピストン"]);
    assert.equal((await readSqlite(join(dir, "parts.db"), "loose")).rows[1][0], "X");
    await assert.rejects(() => readSqlite(join(dir, "parts.db"), "Nope"), /no such table/);
    const conv = convertTable(rowsToCsv(book.rows));
    assert.equal(conv.ok, true);
    assert.equal(conv.data.nodes.length, 4);
  });

test("from_table: .xlsx file converts, source block names sheets and the one used", async () => {
  const dir = servedDir();
  const [reply] = await converse([call(1, "from_table", { file: "parts.xlsx" })], join(dir, "data.json"));
  assert.equal(reply.result.isError, undefined);
  const summary = summaryOf(reply);
  assert.equal(summary.status, "ok");
  assert.equal(summary.nodes, 4);
  assert.equal(summary.source.format, "xlsx");
  assert.deepEqual(summary.source.sheets, ["Parts", "Ambiguous", "Empty"]);
  assert.equal(summary.source.sheet_used, "Parts");
});

test("from_table: ambiguous .xlsx sheet -> mapping proposal, source attached, nothing converted", async () => {
  const dir = servedDir();
  const [reply, stats] = await converse([
    call(1, "from_table", { file: "parts.xlsx", sheet: "Ambiguous" }),
    call(2, "stats", {}),
  ], join(dir, "data.json"));
  const proposal = JSON.parse(blocks(reply)[0].text);
  assert.equal(proposal.status, "needs_mapping");
  assert.equal(proposal.source.format, "xlsx");
  assert.equal(proposal.source.sheet_used, "Ambiguous");
  assert.equal(JSON.parse(blocks(stats)[0].text).nodes, 1, "startup file untouched");
});

test("from_table: empty .xlsx sheet is an error, not a silent empty lineage", async () => {
  const dir = servedDir();
  const [reply] = await converse([call(1, "from_table", { file: "parts.xlsx", sheet: "Empty" })], join(dir, "data.json"));
  assert.equal(reply.result.isError, true);
  assert.match(blocks(reply)[0].text, /header row and at least one data row/);
});

test("from_table: .sqlite file converts and a named table can be picked",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = servedDir();
    const [reply] = await converse([call(1, "from_table", { file: "parts.db" })], join(dir, "data.json"));
    assert.equal(reply.result.isError, undefined);
    const summary = summaryOf(reply);
    assert.equal(summary.status, "ok");
    assert.equal(summary.nodes, 4);
    assert.equal(summary.source.format, "sqlite");
    assert.deepEqual(summary.source.tables, [
      { name: "parts", kind: "table" },
      { name: "loose", kind: "table" },
    ]);
    assert.equal(summary.source.table_used, "parts");
    // The unmapped second table proposes instead of guessing.
    const [loose] = await converse([call(1, "from_table", { file: "parts.db", sheet: "loose" })], join(dir, "data.json"));
    assert.equal(JSON.parse(blocks(loose)[0].text).status, "needs_mapping");
  });

/** A database whose second entry is a view over the first table, with
 *  the same columns, so reading the view must convert identically. */
function makeViewSqlite(path) {
  const db = new sqlite.DatabaseSync(path);
  db.exec("CREATE TABLE parts (parent_code TEXT, child_code TEXT, qty INTEGER, child_name TEXT)");
  const ins = db.prepare("INSERT INTO parts VALUES (?, ?, ?, ?)");
  ins.run("ENG", "PST", 1, "ピストン");
  ins.run("ENG", "CRK", 2, "クランク");
  ins.run("PST", "CLIP", 2, "クリップ");
  db.exec("CREATE VIEW part_list AS SELECT parent_code, child_code, qty, child_name FROM parts");
  db.close();
}

test("readSqlite: views are listed with their kind and read like tables",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = servedDir();
    makeViewSqlite(join(dir, "views.db"));
    const book = await readSqlite(join(dir, "views.db"));
    assert.deepEqual(book.tables, ["parts", "part_list"]);
    assert.deepEqual(book.entries, [
      { name: "parts", kind: "table" },
      { name: "part_list", kind: "view" },
    ]);
    const viaView = await readSqlite(join(dir, "views.db"), "part_list");
    assert.equal(viaView.name, "part_list");
    assert.deepEqual(viaView.rows, book.rows, "the view reads the same rows as its table");
    assert.equal((await readSqlite(join(dir, "views.db"), 1)).name, "part_list",
      "a view can also be picked by index");
    const conv = convertTable(rowsToCsv(viaView.rows));
    assert.equal(conv.ok, true);
    assert.equal(conv.data.nodes.length, 4);
  });

test("from_table: a SQLite view converts, source marks it as a view",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = servedDir();
    makeViewSqlite(join(dir, "views.db"));
    const [reply] = await converse([call(1, "from_table", { file: "views.db", sheet: "part_list" })], join(dir, "data.json"));
    assert.equal(reply.result.isError, undefined);
    const summary = summaryOf(reply);
    assert.equal(summary.status, "ok");
    assert.equal(summary.nodes, 4);
    assert.equal(summary.source.format, "sqlite");
    assert.deepEqual(summary.source.tables, [
      { name: "parts", kind: "table" },
      { name: "part_list", kind: "view" },
    ]);
    assert.equal(summary.source.table_used, "part_list");
  });

test("sheet_from_table: .xlsx renders the same chart bundle as CSV", async () => {
  const dir = servedDir();
  const [reply] = await converse([call(1, "sheet_from_table", { file: "parts.xlsx" })], join(dir, "data.json"));
  assert.equal(reply.result.isError, undefined);
  assert.ok(blocks(reply).find((b) => b.type === "image"), "PNG present");
  assert.equal(summaryOf(reply).source.format, "xlsx");
});

/* ---- dates, merged cells, hostile input (DS review fixes) -------- */

const DATES_SHARED = ["parent_code", "child_code", "when", "note"];
const datesSst = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  DATES_SHARED.map((s) => `<si><t>${s}</t></si>`).join("") + "</sst>";
const datesStyles = `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy/mm/dd"/></numFmts>` +
  `<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>`;
const datesSheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
  `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>` +
  // A/B: plain codes. C: built-in date format (style 1). D: custom date format (style 2), with a time.
  `<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" s="1"><v>45292</v></c><c r="D2" s="2"><v>45292.5</v></c></row>` +
  // An unstyled serial stays a literal number.
  `<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" s="0"><v>45292</v></c></row>` +
  "</sheetData></worksheet>";
const datesWorkbook = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
  `<sheet name="Dates" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const datesRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
const XLSX_DATES = zip([
  ["xl/workbook.xml", datesWorkbook],
  ["xl/_rels/workbook.xml.rels", datesRels],
  ["xl/sharedStrings.xml", datesSst],
  ["xl/styles.xml", datesStyles],
  ["xl/worksheets/sheet1.xml", datesSheet],
]);

test("readXlsx: date-formatted serials become ISO dates, with a warning", () => {
  const book = readXlsx(XLSX_DATES);
  assert.equal(book.rows[1][2], "2024-01-01", "built-in format 14 converts");
  assert.equal(book.rows[1][3], "2024-01-01T12:00:00", "custom format converts, time kept");
  assert.equal(book.rows[2][2], "45292", "unstyled serial stays literal");
  assert.ok(book.warnings.some((w) => /2 date cell\(s\) were converted/.test(w)), book.warnings.join("; "));
});

const mergedSheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
  `<row r="1"><c r="A1" t="s"><v>0</v></c></row>` +
  `<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c></row>` +
  `</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>`;
const XLSX_MERGED = zip([
  ["xl/workbook.xml", datesWorkbook],
  ["xl/_rels/workbook.xml.rels", datesRels],
  ["xl/sharedStrings.xml", sst],
  ["xl/worksheets/sheet1.xml", mergedSheet],
]);

test("readXlsx: a merged range is filled from its top-left cell and warned about", () => {
  const book = readXlsx(XLSX_MERGED);
  assert.equal(book.rows[0][0], "parent_code");
  assert.equal(book.rows[0][1], "parent_code", "top-left value filled across the merge");
  assert.ok(book.warnings.some((w) => /merged cell range\(s\) A1:B1/.test(w)), book.warnings.join("; "));
});

test("xmlUnescape: out-of-range numeric references become U+FFFD, never a throw", () => {
  assert.equal(xmlUnescape("a&#xD800;b&#1114112;c&#65;"), "a�b�cA");
  const evilSst = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<si><t>parent_code</t></si><si><t>child_code</t></si><si><t>x&#xD800;y</t></si></sst>`;
  const evilSheet = sheetXml([
    [{ t: "s", v: S(0) }, { t: "s", v: S(1) }],
    [{ t: "s", v: S(2) }, { t: "s", v: S(2) }],
  ]);
  const book = readXlsx(zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", evilSst],
    ["xl/worksheets/sheet1.xml", evilSheet],
  ]));
  assert.equal(book.rows[1][0], "x�y");
});

test("readXlsx: an entry that expands past the cap is refused before inflation", () => {
  const big = "x".repeat(17 * 1024 * 1024); // > MAX_ENTRY_BYTES, deflates to almost nothing
  const bomb = zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", big],
    ["xl/worksheets/sheet1.xml", emptySheet],
  ]);
  assert.ok(bomb.length < 1024 * 1024, "the bomb itself is small on disk");
  assert.throws(() => readXlsx(bomb), /too large when expanded/);
});

test("readXlsx: a central directory that lies about its expanded size still hits the cap", () => {
  const big = "y".repeat(17 * 1024 * 1024);
  const bomb = zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", big],
    ["xl/worksheets/sheet1.xml", emptySheet],
  ]);
  // Patch the sharedStrings central record: name sits at record+46,
  // the uncompressed-size field at record+24. Claim 100 bytes.
  const nameAt = bomb.lastIndexOf(Buffer.from("xl/sharedStrings.xml"));
  bomb.writeUInt32LE(100, nameAt - 46 + 24);
  assert.throws(() => readXlsx(bomb), /too large when expanded/);
});

test("readSqlite: row cap truncates loudly, never silently",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "keifu-wb-big-"));
    const path = join(dir, "big.db");
    const db = new sqlite.DatabaseSync(path);
    db.exec("CREATE TABLE big (n INTEGER)");
    db.exec("BEGIN");
    const ins = db.prepare("INSERT INTO big VALUES (?)");
    for (let i = 0; i < MAX_ROWS + 500; i++) ins.run(i);
    db.exec("COMMIT");
    db.close();
    const book = await readSqlite(path);
    assert.equal(book.truncated, true);
    assert.equal(book.rows.length, MAX_ROWS + 1, "header + capped rows");
    assert.ok(book.warnings.some((w) => /more than 10000 rows/.test(w)), book.warnings.join("; "));
  });

test("readSqlite: the file-size cap applies before the database is opened",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "keifu-wb-fat-"));
    const path = join(dir, "fat.db");
    const db = new sqlite.DatabaseSync(path);
    db.exec("CREATE TABLE fat (payload BLOB)");
    db.prepare("INSERT INTO fat VALUES (?)").run(new Uint8Array(2 * 1024 * 1024));
    db.close();
    await assert.rejects(() => readSqlite(path), /table file is too large/);
  });

test("readSqlite: BLOB cells warn and big integers keep every digit",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "keifu-wb-types-"));
    const path = join(dir, "types.db");
    const db = new sqlite.DatabaseSync(path);
    db.exec("CREATE TABLE types (id INTEGER, payload BLOB)");
    db.prepare("INSERT INTO types VALUES (?, ?)").run(9007199254740993n, new Uint8Array([1, 2, 3]));
    db.close();
    const book = await readSqlite(path);
    assert.equal(book.rows[1][0], "9007199254740993", "2^53+1 survives exactly");
    assert.equal(book.rows[1][1], "");
    assert.ok(book.warnings.some((w) => /BLOB/.test(w)), book.warnings.join("; "));
  });

/* ---- loop-1 debug cycle: furigana, 1904 epoch, sparse rows -------- */

const WB1904 = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="1"/><sheets><sheet name="Dates" sheetId="1" r:id="rId1"/></sheets></workbook>`;

test("readXlsx: phonetic (furigana) runs are not glued onto shared or inline strings", () => {
  const furiganaSst = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<si><t>parent</t></si><si><t>child</t></si>` +
    `<si><r><t>漢字</t></r><rPh sb="0" eb="2"><t>カンジ</t></rPh></si></sst>`;
  const furiganaSheet = sheetXml([
    [{ t: "s", v: S(0) }, { t: "s", v: S(1) }],
    [{ t: "s", v: S(2) }, { t: "s", v: S(2) }],
  ]);
  const book = readXlsx(zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", furiganaSst],
    ["xl/worksheets/sheet1.xml", furiganaSheet],
  ]));
  assert.equal(book.rows[1][0], "漢字", "the reading is a guide, not part of the name");
  const inline = readXlsx(zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/worksheets/sheet1.xml", `<?xml version="1.0"?><worksheet><sheetData>` +
      `<row r="1"><c r="A1" t="inlineStr"><is><r><t>漢字</t></r><rPh sb="0" eb="2"><t>カンジ</t></rPh></is></c></row></sheetData></worksheet>`],
  ]));
  assert.equal(inline.rows[0][0], "漢字");
});

test("readXlsx: a 1904-system workbook's serials read on the 1904 epoch", () => {
  const book = readXlsx(zip([
    ["xl/workbook.xml", WB1904],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", datesSst],
    ["xl/styles.xml", datesStyles],
    ["xl/worksheets/sheet1.xml", datesSheet],
  ]));
  assert.equal(book.rows[1][2], "2028-01-02", "1900-epoch reading would say 2024-01-01 (1462 days early)");
  assert.ok(book.warnings.some((w) => /1904 date system/.test(w)), book.warnings.join("; "));
});

test("readXlsx: rows are placed by number, so a merge fills the row it names on a sparse sheet", () => {
  const sparseSheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
    `<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" t="s"><v>5</v></c></row>` +
    `</sheetData><mergeCells count="1"><mergeCell ref="A3:B3"/></mergeCells></worksheet>`;
  const book = readXlsx(zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", sst],
    ["xl/worksheets/sheet1.xml", sparseSheet],
  ]));
  assert.equal(book.rows.length, 3, "the omitted row 2 stays a gap, no phantom rows are appended");
  assert.equal(book.rows[2][0], "ENG");
  assert.equal(book.rows[2][1], "ENG", "the merge filled B3 from A3, not a phantom row");
});

test("readXlsx: a merge reaching past the data does not pad the table with empty rows", () => {
  const farMergeSheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
    `<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c></row>` +
    `</sheetData><mergeCells count="1"><mergeCell ref="A500:B500"/></mergeCells></worksheet>`;
  const book = readXlsx(zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", sst],
    ["xl/worksheets/sheet1.xml", farMergeSheet],
  ]));
  assert.equal(book.rows.length, 2);
  assert.ok(book.warnings.some((w) => /A500:B500/.test(w)), "the range is still disclosed");
});

test("readXlsx: formula cells without a cached value and error cells read as empty, with warnings", () => {
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>` +
    `<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2"><f>SUM(1,2)</f></c><c r="C2" t="e"><v>#DIV/0!</v></c></row>` +
    `</sheetData></worksheet>`;
  const book = readXlsx(zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", sst],
    ["xl/worksheets/sheet1.xml", sheet],
  ]));
  assert.deepEqual(book.rows[1], ["ENG", "", ""], "neither a formula nor an error literal becomes a value");
  assert.ok(book.warnings.some((w) => /1 formula cell\(s\) had no cached value/.test(w)), book.warnings.join("; "));
  assert.ok(book.warnings.some((w) => /1 error cell\(s\)/.test(w)), book.warnings.join("; "));
});

/* ---- loop-2 debug cycle: WAL sidecar, locked database ------------- */

test("readSqlite: a WAL database read without its -wal sidecar warns that rows may be missing",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const { spawnSync } = await import("node:child_process");
    const dir = mkdtempSync(join(tmpdir(), "keifu-wb-wal-"));
    const path = join(dir, "wal.db");
    // Build a WAL database whose newest row lives only in the -wal
    // sidecar: a child process inserts it and exits without closing
    // (a clean close would checkpoint and delete the sidecar).
    const child = spawnSync("node", ["--input-type=module", "-e", `
      import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(${JSON.stringify(path)});
      db.exec("PRAGMA journal_mode=WAL");
      db.exec("CREATE TABLE t (a TEXT)");
      db.prepare("INSERT INTO t VALUES (?)").run("checkpointed");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.prepare("INSERT INTO t VALUES (?)").run("only-in-wal");
      process.exit(0);
    `], { encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    // With the sidecar present, SQLite replays it: both rows, no warning.
    const whole = await readSqlite(path);
    assert.equal(whole.rows.length, 3);
    assert.ok(!whole.warnings.some((w) => /WAL mode/.test(w)), whole.warnings.join("; "));
    // A copy of the main file alone reads the older state — loudly.
    const copy = join(dir, "wal-copy.db");
    writeFileSync(copy, await import("node:fs").then((fs) => fs.readFileSync(path)));
    const stale = await readSqlite(copy);
    assert.deepEqual(stale.rows, [["a"], ["checkpointed"]]);
    assert.ok(stale.warnings.some((w) => /WAL mode/.test(w) && /checkpointed/.test(w)), stale.warnings.join("; "));
  });

test("readSqlite: a locked database is refused as locked, not as unreadable",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "keifu-wb-lock-"));
    const path = join(dir, "locked.db");
    const db = new sqlite.DatabaseSync(path);
    db.exec("CREATE TABLE t (a TEXT)");
    db.prepare("INSERT INTO t VALUES (?)").run("x");
    db.exec("BEGIN EXCLUSIVE");
    await assert.rejects(() => readSqlite(path), /locked by another process/);
    db.exec("ROLLBACK");
    db.close();
    assert.equal((await readSqlite(path)).rows[1][0], "x", "readable again once free");
  });

/* ---- loop-4 debug cycle: one table, three formats, one answer ----- */

test("cross-format: the same table via CSV text, .xlsx and .sqlite converts identically",
  { skip: !sqlite && "node:sqlite unavailable on this runtime" }, async () => {
    // A fractional qty and a missing-word qty: the two places the
    // three storage types are most likely to drift apart.
    const csv = "parent_code,child_code,qty\nENG,PST,2.5\nENG,CRK,unknown\n";
    const shared = ["parent_code", "child_code", "qty", "ENG", "PST", "CRK", "unknown"];
    const sstX = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      shared.map((s) => `<si><t>${s}</t></si>`).join("") + "</sst>";
    const sheetX = sheetXml([
      [{ t: "s", v: S(0) }, { t: "s", v: S(1) }, { t: "s", v: S(2) }],
      [{ t: "s", v: S(3) }, { t: "s", v: S(4) }, { v: "<v>2.5</v>" }],
      [{ t: "s", v: S(3) }, { t: "s", v: S(5) }, { t: "s", v: S(6) }],
    ]);
    const fromCsv = convertTable(csv);
    const fromXlsx = convertTable(rowsToCsv(readXlsx(zip([
      ["xl/workbook.xml", datesWorkbook],
      ["xl/_rels/workbook.xml.rels", datesRels],
      ["xl/sharedStrings.xml", sstX],
      ["xl/worksheets/sheet1.xml", sheetX],
    ])).rows));
    const dir = mkdtempSync(join(tmpdir(), "keifu-wb-xfmt-"));
    const dbPath = join(dir, "fmt.db");
    const db = new sqlite.DatabaseSync(dbPath);
    db.exec("CREATE TABLE t (parent_code TEXT, child_code TEXT, qty REAL)");
    db.prepare("INSERT INTO t VALUES (?, ?, ?)").run("ENG", "PST", 2.5);
    db.prepare("INSERT INTO t VALUES (?, ?, ?)").run("ENG", "CRK", "unknown");
    db.close();
    const fromSqlite = convertTable(rowsToCsv((await readSqlite(dbPath)).rows));
    assert.equal(fromCsv.ok && fromXlsx.ok && fromSqlite.ok, true);
    assert.deepEqual(fromXlsx.data, fromCsv.data);
    assert.deepEqual(fromSqlite.data, fromCsv.data);
    assert.equal(fromCsv.data.edges[0].qty, 2.5);
    assert.equal(fromCsv.data.edges[1].missing, "unknown");
  });

test("from_table: workbook warnings reach the answer (dates workbook over stdio)", async () => {
  const dir2 = mkdtempSync(join(tmpdir(), "keifu-wb-warn2-"));
  writeFileSync(join(dir2, "data.json"),
    JSON.stringify({ grammar: 1, nodes: [{ id: "a", label: "A" }], edges: [] }));
  const sstW = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    ["parent_code", "child_code", "child_name", "ENG", "PST"].map((s) => `<si><t>${s}</t></si>`).join("") + "</sst>";
  const sheetW = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>` +
    `<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2" s="1"><v>45292</v></c></row>` +
    "</sheetData></worksheet>";
  writeFileSync(join(dir2, "dates.xlsx"), zip([
    ["xl/workbook.xml", datesWorkbook],
    ["xl/_rels/workbook.xml.rels", datesRels],
    ["xl/sharedStrings.xml", sstW],
    ["xl/styles.xml", datesStyles],
    ["xl/worksheets/sheet1.xml", sheetW],
  ]));
  const [reply2] = await converse(
    [call(1, "from_table", { file: "dates.xlsx" })], join(dir2, "data.json"));
  assert.equal(reply2.result.isError, undefined, blocks(reply2)[0].text);
  const summary = summaryOf(reply2);
  assert.equal(summary.status, "ok");
  assert.ok(summary.warnings.some((w) => /date cell\(s\) were converted/.test(w)),
    "the workbook reader's warning survived the merge into the answer: " + summary.warnings.join("; "));
});
