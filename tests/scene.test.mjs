import { test } from "node:test";
import assert from "node:assert/strict";
import { sceneForFinding, sceneForProblem } from "../keifu-scene.mjs";
import { checkChart } from "../keifu-check.mjs";

const CHAIN = {
  nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }],
  edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "a", to: "c" }],
};

test("a crossing finding's scene replays the crossing when drawn on its own", () => {
  const [finding] = checkChart(CHAIN);
  const scene = sceneForFinding(CHAIN, finding);
  // In the chain every node is an ancestor of the flagged edge's
  // ends, so the scene is the whole data — nothing is cut away.
  assert.deepEqual(scene, CHAIN);
  const replay = checkChart(scene);
  assert.equal(replay.length, 1);
  assert.equal(replay[0].kind, "edge-crosses-node");
  assert.deepEqual(replay[0].edge, { from: "a", to: "c" });
  assert.equal(replay[0].node, "b");
});

test("a finding's scene drops branches that are not ancestors of the flagged nodes", () => {
  const data = {
    nodes: [...CHAIN.nodes, { id: "z", label: "Z" }, { id: "y", label: "Y" }],
    edges: [...CHAIN.edges, { from: "z", to: "y" }],
  };
  const [finding] = checkChart(data);
  const scene = sceneForFinding(data, finding);
  assert.deepEqual(scene.nodes.map((n) => n.id), ["a", "b", "c"]);
  assert.deepEqual(scene.edges, CHAIN.edges);
});

test("an outside-canvas finding's scene keeps the flagged edge and replays the overrun", () => {
  const wide = "Wide wide wide";
  const data = {
    nodes: [
      { id: "l", label: wide }, { id: "r", label: "R" },
      { id: "w", label: wide }, { id: "c", label: "C" },
    ],
    edges: [{ from: "l", to: "w" }, { from: "r", to: "c", qty: 123456789 }],
  };
  const finding = checkChart(data).find((f) => f.kind === "edge-label-outside-canvas");
  const scene = sceneForFinding(data, finding);
  assert.deepEqual(scene.nodes.map((n) => n.id), ["r", "c"]);
  assert.deepEqual(scene.edges, [{ from: "r", to: "c", qty: 123456789 }]);
  const replay = checkChart(scene).find((f) => f.kind === "edge-label-outside-canvas");
  assert.ok(replay, "the scene alone still runs the label off its canvas");
  assert.deepEqual(replay.edge, { from: "r", to: "c" });
});

test("a duplicate-id problem's scene is the duplicated entries themselves", () => {
  const data = {
    nodes: [{ id: "a", label: "A1" }, { id: "b", label: "B" }, { id: "a", label: "A2" }],
    edges: [{ from: "a", to: "b" }],
  };
  const scene = sceneForProblem(data, { kind: "duplicate-id", id: "a", count: 2 });
  assert.deepEqual(scene, { nodes: [data.nodes[0], data.nodes[2]], edges: [] });
});

test("a dangling-edge problem's scene is the edge and the end that exists", () => {
  const data = {
    nodes: [{ id: "a", label: "A" }],
    edges: [{ from: "a", to: "ghost", qty: 5 }],
  };
  const scene = sceneForProblem(data, { kind: "dangling-edge", from: "a", to: "ghost", missing: "to" });
  assert.deepEqual(scene, { nodes: [data.nodes[0]], edges: [data.edges[0]] });
});

test("a dangling edge missing both ends has a scene of the edge alone", () => {
  const data = {
    nodes: [{ id: "a", label: "A" }],
    edges: [{ from: "x", to: "y" }],
  };
  const scene = sceneForProblem(data, { kind: "dangling-edge", from: "x", to: "y", missing: "both" });
  assert.deepEqual(scene, { nodes: [], edges: [data.edges[0]] });
});

test("a cycle problem's scene is the cycle's nodes and edges, nothing else", () => {
  const data = {
    nodes: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "z" }],
    edges: [
      { from: "a", to: "b" }, { from: "b", to: "c" },
      { from: "c", to: "a" }, { from: "a", to: "z" },
    ],
  };
  const scene = sceneForProblem(data, { kind: "cycle", path: ["a", "b", "c", "a"] });
  assert.deepEqual(scene.nodes.map((n) => n.id), ["a", "b", "c"]);
  assert.deepEqual(scene.edges, data.edges.slice(0, 3));
});

test("a problem kind with no scene returns null, not a dressed-up guess", () => {
  assert.equal(sceneForProblem({ nodes: [], edges: [] }, { kind: "something-else" }), null);
});
