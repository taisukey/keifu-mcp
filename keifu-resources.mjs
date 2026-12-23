/**
 * keifu-resources — the exemplar layer of keifu-mcp.
 *
 * The family's sample sheets were published for people: Pages a
 * person opens in a browser. An agent arriving at this server got
 * the grammar and the tools but no worked example to learn the
 * shape from. These MCP resources close that: the fictional sample
 * datasets behind the published samples, served read-only, each
 * with a note of what it demonstrates and where its data came
 * from. Every dataset is fictional, and each is the data of the
 * public sample it names — extracted from the family's own
 * published files, never retyped.
 *
 * The grammar resource serves the repo's own maintained document
 * (skills/keifu-mcp/SKILL.md, which carries the grammar as this
 * server speaks it), falling back to the README where the skill
 * file is not installed.
 */
import { readFileSync } from "node:fs";

const SAMPLES = [
  {
    file: "sample-parts.json",
    uri: "keifu://samples/parts",
    name: "Sample: a small bill of materials",
    description: "The bundled starter sample: a project, an engine assembly and its parts. " +
      "View: sheet. Grammar shown: qty on edges (the roll-up the qty tool answers), kinds, groups, day, and part codes in meta. " +
      "Source: this repo's examples/sample-parts.json, the file the server is usually started with.",
  },
  {
    file: "sample-coffee.json",
    uri: "keifu://samples/coffee",
    name: "Sample: one cup of coffee, back to the cherry",
    description: "The lineage of one cup of coffee, from the cherry on the tree to the cup. " +
      "View: sheet. Grammar shown: life-unit amounts (grams, yen, minutes) carried in node meta, and labels on edges for the step between stages. " +
      "Source: the keifu repo's published sample (docs/sample-coffee.html); the nodes and edges are the page's own data, with the grammar field added so the file stands alone.",
  },
  {
    file: "sample-camp-gear.json",
    uri: "keifu://samples/camp-gear",
    name: "Sample: camp gear, weighed in grams",
    description: "A weekend tent kit: sets inside a pack, every item's weight rolled up into a single gram node (3,110 g in total). " +
      "View: sheet / tree. Grammar shown: qty as weight towards a unit node, and one edge whose qty is missing with the reason \"unweighed\" — the knife has not been weighed yet, and the totals say so. " +
      "Source: the keifu-tui repo's examples/sample-camp-gear.json, the data behind its published sample page.",
  },
  {
    file: "sample-meeting.json",
    uri: "keifu://samples/meeting-ledger",
    name: "Sample: a meeting ledger",
    description: "Three fictional project meetings and the documents each one produced, kept as a ledger. " +
      "View: sheet. Grammar shown: events and day for the timeline, meeting codes in meta, and edges that carry a decision from one meeting to the next. " +
      "Source: the keifu-tui repo's examples/sample-meeting.json, the data behind its published meeting-ledger sample.",
  },
  {
    file: "sample-flow.json",
    uri: "keifu://samples/flow",
    name: "Sample: a support desk's request flow",
    description: "Requests arriving at a support desk, split between a cache and a model, per day set (today / this week). " +
      "View: flow. Grammar shown: qty on every edge (requests per second) and a day on each edge, which is what lets the Flow view switch between day sets. " +
      "Source: the keifu repo's published Flow sample (docs/sample-flow.html); the nodes and edges are the page's own data, with the grammar field added so the file stands alone.",
  },
  {
    file: "sample-fridge.json",
    uri: "keifu://samples/fridge",
    name: "Sample: the contents of a fridge",
    description: "A home fridge: shelves and pockets as the middle layer, foods as the leaves, amounts in meta. " +
      "View: tree / cards (in its home repo it is drawn by holon). Grammar shown: a plain three-level nesting with no quantities — the shape to reach for when the data is a classification, not a composition. " +
      "Source: the holon repo's published sample (sample-fridge.html); its row form (id / parent / name / value / img) is converted to nodes and edges here, with value and img kept in each node's meta.",
  },
];

export const GRAMMAR_URI = "keifu://grammar";

/** The resource list: the sample datasets, then the grammar
 *  document. Static metadata — the contents are read on demand. */
export function listResources() {
  const out = SAMPLES.map((s) => ({
    uri: s.uri, name: s.name, mimeType: "application/json", description: s.description,
  }));
  out.push({
    uri: GRAMMAR_URI,
    name: "The keifu grammar, as this server speaks it",
    mimeType: "text/markdown",
    description: "The repo's maintained skill document: when to use this server, its tools, and the keifu grammar " +
      "(nodes, edges, qty and missing, events) in the form the tools accept. Falls back to the README where the skill file is not installed.",
  });
  return out;
}

/** Read one resource by URI. Returns the MCP contents entry.
 *  Throws a named error for an unknown URI or an unreadable file —
 *  fixed messages, no file content or fs detail leaks. */
export function readResource(uri) {
  if (uri === GRAMMAR_URI) {
    for (const rel of ["skills/keifu-mcp/SKILL.md", "README.md"]) {
      try {
        const text = readFileSync(new URL("./" + rel, import.meta.url), "utf8");
        return { uri, mimeType: "text/markdown", text };
      } catch { /* try the next home */ }
    }
    throw new Error("grammar resource is not available in this installation");
  }
  const sample = SAMPLES.find((s) => s.uri === uri);
  if (!sample) throw new Error(`unknown resource: ${JSON.stringify(uri)}`);
  let text;
  try {
    text = readFileSync(new URL("./examples/" + sample.file, import.meta.url), "utf8");
  } catch {
    throw new Error(`sample resource is not available in this installation: ${sample.file}`);
  }
  return { uri, mimeType: "application/json", text };
}
