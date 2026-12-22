import type { Cue } from "./types";

function parseStamp(stamp: string): number {
  const parts = stamp.trim().replace(",", ".").split(":").map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

/** Parses WebVTT and SubRip. */
export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = text.replace(/\r/g, "").replace(/^\uFEFF/, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const timing = lines.findIndex((l) => l.includes("-->"));
    if (timing === -1) continue;
    const match = lines[timing].match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
    if (!match) continue;
    const content = lines
      .slice(timing + 1)
      .map((l) => decodeEntities(l.replace(/<[^>]*>/g, "").replace(/\{\\[^}]*\}/g, "")).trim())
      .filter(Boolean)
      .join("\n");
    if (content) cues.push({ start: parseStamp(match[1]), end: parseStamp(match[2]), text: content });
  }
  return cues;
}

/** YouTube's json3 caption format. */
export function parseJson3(text: string): Cue[] {
  const data = JSON.parse(text) as {
    events?: Array<{ tStartMs?: number; dDurationMs?: number; segs?: Array<{ utf8?: string }> }>;
  };
  const cues: Cue[] = [];
  for (const event of data.events ?? []) {
    const content = (event.segs ?? []).map((s) => s.utf8 ?? "").join("").replace(/\s+/g, " ").trim();
    if (!content || event.tStartMs === undefined) continue;
    const start = event.tStartMs / 1000;
    cues.push({ start, end: start + (event.dDurationMs ?? 2000) / 1000, text: content });
  }
  // Auto captions overlap (rolling window); close each cue when the next one begins.
  for (let i = 0; i < cues.length - 1; i++) {
    if (cues[i].end > cues[i + 1].start) cues[i].end = Math.max(cues[i].start + 0.2, cues[i + 1].start);
  }
  return cues;
}

export function parseTtml(text: string): Cue[] {
  const cues: Cue[] = [];
  const pattern = /<p\b[^>]*begin="([^"]+)"[^>]*end="([^"]+)"[^>]*>([\s\S]*?)<\/p>/g;
  for (const match of text.matchAll(pattern)) {
    const stamp = (v: string) => (v.endsWith("s") ? Number(v.slice(0, -1)) : parseStamp(v));
    const content = decodeEntities(match[3].replace(/<br\s*\/?>/g, "\n").replace(/<[^>]*>/g, "")).trim();
    if (content) cues.push({ start: stamp(match[1]), end: stamp(match[2]), text: content });
  }
  return cues;
}

/** YouTube auto-generated VTT repeats the previous line in every cue. */
export function dedupeRolling(cues: Cue[]): Cue[] {
  const result: Cue[] = [];
  let lastLine = "";
  for (const cue of cues) {
    const lines = cue.text.split("\n").filter((l) => l !== lastLine);
    if (!lines.length) continue;
    lastLine = lines[lines.length - 1];
    result.push({ ...cue, text: lines.join("\n") });
  }
  return result;
}

export function parseSubtitle(content: string, ext: string): Cue[] {
  if (ext === "json3") return parseJson3(content);
  if (ext === "ttml" || ext === "srv3" || content.includes("<tt ")) return parseTtml(content);
  return dedupeRolling(parseVtt(content));
}

/** Cues overlapping [start, end], clamped and shifted so the range starts at 0 (+offset). */
export function cuesInRange(cues: Cue[], start: number, end: number, offset = 0): Cue[] {
  return cues
    .filter((c) => c.end > start + 0.05 && c.start < end - 0.05)
    .map((c) => ({
      start: Math.max(0, c.start - start) + offset,
      end: Math.min(end - start, c.end - start) + offset,
      text: c.text,
    }));
}

function srtStamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor((ms % 3_600_000) / 60_000))}:${pad(
    Math.floor((ms % 60_000) / 1000),
  )},${pad(ms % 1000, 3)}`;
}

export function toSrt(cues: Cue[]): string {
  return cues.map((c, i) => `${i + 1}\n${srtStamp(c.start)} --> ${srtStamp(c.end)}\n${c.text}\n`).join("\n");
}
