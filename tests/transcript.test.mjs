import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { convertTranscript, detectFormat, UNKNOWN_SPEAKER } from "../keifu-transcript.mjs";

const VTT = readFileSync(new URL("../examples/sample-meeting.vtt", import.meta.url), "utf8");
const SRT = readFileSync(new URL("../examples/sample-meeting.srt", import.meta.url), "utf8");

test("VTT: voice-tag speakers, meeting root, next-chain in order", () => {
  const conv = convertTranscript(VTT, { title: "Spring order check" });
  assert.equal(conv.format, "vtt");
  assert.equal(conv.data.grammar, 1);
  assert.equal(conv.data.nodes[0].id, "meeting");
  assert.equal(conv.data.nodes[0].label, "Spring order check");
  const utt = conv.data.nodes.slice(1);
  assert.equal(utt.length, 6);
  assert.deepEqual(utt.map((n) => n.id), ["u1", "u2", "u3", "u4", "u5", "u6"]);
  assert.deepEqual(utt.map((n) => n.label),
    ["Aoki", "Bennet", "Carla", "Aoki", UNKNOWN_SPEAKER, "Bennet"]);
  assert.deepEqual(conv.speakers, ["Aoki", "Bennet", "Carla"]);
  // The chain: meeting -> u1 -> u2 -> ... -> u6, every edge "next".
  assert.equal(conv.data.edges.length, 6);
  assert.deepEqual(conv.data.edges.map((e) => `${e.from}->${e.to}`),
    ["meeting->u1", "u1->u2", "u2->u3", "u3->u4", "u4->u5", "u5->u6"]);
  assert.ok(conv.data.edges.every((e) => e.type === "next"));
  // Order is the file's time order, carried in meta and day.
  assert.equal(utt[0].meta.start, "00:00:01.000");
  assert.equal(utt[0].meta.quote,
    "Let us start with the delivery schedule for the spring parts order.");
  assert.deepEqual(utt.map((n) => n.day), [0, 1, 2, 3, 4, 5]);
});

test("VTT: the long gap is carried on the edge and in meta, not dropped", () => {
  const conv = convertTranscript(VTT);
  const edge = conv.data.edges.find((e) => e.from === "u4" && e.to === "u5");
  assert.equal(edge.label, "+300s"); // 00:00:24 end -> 00:05:24 start
  const u5 = conv.data.nodes.find((n) => n.id === "u5");
  assert.equal(u5.meta.gap_before, 300);
  // Short gaps stay numeric in meta but earn no edge label.
  const u2 = conv.data.nodes.find((n) => n.id === "u2");
  assert.equal(u2.meta.gap_before, 1);
  assert.equal(conv.data.edges.find((e) => e.to === "u2").label, undefined);
});

test("VTT: the unattributed line is kept under [不明] with a warning", () => {
  const conv = convertTranscript(VTT);
  const u5 = conv.data.nodes.find((n) => n.id === "u5");
  assert.equal(u5.label, UNKNOWN_SPEAKER);
  assert.equal(u5.group, UNKNOWN_SPEAKER);
  assert.equal(u5.meta.quote, "Sorry, the call dropped on my side for a while.");
  assert.equal(conv.warnings.length, 1);
  assert.match(conv.warnings[0], /1 of 6 utterance\(s\) have no attributed speaker/);
});

test("SRT: prefix speakers give the same shape as the VTT original", () => {
  const conv = convertTranscript(SRT);
  assert.equal(conv.format, "srt");
  const utt = conv.data.nodes.slice(1);
  assert.deepEqual(utt.map((n) => n.label),
    ["Aoki", "Bennet", "Carla", "Aoki", UNKNOWN_SPEAKER, "Bennet"]);
  assert.deepEqual(conv.speakers, ["Aoki", "Bennet", "Carla"]);
  assert.equal(conv.data.edges.find((e) => e.to === "u5").label, "+300s");
  // The prefix is attribution, not part of the quote.
  assert.equal(utt[0].meta.quote,
    "Let us start with the delivery schedule for the spring parts order.");
});

test("no attribution anywhere: conversion succeeds, warning says so", () => {
  const bare = [
    "WEBVTT", "",
    "00:00:01.000 --> 00:00:03.000", "First line without a name.", "",
    "00:00:04.000 --> 00:00:06.000", "Second line, still anonymous.", "",
  ].join("\n");
  const conv = convertTranscript(bare);
  assert.equal(conv.data.nodes.length, 3); // meeting + 2 utterances
  assert.ok(conv.data.nodes.slice(1).every((n) => n.label === UNKNOWN_SPEAKER));
  assert.equal(conv.speakers.length, 0);
  assert.equal(conv.warnings.length, 1);
  assert.match(conv.warnings[0], /no speaker attribution found in any cue/);
});

test("detectFormat and error paths", () => {
  assert.equal(detectFormat(VTT), "vtt");
  assert.equal(detectFormat(SRT), "srt");
  assert.equal(detectFormat("just some prose"), null);
  assert.throws(() => convertTranscript("just some prose"), /cannot detect/);
  assert.throws(() => convertTranscript(""), /empty/);
});

/** One server process per conversation, as in first-sheet.test.mjs. */
function converse(requests, file = "examples/sample-parts.json") {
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

test("from_transcript tool: pasted VTT converts, holds, and answers follow-ups", async () => {
  const [conv, stats] = await converse([
    call(1, "from_transcript", { text: VTT, title: "Spring order check" }),
    call(2, "stats", {}),
  ]);
  assert.equal(conv.result.isError, undefined);
  const summary = summaryOf(conv);
  assert.equal(summary.tool, "from_transcript");
  assert.equal(summary.status, "ok");
  assert.equal(summary.format, "vtt");
  assert.equal(summary.nodes, 7);
  assert.equal(summary.edges, 6);
  assert.deepEqual(summary.speakers, ["Aoki", "Bennet", "Carla"]);
  assert.deepEqual(summary.issues, []);
  assert.equal(summary.held_as, "(session table)");
  const jsonBlock = blocks(conv).find((b) => b.type === "text" && b.text.startsWith("keifu JSON:"));
  const data = JSON.parse(jsonBlock.text.slice("keifu JSON:\n".length));
  assert.equal(data.nodes.find((n) => n.id === "u5").label, UNKNOWN_SPEAKER);
  assert.equal(JSON.parse(blocks(stats)[0].text).nodes, 7);
});

test("from_transcript tool: served .srt file input, escape rejected", async () => {
  const [inside, escape] = await converse([
    call(1, "from_transcript", { file: "sample-meeting.srt" }),
    call(2, "from_transcript", { file: "../README.md" }),
  ]);
  const summary = summaryOf(inside);
  assert.equal(summary.status, "ok");
  assert.equal(summary.format, "srt");
  assert.equal(summary.nodes, 7);
  assert.equal(escape.result.isError, true);
  assert.match(blocks(escape)[0].text, /inside the served data directory/);
});
