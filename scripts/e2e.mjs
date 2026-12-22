#!/usr/bin/env node
/**
 * End-to-end test of the whole backend against a production build.
 *   npm run build && node scripts/e2e.mjs            # offline: generated media served locally
 *   node scripts/e2e.mjs --online                    # plus real platforms (network dependent)
 * The server runs in desktop mode (embedded PGlite + token), downloads yt-dlp/FFmpeg/Deno itself.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORK = process.env.E2E_DIR || path.join(os.tmpdir(), "kesit-e2e");
const PORT = 3999;
const MEDIA_PORT = 3998;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "e2e-token";
const ONLINE = process.argv.includes("--online");
const ONLY = process.argv.find((a) => a.startsWith("--only="))?.slice(7);

const headers = { "x-kesit-token": TOKEN, "content-type": "application/json" };
let server;
let failures = 0;
let passes = 0;

function check(condition, label, extra = "") {
  if (condition) {
    passes++;
    console.log(`  ✓ ${label}`);
  } else {
    failures++;
    console.log(`  ✗ ${label} ${extra}`);
  }
}

async function api(method, url, body) {
  const response = await fetch(`${BASE}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

function startServer() {
  const env = {
    ...process.env,
    KESIT_DESKTOP: "1",
    KESIT_DATA_DIR: path.join(WORK, "data"),
    KESIT_BIN_DIR: path.join(WORK, "bin"),
    KESIT_DOWNLOADS_DIR: path.join(WORK, "out"),
    KESIT_TOKEN: TOKEN,
    PORT: String(PORT),
    NEXT_TELEMETRY_DISABLED: "1",
  };
  const log = fs.openSync(path.join(WORK, "server.log"), "a");
  server = spawn(process.execPath, [path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "-p", String(PORT), "-H", "127.0.0.1"], {
    cwd: ROOT,
    env,
    stdio: ["ignore", log, log],
    detached: true,
  });
}

async function stopServer() {
  if (!server) return;
  await api("POST", "/api/system", { action: "shutdown" }).catch(() => {});
  process.kill(-server.pid, "SIGTERM");
  await new Promise((r) => server.once("exit", r));
  server = null;
}

async function waitFor(fn, timeout = 600_000, interval = 700) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((r) => setTimeout(r, interval));
  }
}

const tool = (name) => path.join(WORK, "bin", "ffmpeg", name);
const ffmpeg = (...args) => execFileSync(tool("ffmpeg"), ["-hide_banner", "-loglevel", "error", "-y", ...args]);
function probe(file) {
  const out = execFileSync(tool("ffprobe"), ["-v", "error", "-show_entries", "format=duration,format_name:stream=codec_type,codec_name,width,height,codec_tag_string:stream_disposition=attached_pic", "-of", "json", file]);
  const data = JSON.parse(out);
  const video = data.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = data.streams.find((s) => s.codec_type === "audio");
  return { duration: Number(data.format.duration), format: data.format.format_name, video, audio, streams: data.streams };
}
function firstFramePsnr(source, time, output) {
  const log = path.join(WORK, "psnr.log");
  execFileSync(tool("ffmpeg"), ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(time), "-i", source, "-i", output, "-lavfi", `[0:v]trim=end_frame=1,setpts=PTS-STARTPTS,format=yuv420p[a];[1:v]trim=end_frame=1,setpts=PTS-STARTPTS,format=yuv420p[b];[a][b]psnr=stats_file=${log}`, "-f", "null", "-"]);
  const value = fs.readFileSync(log, "utf8").match(/psnr_avg:(\S+)/)?.[1];
  return value === "inf" ? 100 : Number(value);
}

function decodedDuration(file) {
  const out = execFileSync(tool("ffprobe"), ["-v", "error", "-select_streams", "a:0", "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", file]).toString().trim().split("\n");
  const [pts, duration] = out.at(-1).split(",").map(Number);
  return pts + duration;
}

function generateMedia() {
  const dir = path.join(WORK, "media");
  fs.mkdirSync(path.join(dir, "hls"), { recursive: true });
  const source = ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=30", "-f", "lavfi", "-i", "sine=frequency=440:duration=30"];
  const h264 = ["-c:v", "libx264", "-preset", "veryfast", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k"];
  if (!fs.existsSync(path.join(dir, "test.mp4"))) {
    ffmpeg(...source, ...h264, "-shortest", path.join(dir, "test.mp4"));
    ffmpeg(...source, "-map", "0:v", "-map", "1:a", ...h264, "-shortest", "-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod", "-var_stream_map", "v:0,agroup:aud a:0,agroup:aud,default:yes", "-master_pl_name", "master.m3u8", path.join(dir, "hls", "stream_%v.m3u8"));
    ffmpeg("-i", path.join(dir, "test.mp4"), "-c", "copy", path.join(dir, "local.mkv"));
  }
  return dir;
}

function startMediaServer(root) {
  const types = { mp4: "video/mp4", m3u8: "application/vnd.apple.mpegurl", ts: "video/mp2t", mkv: "video/x-matroska" };
  const media = http.createServer((req, res) => {
    const file = path.join(root, path.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
    const { size } = fs.statSync(file);
    const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
    let start = 0;
    let end = size - 1;
    if (range) {
      start = range[1] ? Number(range[1]) : size - Number(range[2]);
      end = range[1] && range[2] ? Math.min(Number(range[2]), end) : end;
    }
    if (start >= size) return res.writeHead(416).end();
    res.writeHead(range ? 206 : 200, {
      "content-type": types[file.split(".").pop()] ?? "application/octet-stream",
      "content-length": end - start + 1,
      "accept-ranges": "bytes",
      ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
  });
  return new Promise((resolve) => media.listen(MEDIA_PORT, "127.0.0.1", () => resolve(media)));
}

const base = { container: "mp4", quality: "best", fps: "source", vcodec: "auto", audioLang: null, audioBitrate: "original", cutMode: "fast", removeAudio: false, normalizeAudio: false, fade: false, aspect: "original", aspectFit: "crop", subtitles: null };

async function runJobs(requests, timeout = 400_000) {
  const created = await api("POST", "/api/jobs", { requests });
  if (created.status !== 201) throw new Error(`create failed: ${JSON.stringify(created.data)}`);
  const ids = created.data.jobs.map((j) => j.id);
  return waitFor(async () => {
    const { data } = await api("GET", "/api/jobs");
    const jobs = ids.map((id) => data.jobs.find((j) => j.id === id));
    return jobs.every((j) => ["completed", "failed", "canceled"].includes(j.status)) ? jobs : null;
  }, timeout);
}

function describe(job) {
  return job.status === "completed" ? "" : `[${job.status} ${job.errorCode} ${job.errorMessage}]\n${job.log.slice(-1500)}`;
}

async function offlineSuite(mediaDir) {
  const src = path.join(mediaDir, "test.mp4");
  const url = `http://127.0.0.1:${MEDIA_PORT}/test.mp4`;

  console.log("\n▶ analyze (direct file)");
  const analyzed = await api("POST", "/api/analyze", { url });
  check(analyzed.status === 200 && analyzed.data.kind === "media", "analysis succeeds", JSON.stringify(analyzed.data));
  const media = analyzed.data.media;
  check(Math.abs(media.duration - 30) < 0.3, `duration detected (${media.duration})`);
  check(media.formats[0].quality === 360, "resolution detected");
  check(media.preview.type === "progressive", `preview type ${media.preview.type}`);
  const ranged = await fetch(`${BASE}${media.preview.url}`, { headers: { ...headers, range: "bytes=100-299" } });
  check(ranged.status === 206 && (await ranged.arrayBuffer()).byteLength === 200, "preview proxy honours ranges");
  const frame = await fetch(`${BASE}/api/media/${media.id}/frame?t=7`, { headers });
  check(frame.status === 200 && frame.headers.get("content-type") === "image/jpeg", "timeline frame extraction");
  const thumb = await fetch(`${BASE}/api/media/${media.id}/thumbnail`, { headers });
  check(thumb.status === 200 && (await thumb.arrayBuffer()).byteLength > 1000, "thumbnail");

  console.log("\n▶ cutting modes");
  const seg = [{ start: 5.5, end: 12.25 }];
  const make = (o, segments = seg) => ({ mediaId: media.id, segments, merge: false, output: { ...base, ...o } });
  let [fast, precise, mkv] = await runJobs([make({}), make({ cutMode: "precise" }), make({ container: "mkv" })]);
  check(fast.status === "completed", "lossless MP4 cut", describe(fast));
  if (fast.outputPath) {
    const p = probe(fast.outputPath);
    // Stream copy can only end on a packet boundary (B-frame reordering adds a few frames).
    check(Math.abs(p.duration - 6.75) < 0.2, `lossless duration ${p.duration}`);
    check(p.video.codec_name === "h264" && fast.log.includes("stream copy"), "video stream copied");
    check(firstFramePsnr(src, 5.5, fast.outputPath) > 50, "edit list starts playback at exactly 5.5 s");
    check(fast.strategy === "direct", `strategy ${fast.strategy}`);
  }
  check(precise.status === "completed", "frame-accurate MP4 cut", describe(precise));
  if (precise.outputPath) {
    const p = probe(precise.outputPath);
    check(Math.abs(p.duration - 6.75) < 0.05, `precise duration ${p.duration}`);
    const good = firstFramePsnr(src, 5.5, precise.outputPath);
    const off = firstFramePsnr(src, 5.4, precise.outputPath);
    check(good > 32 && good > off + 5, `precise first frame matches (PSNR ${good} vs off-by-3-frames ${off})`);
  }
  check(mkv.status === "completed", "lossless MKV cut", describe(mkv));
  if (mkv.outputPath) {
    const p = probe(mkv.outputPath);
    check(Math.abs(p.duration - 8.25) < 0.15, `MKV aligned to keyframe at 4 s (duration ${p.duration})`);
  }

  console.log("\n▶ containers and audio formats");
  const short = [{ start: 3, end: 5 }];
  const variants = [
    ["webm", "vp9", "opus"],
    ["mov", "h264", "aac"],
    ["gif", "gif", null],
    ["mp3", null, "mp3"],
    ["wav", null, "pcm_s16le"],
    ["aac", null, "aac"],
    ["flac", null, "flac"],
    ["m4a", null, "aac"],
  ];
  const jobs = await runJobs(variants.map(([container]) => make({ container, audioBitrate: container === "mp3" ? 192 : "original" }, short)));
  jobs.forEach((job, i) => {
    const [container, video, audio] = variants[i];
    if (job.status !== "completed") return check(false, `${container} export`, describe(job));
    const p = probe(job.outputPath);
    const ok = (video ? p.video?.codec_name === video : !p.video) && (audio ? p.audio?.codec_name === audio : !p.audio) && job.outputPath.endsWith(`.${container}`);
    const duration = container === "aac" ? decodedDuration(job.outputPath) : p.duration;
    check(ok && Math.abs(duration - 2) < 0.15, `${container} export (${p.video?.codec_name ?? "-"}/${p.audio?.codec_name ?? "-"}, ${duration}s)`);
  });

  console.log("\n▶ multiple clips, merge, transforms");
  const two = [{ start: 1, end: 3, name: "Intro" }, { start: 20, end: 23.5 }];
  const separate = await runJobs([make({}, two)]);
  const merged = await api("POST", "/api/jobs", { requests: [{ ...make({ cutMode: "precise" }, two), merge: true }] });
  check(separate.length === 2 && separate.every((j) => j.status === "completed"), "two unmerged clips → two files", separate.map(describe).join(""));
  check(separate[0].outputName.includes("Intro") && Math.abs(probe(separate[1].outputPath).duration - 3.5) < 0.2, `clip names and lengths (${separate[0].outputName})`);
  const mergedJob = await waitFor(async () => (await api("GET", "/api/jobs")).data.jobs.find((j) => j.id === merged.data.jobs[0].id && ["completed", "failed"].includes(j.status)));
  check(mergedJob.status === "completed" && Math.abs(probe(mergedJob.outputPath).duration - 5.5) < 0.15, "merged clips (precise)", describe(mergedJob));
  const [mergedFast, mergedMp3] = await runJobs([{ ...make({}, two), merge: true }, { ...make({ container: "mp3" }, two), merge: true }]);
  check(mergedFast.status === "completed" && Math.abs(probe(mergedFast.outputPath).duration - 5.5) < 2.2, `merged clips (lossless)`, describe(mergedFast));
  check(mergedMp3.status === "completed" && Math.abs(probe(mergedMp3.outputPath).duration - 5.5) < 0.2, "merged audio", describe(mergedMp3));
  const [vertical, blurred, small, full, fx] = await runJobs([
    make({ aspect: "9:16" }, short),
    make({ aspect: "1:1", aspectFit: "blur" }, short),
    make({ quality: 240 }, short),
    { mediaId: media.id, segments: null, merge: false, output: { ...base } },
    make({ fade: true, normalizeAudio: true, removeAudio: false, vcodec: "h265" }, short),
  ]);
  check(vertical.status === "completed" && probe(vertical.outputPath).video.width === 202 && probe(vertical.outputPath).video.height === 360, "9:16 vertical crop", describe(vertical));
  check(blurred.status === "completed" && probe(blurred.outputPath).video.width === probe(blurred.outputPath).video.height, "1:1 blurred background", describe(blurred));
  check(small.status === "completed" && probe(small.outputPath).video.height === 240, "downscale to 240p", describe(small));
  check(full.status === "completed" && Math.abs(probe(full.outputPath).duration - 30) < 0.2 && full.strategy === "full", "full video download", describe(full));
  check(fx.status === "completed" && probe(fx.outputPath).video.codec_name === "hevc", "fade + loudness + H.265", describe(fx));

  console.log("\n▶ HLS with separate audio rendition");
  const hls = await api("POST", "/api/analyze", { url: `http://127.0.0.1:${MEDIA_PORT}/hls/master.m3u8` });
  check(hls.status === 200, "HLS analysis", JSON.stringify(hls.data).slice(0, 500));
  if (hls.status === 200) {
    const m = hls.data.media;
    check(m.preview.type === "hls" && Math.abs(m.duration - 30) < 0.5, `HLS preview, duration ${m.duration}`);
    const playlist = await (await fetch(`${BASE}${m.preview.url}`, { headers })).text();
    check(playlist.startsWith("#EXTM3U") && !playlist.includes("127.0.0.1:3998"), "playlist rewritten through proxy");
    const [a, b] = await runJobs([
      { mediaId: m.id, segments: [{ start: 9, end: 15 }], merge: false, output: { ...base } },
      { mediaId: m.id, segments: [{ start: 9, end: 15 }], merge: false, output: { ...base, cutMode: "precise", container: "mkv" } },
    ]);
    for (const [job, label] of [[a, "lossless"], [b, "precise"]]) {
      const p = job.outputPath && probe(job.outputPath);
      check(job.status === "completed" && p.video && p.audio && Math.abs(p.duration - 6) < 0.3, `HLS ${label} clip (${p?.duration})`, describe(job));
    }
    check(a.log.includes("Partial download"), "only needed segments fetched", a.log);
  }

  console.log("\n▶ local files (drag & drop)");
  const local = await api("POST", "/api/local", { path: path.join(mediaDir, "local.mkv") });
  check(local.status === 200 && local.data.sourceType === "local", "open local MKV", JSON.stringify(local.data).slice(0, 300));
  const generated = await api("POST", `/api/media/${local.data.id}/preview`);
  const previewRange = await fetch(`${BASE}${generated.data.url}`, { headers: { ...headers, range: "bytes=0-99" } });
  check(previewRange.status === 206, "preview generated for unsupported container");
  const [localClip] = await runJobs([{ mediaId: local.data.id, segments: [{ start: 2, end: 6 }], merge: false, output: { ...base, cutMode: "precise" } }]);
  check(localClip.status === "completed" && Math.abs(probe(localClip.outputPath).duration - 4) < 0.1, "trim local file", describe(localClip));
  const upload = await fetch(`${BASE}/api/local/upload?name=up%C4%B1.mp4`, { method: "POST", headers: { cookie: `kesit_token=${TOKEN}` }, body: fs.readFileSync(src) });
  check(upload.status === 200, "streaming upload");

  console.log("\n▶ cancel, retry, errors, settings, security");
  const long = await api("POST", "/api/jobs", { requests: [{ mediaId: media.id, segments: null, merge: false, output: { ...base, container: "webm", vcodec: "av1" } }] });
  const longId = long.data.jobs[0].id;
  await waitFor(async () => (await api("GET", "/api/jobs")).data.jobs.find((j) => j.id === longId && j.stage === "processing"), 120_000, 200);
  const canceled = await api("POST", `/api/jobs/${longId}`, { action: "cancel" });
  check(canceled.data.job?.status === "canceled", "cancel running job", JSON.stringify(canceled.data).slice(0, 400));
  await new Promise((r) => setTimeout(r, 500));
  // "[f]fmpeg" keeps pgrep from matching its own shell.
  const stray = execFileSync("bash", ["-c", `pgrep -fa "${WORK}/bin/ffmpeg/[f]fmpeg" || true`]).toString().trim();
  check(!stray, "ffmpeg processes are gone after cancel", stray);
  await api("PUT", "/api/settings", { output: { ...base } });
  const retried = await api("POST", `/api/jobs/${longId}`, { action: "retry" });
  check(["queued", "running"].includes(retried.data.job?.status), "retry re-queues");
  await api("POST", `/api/jobs/${longId}`, { action: "cancel" });
  const removed = await api("DELETE", `/api/jobs/${longId}?file=1`);
  check(removed.status === 200, "remove job");
  const bad = await api("POST", "/api/analyze", { url: "notaurl" });
  check(bad.status === 400 && bad.data.error.code === "INVALID_URL", "invalid URL rejected");
  const missing = await api("POST", "/api/analyze", { url: `http://127.0.0.1:${MEDIA_PORT}/missing.mp4` });
  check(missing.data.error?.code === "UNAVAILABLE", `missing video → ${missing.data.error?.code}`);
  const settings = await api("PUT", "/api/settings", { language: "en", concurrency: 9, theme: "neon" });
  check(settings.data.language === "en" && settings.data.concurrency === 6 && settings.data.theme === "dark", "settings validated");
  await api("PUT", "/api/settings", { language: "tr", concurrency: 2 });
  const noToken = await fetch(`${BASE}/api/jobs`);
  check(noToken.status === 403, "requests without the app token are refused");
  // fetch() ignores a custom Host header, so use http.request to simulate DNS rebinding.
  const rebinding = await new Promise((resolve) =>
    http.get({ host: "127.0.0.1", port: PORT, path: "/api/jobs", headers: { host: "evil.example", "x-kesit-token": TOKEN } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }),
  );
  check(rebinding === 403, `foreign Host header refused (${rebinding})`);
  const events = await fetch(`${BASE}/api/events`, { headers, signal: AbortSignal.timeout(3000) });
  const reader = events.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  check(first.includes('"snapshot"'), "server-sent events stream");
  await reader.cancel();
  const report = await api("GET", "/api/system/diagnostics");
  check(typeof report.data === "string" && report.data.includes("ffmpeg: ready"), "diagnostics report");

  console.log("\n▶ persistence across restart");
  const before = (await api("GET", "/api/jobs")).data.jobs.length;
  await stopServer();
  startServer();
  await waitFor(async () => (await api("GET", "/api/health")).data.ok, 60_000);
  const after = (await api("GET", "/api/jobs")).data.jobs.length;
  check(before === after && after > 10, `history restored (${after}/${before})`);
  check((await api("GET", "/api/settings")).data.language === "tr", "settings restored");
}

async function onlineSuite() {
  const platforms = [
    ["X / Twitter", "https://x.com/SpaceX/status/1732824684683784516", 10, 16],
    ["TikTok", "https://www.tiktok.com/@scout2015/video/6718335390845095173", 1, 5],
    ["Instagram", "https://www.instagram.com/p/aye83DjauH/", 2, 6],
    ["TED (HLS)", "https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity", 300, 308],
    ["Dailymotion", "https://www.dailymotion.com/video/x7tgad0", 10, 18],
    ["SoundCloud", "https://soundcloud.com/forss/flickermood", 30, 40, "mp3"],
    ["Streamable", "https://streamable.com/moo", 2, 6],
    ["Internet Archive", "https://archive.org/details/BigBuckBunny_124", 100, 106],
    ["YouTube", "https://www.youtube.com/watch?v=jNQXAC9IVRw", 2, 8],
  ];
  for (const [name, url, start, end, container = "mp4"] of platforms) {
    if (ONLY && !name.toLowerCase().includes(ONLY.toLowerCase())) continue;
    console.log(`\n▶ ${name}`);
    const t = Date.now();
    const analyzed = await api("POST", "/api/analyze", { url });
    if (analyzed.status !== 200) {
      console.log(`  - unavailable from this network: ${analyzed.data.error?.code} ${analyzed.data.error?.message.slice(0, 120)}`);
      continue;
    }
    const m = analyzed.data.media;
    console.log(`  analyzed in ${Date.now() - t} ms: ${m.title.slice(0, 60)} | ${m.duration}s | ${[...new Set(m.formats.map((f) => f.quality).filter(Boolean))].join(",")} | preview ${m.preview.type}`);
    if (m.preview.type !== "none") {
      const res = await fetch(`${BASE}${m.preview.url}`, { headers: { ...headers, range: "bytes=0-1023" } });
      check(res.ok, `${name} preview stream (${res.status})`);
      await res.body?.cancel();
    }
    const frame = m.formats.some((f) => f.hasVideo) ? await fetch(`${BASE}/api/media/${m.id}/frame?t=${start}`, { headers }) : null;
    if (frame) check(frame.ok, `${name} timeline frame`);
    const [job] = await runJobs([{ mediaId: m.id, segments: [{ start, end }], merge: false, output: { ...base, container } }]);
    if (job.status === "completed") {
      const p = probe(job.outputPath);
      check(Math.abs(p.duration - (end - start)) < 1.5, `${name} clip ${p.duration.toFixed(2)}s via ${job.strategy}, fetched ${job.downloadedBytes} of ~${job.sourceBytes} bytes, ${p.video?.codec_name ?? "-"}/${p.audio?.codec_name ?? "-"}`);
    } else check(false, `${name} clip`, describe(job));
  }
}

async function main() {
  fs.mkdirSync(WORK, { recursive: true });
  fs.rmSync(path.join(WORK, "data"), { recursive: true, force: true });
  fs.rmSync(path.join(WORK, "out"), { recursive: true, force: true });
  startServer();
  let media;
  try {
    await waitFor(async () => (await api("GET", "/api/health")).data.ok, 60_000);
    console.log("▶ installing dependencies (yt-dlp, FFmpeg, Deno)");
    const status = await waitFor(async () => {
      const { data } = await api("GET", "/api/system");
      const errors = Object.entries(data.deps).filter(([, d]) => d.state === "error");
      if (errors.length) throw new Error(JSON.stringify(errors));
      return data.ready && Object.values(data.deps).every((d) => d.state === "ready") ? data : null;
    }, 900_000, 2000);
    for (const [name, dep] of Object.entries(status.deps)) check(dep.state === "ready" && dep.source === "managed", `${name} ${dep.version} (${dep.source})`);
    const mediaDir = generateMedia();
    media = await startMediaServer(mediaDir);
    if (!process.argv.includes("--skip-offline")) await offlineSuite(mediaDir);
    if (ONLINE) await onlineSuite();
  } finally {
    await stopServer();
    media?.close();
  }
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exitCode = failures ? 1 : 0;
}

await main();
