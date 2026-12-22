import assert from "node:assert/strict";
import { test } from "node:test";
import { planOutput } from "@/lib/server/ffmpeg-plan";
import { choosePreview, normalizeFormat, type RawFormat } from "@/lib/server/normalize";
import { rewritePlaylist } from "@/lib/server/stream-proxy";
import { classifyError, errorSummary } from "@/lib/shared/errors";
import { renderFileName, sanitizeFileName } from "@/lib/shared/filename";
import { estimateSize, pickQuality, qualityOf, selectFormats, videoReencodeReasons } from "@/lib/shared/formats";
import { cuesInRange, dedupeRolling, parseJson3, parseVtt, toSrt } from "@/lib/shared/subtitles";
import { formatTime, parseTime } from "@/lib/shared/time";
import { DEFAULT_OUTPUT, type OutputOptions, type SourceFormat } from "@/lib/shared/types";

const opts = (patch: Partial<OutputOptions>): OutputOptions => ({ ...DEFAULT_OUTPUT, ...patch });
const formats = (list: RawFormat[]) => list.map((f, i) => normalizeFormat(f, i)).filter((f): f is SourceFormat => !!f);

// Shapes modelled on real yt-dlp output.
const YOUTUBE: RawFormat[] = [
  { format_id: "sb0", url: "x", protocol: "mhtml", ext: "mhtml", format_note: "storyboard" },
  { format_id: "140", url: "u", protocol: "https", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", abr: 129, language: "en" },
  { format_id: "251", url: "u", protocol: "https", ext: "webm", vcodec: "none", acodec: "opus", abr: 135, language: "en" },
  { format_id: "18", url: "u", protocol: "https", ext: "mp4", vcodec: "avc1.42001E", acodec: "mp4a.40.2", width: 640, height: 360, tbr: 500, fps: 30 },
  { format_id: "134", url: "u", protocol: "https", ext: "mp4", vcodec: "avc1.4d401e", acodec: "none", width: 640, height: 360, vbr: 300, fps: 30 },
  { format_id: "137", url: "u", protocol: "https", ext: "mp4", vcodec: "avc1.640028", acodec: "none", width: 1920, height: 1080, vbr: 4000, fps: 30 },
  { format_id: "248", url: "u", protocol: "https", ext: "webm", vcodec: "vp9", acodec: "none", width: 1920, height: 1080, vbr: 2600, fps: 30 },
  { format_id: "313", url: "u", protocol: "https", ext: "webm", vcodec: "vp9", acodec: "none", width: 3840, height: 2160, vbr: 18000, fps: 30 },
  { format_id: "401", url: "u", protocol: "https", ext: "mp4", vcodec: "av01.0.12M.08", acodec: "none", width: 3840, height: 2160, vbr: 12000, fps: 30 },
];

test("time parsing and formatting", () => {
  assert.equal(parseTime("1:02:03.5"), 3723.5);
  assert.equal(parseTime("62:10"), 3730);
  assert.equal(parseTime("95,25"), 95.25);
  assert.equal(parseTime("1h2m3s"), 3723);
  assert.equal(parseTime("00:99"), null);
  assert.equal(parseTime("abc"), null);
  assert.equal(parseTime(""), null);
  assert.equal(formatTime(3723.456, { ms: true }), "1:02:03.456");
  assert.equal(formatTime(59.9996, { ms: true }), "01:00.000");
});

test("quality labels handle vertical, square and cinematic video", () => {
  assert.equal(qualityOf(1080, 1920), 1080);
  assert.equal(qualityOf(576, 1024), 576);
  assert.equal(qualityOf(1920, 800), 1080);
  assert.equal(qualityOf(640, 640), 640);
  assert.equal(qualityOf(240, 180), 180);
  assert.equal(qualityOf(null, null), null);
  assert.equal(pickQuality([2160, 1080, 360], 720), 360);
  assert.equal(pickQuality([2160, 1080], 144), 1080);
  assert.equal(pickQuality([2160, 1080], "best"), 2160);
});

test("format selection for YouTube-like sources", () => {
  const list = formats(YOUTUBE);
  assert.ok(!list.some((f) => f.id === "sb0"), "storyboards are excluded");
  const pick = (o: Partial<OutputOptions>) => {
    const s = selectFormats(list, opts(o));
    return [s.video?.id ?? null, s.audio?.id ?? null];
  };
  assert.deepEqual(pick({}), ["401", "140"]);
  assert.deepEqual(pick({ quality: 1080 }), ["137", "140"]);
  assert.deepEqual(pick({ quality: 1080, container: "webm" }), ["248", "251"]);
  assert.deepEqual(pick({ quality: 360 }), ["134", "140"]);
  assert.deepEqual(pick({ quality: 1080, vcodec: "vp9" }), ["248", "140"]);
  assert.deepEqual(pick({ container: "mp3" }), [null, "251"]);
  assert.deepEqual(pick({ container: "m4a" }), [null, "140"]);
  assert.deepEqual(pick({ quality: 1080, removeAudio: true }), ["137", null]);
});

test("muxed high bitrate streams win over weak split streams (X/Twitter)", () => {
  const list = formats([
    { format_id: "hls-audio-128000", url: "u", protocol: "m3u8_native", ext: "mp4", vcodec: "none", acodec: null, abr: 128 },
    { format_id: "http-10368", url: "u", protocol: "https", ext: "mp4", width: 1920, height: 1080, tbr: 10368 },
    { format_id: "hls-1460", url: "u", protocol: "m3u8_native", ext: "mp4", vcodec: "avc1.640032", acodec: "none", width: 1920, height: 1080, tbr: 1460 },
  ]);
  const s = selectFormats(list, opts({}));
  assert.equal(s.video?.id, "http-10368");
  assert.equal(s.audio?.id, "http-10368");
});

test("vertical TikTok formats prefer H.264 for MP4", () => {
  const list = formats([
    { format_id: "h264", url: "u", protocol: "https", ext: "mp4", vcodec: "h264", acodec: "aac", width: 576, height: 1024, tbr: 2240 },
    { format_id: "h265", url: "u", protocol: "https", ext: "mp4", vcodec: "h265", acodec: "aac", width: 720, height: 1280, tbr: 1175 },
  ]);
  assert.equal(selectFormats(list, opts({ quality: 576 })).video?.id, "h264");
  assert.equal(selectFormats(list, opts({})).video?.id, "h265");
  assert.equal(choosePreview(list, new Map()).type, "progressive");
});

test("preview uses synchronized video + audio for split streams", () => {
  const choice = choosePreview(formats(YOUTUBE.filter((f) => f.format_id !== "18")), new Map());
  assert.equal(choice.type, "dual");
});

test("size estimation", () => {
  const list = formats(YOUTUBE);
  const mp3 = opts({ container: "mp3", audioBitrate: 192 });
  assert.equal(estimateSize(selectFormats(list, mp3), mp3, 600, 10), 240_000);
  const clip = opts({ quality: 1080 });
  const bytes = estimateSize(selectFormats(list, clip), clip, 600, 60)!;
  assert.ok(bytes > 30_000_000 && bytes < 33_000_000, String(bytes));
});

test("re-encode reasons", () => {
  const src = { codec: "h264", quality: 1080, fps: 30 };
  assert.deepEqual(videoReencodeReasons(src, opts({}), true), []);
  assert.deepEqual(videoReencodeReasons(src, opts({ cutMode: "precise" }), true), ["precise"]);
  assert.deepEqual(videoReencodeReasons(src, opts({ container: "webm" }), false), ["container"]);
  assert.deepEqual(videoReencodeReasons(src, opts({ quality: 480 }), false), ["scale"]);
});

const HD = { codec: "h264", width: 1920, height: 1080, fps: 30 };
const encoder = { hardware: [], useHardware: true, preset: "balanced" as const };
const plan = (o: Partial<OutputOptions>, extra: Partial<Parameters<typeof planOutput>[0]> = {}) =>
  planOutput({ options: opts(o), video: HD, audio: { codec: "aac" }, isCut: true, duration: 10, encoder, ...extra });

test("ffmpeg planning: lossless copy vs precise re-encode", () => {
  const fast = plan({});
  assert.deepEqual(fast.videoArgs, ["-c:v", "copy"]);
  assert.deepEqual(fast.audioArgs, ["-c:a", "copy"]);
  const precise = plan({ cutMode: "precise" });
  assert.equal(precise.videoArgs[1], "libx264");
  assert.equal(precise.audioArgs[1], "aac");
});

test("ffmpeg planning: containers, codecs and filters", () => {
  const webm = plan({ container: "webm" });
  assert.equal(webm.videoArgs[1], "libvpx-vp9");
  assert.equal(webm.audioArgs[1], "libopus");
  assert.equal(plan({ container: "mp3" }).audioArgs[1], "libmp3lame");
  assert.equal(plan({ container: "mp3" }).includeVideo, false);
  assert.equal(plan({}, { audio: { codec: "opus" } }).audioArgs[1], "aac");
  assert.match(plan({ container: "gif" }).videoFilter!, /fps=15,scale=854:480.*palettegen/);
  assert.match(plan({ aspect: "9:16" }).videoFilter!, /crop=606:1080/);
  assert.match(plan({ aspect: "9:16", aspectFit: "blur" }).videoFilter!, /scale=1080:1920.*overlay/);
  assert.ok(plan({}, { video: { ...HD, codec: "h265" } }).containerArgs.includes("hvc1"));
  assert.match(plan({ fade: true }).videoFilter!, /fade=t=out:st=9.500/);
  assert.equal(plan({ cutMode: "precise" }, { encoder: { ...encoder, hardware: ["h264_nvenc"] } }).videoArgs[1], "h264_nvenc");
});

test("subtitles: parsing, rolling captions, retiming", () => {
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello <c>world</c>\n\n00:00:03.000 --> 00:00:05.000\nHello world\nSecond &amp; line\n";
  const cues = dedupeRolling(parseVtt(vtt));
  assert.deepEqual(cues.map((c) => c.text), ["Hello world", "Second & line"]);
  const range = cuesInRange(cues, 2, 4);
  assert.deepEqual(range.map((c) => [c.start, c.end]), [[0, 1], [1, 2]]);
  assert.match(toSrt(range), /^1\n00:00:00,000 --> 00:00:01,000\nHello world\n/);
  const json = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 4000, segs: [{ utf8: "a" }] }, { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: "b" }] }] });
  assert.equal(parseJson3(json)[0].end, 2);
});

test("file names are safe for Windows", () => {
  assert.equal(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j. '), "a b c d e f g h i j");
  assert.equal(sanitizeFileName("CON"), "CON_");
  assert.equal(sanitizeFileName("..."), "video");
  assert.equal(sanitizeFileName("Şarkı: İğne & Çay"), "Şarkı İğne & Çay");
  assert.equal(sanitizeFileName("x".repeat(300)).length, 140);
  assert.equal(renderFileName("{title}{clip}", { title: "My / Video", start: 65, end: 130 }), "My Video [00.01.05-00.02.10]");
  assert.equal(renderFileName("{title} - {quality}{clip}", { title: "T", quality: "720p", clipName: "Intro" }), "T - 720p - Intro");
  assert.ok(renderFileName("{title}{clip}", { title: "y".repeat(400), start: 0, end: 5 }).endsWith("[00.00.00-00.00.05]"));
});

test("errors are classified into actionable codes", () => {
  const cases: Array<[string, string]> = [
    ["ERROR: [youtube] x: Sign in to confirm you’re not a bot.", "BOT_CHECK"],
    ["ERROR: [Reddit] 6rrwyj: Account authentication is required. Use --cookies-from-browser", "LOGIN_REQUIRED"],
    ["ERROR: [vimeo] 76979871: The web client only works when logged-in.", "LOGIN_REQUIRED"],
    ["ERROR: Unsupported URL: https://example.com/", "UNSUPPORTED_URL"],
    ["ERROR: unable to download video data: HTTP Error 403: Forbidden", "FORBIDDEN"],
    ["getaddrinfo ENOTFOUND github.com", "NETWORK"],
    ["ERROR: This video is DRM protected", "DRM"],
    ["ERROR: [youtube] abc: Private video", "PRIVATE"],
    ["ERROR: [youtube] abc: Video unavailable", "UNAVAILABLE"],
    ["ENOSPC: no space left on device", "DISK_FULL"],
  ];
  for (const [text, code] of cases) assert.equal(classifyError(text), code, text);
  assert.equal(errorSummary("WARNING: x\nERROR: [vimeo] failed\n"), "[vimeo] failed");
});

test("HLS playlists are rewritten through the proxy", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio/a.m3u8"',
    "#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"",
    "v/360",
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example/k"',
    "#EXTINF:4,",
    "seg1.ts",
  ].join("\n");
  const seen: Array<[string, string]> = [];
  const out = rewritePlaylist(master, "https://cdn.example/p/index.m3u8", (url, kind) => {
    seen.push([url, kind]);
    return `${kind}-${seen.length}`;
  });
  assert.deepEqual(seen, [
    ["https://cdn.example/p/audio/a.m3u8", "playlist"],
    ["https://cdn.example/p/v/360", "playlist"],
    ["https://cdn.example/p/init.mp4", "init"],
    ["https://keys.example/k", "key"],
    ["https://cdn.example/p/seg1.ts", "segment"],
  ]);
  assert.match(out, /URI="playlist-1"/);
});
