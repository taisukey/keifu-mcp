/**
 * keifu-transcript — meeting transcript (WebVTT / SRT) -> keifu JSON.
 * The transcript entrance for keifu-mcp: a meeting recording's captions
 * usually sleep in a .vtt or .srt export (Zoom, Meet, Teams all export
 * one of the two), not in keifu JSON. Conversion is deterministic:
 * the meeting becomes the root node, each utterance a node labelled
 * with its speaker, and consecutive utterances are chained with
 * "next" edges that carry the silence between them as their label.
 * An utterance whose speaker cannot be attributed keeps the speaker
 * "[不明]" (unknown) and is never dropped: an unknown speaker is a
 * statement, like a missing quantity, not an absence. When no cue in
 * the whole file carries attribution, the conversion still succeeds
 * and says so in its warnings instead of guessing. No dependencies,
 * no disk writes.
 */

/** Pasted-transcript size cap (characters). One meeting, not an archive. */
export const MAX_TRANSCRIPT_CHARS = 262144;
/** Served-file transcript size cap (bytes). */
export const MAX_TRANSCRIPT_BYTES = 1048576;

/** Speaker label for an utterance with no attribution. */
export const UNKNOWN_SPEAKER = "[不明]";

/** "HH:MM:SS.mmm" / "MM:SS.mmm" (dot or comma decimals) -> seconds. */
function toSeconds(ts) {
  const parts = String(ts).trim().replace(",", ".").split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.length === 3
    ? nums[0] * 3600 + nums[1] * 60 + nums[2]
    : nums[0] * 60 + nums[1];
}

const TIMING_RE =
  /(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,2}:\d{2}[.,]\d{1,3})/;

/** Split caption text into cue blocks: arrays of lines separated by
 *  blank lines, with the file preamble (WEBVTT header, a UTF-8 BOM)
 *  removed. */
function blocks(text) {
  const src = String(text).replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  return src
    .split(/\n{2,}/)
    .map((b) => b.split("\n"))
    .filter((lines) => lines.some((l) => l.trim() !== ""));
}

/** Extract cues ({ start, end, lines }) from either format. A block is
 *  a cue when one of its first two lines carries a timing arrow; the
 *  rest of the block is the payload. Header/NOTE/STYLE blocks have no
 *  timing line and fall away here. */
function extractCues(text) {
  const cues = [];
  for (const lines of blocks(text)) {
    const tIdx = lines.findIndex((l) => TIMING_RE.test(l));
    if (tIdx < 0 || tIdx > 1) continue;
    const m = lines[tIdx].match(TIMING_RE);
    const start = toSeconds(m[1]);
    const end = toSeconds(m[2]);
    if (start === null || end === null) continue;
    cues.push({ start, end, lines: lines.slice(tIdx + 1) });
  }
  return cues;
}

/** "vtt" when the WEBVTT header is present, "srt" when the timings
 *  use comma decimals and numbered cues, else null. */
export function detectFormat(text) {
  const src = String(text);
  if (/^\s*(?:﻿)?WEBVTT/.test(src)) return "vtt";
  if (TIMING_RE.test(src) && /-->.*,/.test(src)) return "srt";
  if (TIMING_RE.test(src)) return "vtt"; // headerless VTT-shaped timings
  return null;
}

const VOICE_TAG_RE = /<v\s+([^>]+?)>/;
/** A "Name:" prefix: short, word-like, no sentence punctuation. Kept
 *  deliberately narrow so ordinary sentences containing a colon are
 *  not mistaken for attribution. */
const PREFIX_RE = /^([^\s:：][^:：]{0,38}?):\s+(\S[\s\S]*)$/;

function looksLikeSpeaker(name) {
  const words = name.trim().split(/\s+/);
  if (words.length > 4) return false;
  if (/[。．.!?！？、,"]/.test(name)) return false;
  return true;
}

/** One cue's payload -> { speaker, text }. Attribution order: a VTT
 *  voice tag with a class-free name ("<v Name>"), a "Name:" prefix,
 *  else null (unattributed). All other inline tags are stripped. */
function cueUtterance(lines) {
  let raw = lines.map((l) => l.trim()).filter(Boolean).join("\n");
  let speaker = null;
  const voice = raw.match(VOICE_TAG_RE);
  if (voice) {
    // Tag content is the voice name, optionally led by .class tokens.
    speaker = voice[1].replace(/^\.[\w-]+\s+/, "").trim() || null;
    raw = raw.replace(/<v(?:\s[^>]*)?>/g, "").replace(/<\/v>/g, "");
  }
  raw = raw.replace(/<[^>]+>/g, "").trim();
  if (!speaker) {
    const firstLine = raw.split("\n", 1)[0];
    const pm = firstLine.match(PREFIX_RE);
    if (pm && looksLikeSpeaker(pm[1])) {
      speaker = pm[1].trim();
      raw = (pm[2] + raw.slice(firstLine.length)).trim();
    }
  }
  return { speaker, text: raw.replace(/\s*\n\s*/g, " ").trim() };
}

const fmtTs = (sec) => {
  const s = Math.max(0, sec);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = (s % 60).toFixed(3).padStart(6, "0");
  return `${hh}:${mm}:${ss}`;
};

/** Convert VTT/SRT transcript text to keifu data
 *  ({ grammar: 1, nodes, edges }). The meeting is the root; utterance
 *  i is node "u<i+1>", labelled with its speaker, grouped by speaker,
 *  with meta { start, end, quote } (timestamps as HH:MM:SS.mmm) and
 *  meta.gap_before (seconds of silence before it, from the second
 *  utterance on). Consecutive utterances are chained with edges of
 *  type "next"; a silence of two seconds or more (beyond ordinary
 *  turn-taking) is also the edge's label ("+300s"). Returns { ok, data, format, speakers, warnings }
 *  — warnings carry the attribution report, never a silent guess. */
export function convertTranscript(text, { title } = {}) {
  if (typeof text !== "string" || !text.trim())
    throw new Error("transcript text is empty");
  const format = detectFormat(text);
  if (!format)
    throw new Error("cannot detect a WebVTT or SRT transcript (no cue timings found)");
  const cues = extractCues(text);
  if (!cues.length) throw new Error("transcript contains no cues");
  cues.sort((a, b) => a.start - b.start);

  const warnings = [];
  const nodes = [{ id: "meeting", label: title || "Meeting", kind: "meeting" }];
  const edges = [];
  const speakers = new Set();
  let attributed = 0;
  let prev = null;
  cues.forEach((cue, i) => {
    const { speaker, text: quote } = cueUtterance(cue.lines);
    const name = speaker ?? UNKNOWN_SPEAKER;
    if (speaker) { attributed++; speakers.add(speaker); }
    const id = `u${i + 1}`;
    const gap = prev ? Math.max(0, cue.start - prev.end) : 0;
    const meta = { start: fmtTs(cue.start), end: fmtTs(cue.end), quote };
    if (prev) meta.gap_before = Math.round(gap * 1000) / 1000;
    nodes.push({ id, label: name, kind: "utterance", group: name, day: i, meta });
    const edge = { from: prev ? prev.id : "meeting", to: id, type: "next" };
    if (prev && gap >= 2) edge.label = `+${Math.round(gap * 10) / 10}s`;
    edges.push(edge);
    prev = { id, end: cue.end };
  });
  if (!attributed) {
    warnings.push(
      "no speaker attribution found in any cue (no <v> voice tags, no \"Name:\" prefixes); " +
      `every utterance is grouped under ${UNKNOWN_SPEAKER}. ` +
      "The conversion was still made; re-export with speaker labels for attribution.");
  } else if (attributed < cues.length) {
    warnings.push(
      `${cues.length - attributed} of ${cues.length} utterance(s) have no attributed speaker; ` +
      `they are grouped under ${UNKNOWN_SPEAKER}, not dropped.`);
  }
  return {
    ok: true,
    data: { grammar: 1, nodes, edges },
    format,
    speakers: [...speakers],
    warnings,
  };
}
