import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { AppError } from "../shared/errors";
import { qualityOf } from "../shared/formats";
import { parseSubtitle } from "../shared/subtitles";
import type { AnalyzeResult, Cue, MediaInfo, PreviewSource, SourceFormat } from "../shared/types";
import { dependencies } from "./binaries";
import { ensureDir, TEMP_DIR } from "./env";
import { hlsInputOptions, probe, runFfmpeg, type Probe } from "./ffmpeg";
import {
  audioTracks,
  bestThumbnail,
  chapters,
  choosePreview,
  normalizeFormat,
  subtitleTracks,
  type RawFormat,
  type RawInfo,
} from "./normalize";
import { assertSafeUrl } from "./security";
import { getSettings } from "./settings";
import {
  configureUpstream,
  createStream,
  hasStream,
  internalStreamUrl,
  registerChild,
  rootFile,
  setMaster,
  upstreamFetch,
} from "./stream-proxy";
import { extractInfo, ytdlpSubtitles } from "./ytdlp";

export interface MediaRecord {
  info: MediaInfo;
  raw: RawInfo | null;
  rawFormats: Map<string, RawFormat>;
  infoFile: string | null;
  extractedAt: number;
  streams: Map<string, string>;
  previewFile: string | null;
  frames: Map<string, Promise<string>>;
  cues: Map<string, Cue[]>;
  probe: Probe | null;
}

interface Store {
  records: Map<string, MediaRecord>;
  byUrl: Map<string, string>;
}
const g = globalThis as typeof globalThis & { __kesitMedia?: Store };
const store = (g.__kesitMedia ??= { records: new Map(), byUrl: new Map() });

const newId = () => crypto.randomBytes(8).toString("hex");

function remember(record: MediaRecord) {
  store.records.set(record.info.id, record);
  store.byUrl.set(record.info.url, record.info.id);
  if (store.records.size > 60) {
    const oldest = [...store.records.keys()][0];
    store.records.delete(oldest);
  }
}

export function getRecord(id: string): MediaRecord {
  const record = store.records.get(id);
  if (!record) throw new AppError("NOT_FOUND", "This video is no longer loaded. Please analyze it again.");
  return record;
}

const SKIP_COOKIE_ATTRIBUTES = new Set(["domain", "path", "expires", "secure", "httponly", "max-age", "samesite"]);

export function cookieHeader(cookies: string | null | undefined): string | null {
  const pairs = (cookies ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.includes("=") && !SKIP_COOKIE_ATTRIBUTES.has(p.split("=")[0].toLowerCase()))
    // yt-dlp quotes values with special characters; some CDNs (TikTok) reject the quotes.
    .map((p) => p.replace(/="(.*)"$/, "=$1"));
  return pairs.length ? pairs.join("; ") : null;
}

function requestHeaders(format: RawFormat, info: RawInfo | null): Record<string, string> {
  const headers: Record<string, string> = { ...(info?.http_headers ?? {}), ...(format.http_headers ?? {}) };
  headers.Accept = "*/*";
  const cookie = cookieHeader(format.cookies ?? info?.cookies);
  if (cookie) headers.Cookie = cookie;
  return headers;
}

/** Proxy stream for a source format. `fresh` gives an isolated byte counter (used by jobs). */
export function streamFor(record: MediaRecord, format: SourceFormat, fresh = false): string {
  const existing = record.streams.get(format.id);
  if (!fresh && existing && hasStream(existing)) return existing;
  const raw = record.rawFormats.get(format.id);
  if (!raw?.url) throw new AppError("NO_FORMATS", "The selected format is not available");
  const id = createStream({ url: raw.url, headers: requestHeaders(raw, record.raw), hls: format.protocol.startsWith("m3u8") });
  if (!fresh) record.streams.set(format.id, id);
  return id;
}

const publicUrl = (streamId: string) => `/api/stream/${streamId}/${rootFile(streamId)}`;

function buildPreview(record: MediaRecord): PreviewSource {
  const choice = choosePreview(record.info.formats, record.rawFormats);
  switch (choice.type) {
    case "progressive":
      return { type: "progressive", url: publicUrl(streamFor(record, choice.video)) };
    case "hls":
      return { type: "hls", url: publicUrl(streamFor(record, choice.video)) };
    case "hls-master": {
      const raw = record.rawFormats.get(choice.video.id)!;
      const id = createStream({ url: choice.manifestUrl, headers: requestHeaders(raw, record.raw), hls: true });
      return { type: "hls", url: publicUrl(id) };
    }
    case "dual":
      return {
        type: "dual",
        url: publicUrl(streamFor(record, choice.video)),
        audioUrl: publicUrl(streamFor(record, choice.audio)),
      };
    case "hls-synth": {
      const video = record.rawFormats.get(choice.video.id)!;
      const audio = record.rawFormats.get(choice.audio.id)!;
      const id = createStream({ url: video.url!, headers: requestHeaders(video, record.raw), hls: true });
      const videoKey = registerChild(id, video.url!, "playlist");
      const audioKey = registerChild(id, audio.url!, "playlist");
      const bandwidth = Math.round((choice.video.tbr ?? 2000) * 1000);
      setMaster(
        id,
        `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="audio",DEFAULT=YES,AUTOSELECT=YES,URI="${audioKey}"\n` +
          `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},AUDIO="audio"\n${videoKey}\n`,
      );
      return { type: "hls", url: `/api/stream/${id}/root.m3u8` };
    }
    case "audio": {
      const hls = choice.audio.protocol.startsWith("m3u8");
      return { type: "audio", url: publicUrl(streamFor(record, choice.audio)), hls };
    }
    default:
      return { type: "none" };
  }
}

/** Fills duration/dimensions that some extractors do not report. */
async function fillMissingMetadata(record: MediaRecord, signal?: AbortSignal) {
  const { info } = record;
  if (info.isLive) return;
  const video = info.formats.filter((f) => f.hasVideo).sort((a, b) => (b.tbr ?? 0) - (a.tbr ?? 0))[0];
  const needsDimensions = !!video && !info.formats.some((f) => f.quality);
  if (info.duration && !needsDimensions) return;
  const target = video ?? info.formats[0];
  try {
    const hls = target.protocol.startsWith("m3u8");
    const result = await probe(await internalStreamUrl(streamFor(record, target)), { hls, signal });
    info.duration ??= result.duration;
    if (result.video) {
      for (const f of info.formats) {
        if (f.hasVideo && !f.quality && (f === target || !f.width)) {
          f.width = result.video.width;
          f.height = result.video.height;
          f.quality = qualityOf(f.width, f.height);
          f.vcodec ??= result.video.codec;
        }
      }
    }
  } catch {
    // Metadata stays unknown; the pipeline probes again before processing.
  }
}

export async function analyzeUrl(input: string, signal?: AbortSignal): Promise<AnalyzeResult> {
  const url = await assertSafeUrl(input);
  configureUpstream(await getSettings());
  const raw = await extractInfo(url, signal);
  if (raw._type === "playlist" && raw.entries) {
    const entries = raw.entries
      .map((e) => ({
        url: e.url ?? e.webpage_url ?? "",
        title: e.title ?? e.id ?? e.url ?? "",
        duration: e.duration ?? null,
        thumbnail: e.thumbnails?.at(-1)?.url ?? e.thumbnail ?? null,
      }))
      .filter((e) => /^https?:/.test(e.url))
      .slice(0, 500);
    if (!entries.length) throw new AppError("UNAVAILABLE", "No videos found at this link");
    return {
      kind: "playlist",
      playlist: { title: raw.title ?? url, url, extractor: raw.extractor_key ?? "playlist", entries },
    };
  }

  const list = raw.formats?.length ? raw.formats : [raw];
  const formats = list.map(normalizeFormat).filter((f): f is SourceFormat => f !== null);
  if (!formats.length) {
    if (raw._has_drm || list.some((f) => f.has_drm === true)) {
      throw new AppError("DRM", "This content is DRM protected and cannot be downloaded");
    }
    throw new AppError("NO_FORMATS", "No downloadable video or audio was found at this link");
  }
  const id = newId();
  const infoDir = ensureDir(path.join(/*turbopackIgnore: true*/ TEMP_DIR, "info"));
  const infoFile = path.join(/*turbopackIgnore: true*/ infoDir, `${id}.json`);
  await fsp.writeFile(/*turbopackIgnore: true*/ infoFile, JSON.stringify(raw));
  const record: MediaRecord = {
    info: {
      id,
      sourceType: "url",
      url: raw.webpage_url ?? url,
      extractor: raw.extractor_key ?? raw.extractor ?? "Generic",
      title: raw.title ?? raw.id ?? "video",
      uploader: raw.uploader ?? raw.channel ?? null,
      duration: raw.duration ?? null,
      thumbnail: bestThumbnail(raw) ? `/api/media/${id}/thumbnail` : null,
      isLive: raw.is_live === true || raw.live_status === "is_live",
      formats,
      subtitles: subtitleTracks(raw),
      chapters: chapters(raw),
      audioTracks: audioTracks(formats),
      preview: { type: "none" },
      fileSize: null,
    },
    raw,
    rawFormats: new Map(list.map((f, i) => [f.format_id ?? String(i), f])),
    infoFile,
    extractedAt: Date.now(),
    streams: new Map(),
    previewFile: null,
    frames: new Map(),
    cues: new Map(),
    probe: null,
  };
  await fillMissingMetadata(record, signal);
  record.info.preview = buildPreview(record);
  if (!record.info.thumbnail && record.info.formats.some((f) => f.hasVideo)) record.info.thumbnail = `/api/media/${id}/thumbnail`;
  remember(record);
  return { kind: "media", media: record.info };
}

/** Returns a record with non-expired stream URLs for a job. */
export async function recordForUrl(url: string, signal?: AbortSignal): Promise<MediaRecord> {
  const id = store.byUrl.get(url);
  const cached = id ? store.records.get(id) : undefined;
  if (cached && Date.now() - cached.extractedAt < 30 * 60_000 && cached.infoFile && fs.existsSync(/*turbopackIgnore: true*/ cached.infoFile)) return cached;
  const result = await analyzeUrl(url, signal);
  if (result.kind === "playlist") throw new AppError("INVALID_INPUT", "This link is a playlist, not a single video");
  return getRecord(result.media.id);
}

const PLAYABLE_VIDEO = ["h264", "vp8", "vp9", "av1"];
const PLAYABLE_AUDIO = ["aac", "mp3", "opus", "vorbis", "flac", "pcm_s16le", "pcm_s24le"];

export async function openLocalFile(filePath: string, displayName?: string): Promise<MediaRecord> {
  await dependencies.ensure("ffmpeg");
  const resolved = path.resolve(/*turbopackIgnore: true*/ filePath);
  const stat = await fsp.stat(/*turbopackIgnore: true*/ resolved).catch(() => null);
  if (!stat?.isFile()) throw new AppError("NOT_FOUND", "File not found");
  const result = await probe(resolved);
  if (!result.video && !result.audio.length) throw new AppError("MEDIA", "This file does not contain video or audio");
  const name = displayName ?? path.basename(resolved);
  const ext = path.extname(name).slice(1).toLowerCase();
  const formats: SourceFormat[] = [];
  const base = { ext, protocol: "file", tbr: null, vbr: null, abr: null, filesize: null, note: null, hdr: false };
  if (result.video) {
    formats.push({
      ...base,
      id: "v",
      hasVideo: true,
      hasAudio: false,
      vcodec: result.video.codec,
      acodec: null,
      width: result.video.width,
      height: result.video.height,
      quality: qualityOf(result.video.width, result.video.height),
      fps: result.video.fps,
      tbr: result.duration ? (stat.size * 8) / result.duration / 1000 : null,
      hdr: result.video.hdr,
      language: null,
      languagePreference: 0,
    });
  }
  result.audio.forEach((audio, i) => {
    formats.push({
      ...base,
      id: `a${i}`,
      hasVideo: false,
      hasAudio: true,
      vcodec: null,
      acodec: audio.codec,
      width: null,
      height: null,
      quality: null,
      fps: null,
      language: result.audio.length > 1 ? (audio.language ?? `track${i + 1}`) : audio.language,
      languagePreference: i === 0 ? 1 : 0,
    });
  });
  const id = newId();
  const audioOk = !result.audio.length || PLAYABLE_AUDIO.includes(result.audio[0].codec);
  let preview: PreviewSource = { type: "none" };
  if (result.video && ["mp4", "m4v", "mov", "webm"].includes(ext) && PLAYABLE_VIDEO.includes(result.video.codec) && audioOk) {
    preview = { type: "progressive", url: `/api/media/${id}/file` };
  } else if (!result.video && ["mp3", "m4a", "wav", "flac", "ogg", "aac", "opus"].includes(ext) && audioOk) {
    preview = { type: "audio", url: `/api/media/${id}/file`, hls: false };
  }
  const record: MediaRecord = {
    info: {
      id,
      sourceType: "local",
      url: resolved,
      extractor: "local",
      title: name.replace(/\.[^.]+$/, ""),
      uploader: null,
      duration: result.duration,
      thumbnail: result.video ? `/api/media/${id}/thumbnail` : null,
      isLive: false,
      formats,
      subtitles: [],
      chapters: [],
      audioTracks: audioTracks(formats),
      preview,
      fileSize: stat.size,
    },
    raw: null,
    rawFormats: new Map(),
    infoFile: null,
    extractedAt: Date.now(),
    streams: new Map(),
    previewFile: null,
    frames: new Map(),
    cues: new Map(),
    probe: result,
  };
  remember(record);
  return record;
}

/** Reuses an already opened local file record (for queued jobs). */
export async function localRecord(filePath: string): Promise<MediaRecord> {
  const id = store.byUrl.get(filePath);
  const cached = id ? store.records.get(id) : undefined;
  return cached ?? openLocalFile(filePath);
}

/** Best input for small preview frames: the lowest resolution stream that seeks well. */
async function frameInput(record: MediaRecord): Promise<{ url: string; options: string[] }> {
  if (record.info.sourceType === "local") return { url: record.info.url, options: [] };
  const videos = record.info.formats
    .filter((f) => f.hasVideo)
    .sort((a, b) => {
      const rank = (f: SourceFormat) => (f.protocol.startsWith("http") ? 0 : 1) * 100000 + Math.abs((f.quality ?? 1000) - 240);
      return rank(a) - rank(b);
    });
  if (!videos.length) throw new AppError("NOT_FOUND", "No video stream");
  const hls = videos[0].protocol.startsWith("m3u8");
  return { url: await internalStreamUrl(streamFor(record, videos[0])), options: hls ? await hlsInputOptions() : [] };
}

let active = 0;
const waiting: Array<() => void> = [];
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (active >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await task();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

export function frameAt(record: MediaRecord, time: number, width = 160): Promise<string> {
  const duration = record.info.duration;
  const t = Math.max(0, duration ? Math.min(time, Math.max(0, duration - 0.5)) : time);
  const key = `${t.toFixed(2)}-${width}`;
  let pending = record.frames.get(key);
  if (!pending) {
    pending = limited(async () => {
      const directory = ensureDir(path.join(/*turbopackIgnore: true*/ TEMP_DIR, "frames", record.info.id));
      const output = path.join(/*turbopackIgnore: true*/ directory, `${key}.jpg`);
      const input = await frameInput(record);
      await runFfmpeg(["-ss", t.toFixed(3), ...input.options, "-i", input.url, "-frames:v", "1", "-an", "-vf", `scale=${width}:-2`, "-q:v", "5", output]);
      if (!fs.existsSync(/*turbopackIgnore: true*/ output)) throw new AppError("MEDIA", "No frame at this position");
      return output;
    });
    record.frames.set(key, pending);
    pending.catch(() => record.frames.delete(key));
  }
  return pending;
}

export async function thumbnailResponse(record: MediaRecord): Promise<Response> {
  const source = record.raw ? bestThumbnail(record.raw) : null;
  if (source) {
    const response = await upstreamFetch(source, requestHeaders({}, record.raw), AbortSignal.timeout(20_000)).catch(() => null);
    const type = response?.headers.get("content-type") ?? "";
    if (response?.ok && type.startsWith("image/")) {
      return new Response(response.body, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=3600" } });
    }
  }
  const file = await frameAt(record, (record.info.duration ?? 2) * 0.1, 480);
  return new Response(await fsp.readFile(/*turbopackIgnore: true*/ file), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" } });
}

/** Small JPEG data URL stored with jobs so history keeps thumbnails after links expire. */
export async function thumbnailDataUrl(record: MediaRecord): Promise<string | null> {
  if (!record.info.thumbnail) return null;
  try {
    const directory = ensureDir(path.join(/*turbopackIgnore: true*/ TEMP_DIR, "thumbs"));
    const response = await thumbnailResponse(record);
    const source = path.join(/*turbopackIgnore: true*/ directory, `${record.info.id}.img`);
    const output = path.join(/*turbopackIgnore: true*/ directory, `${record.info.id}.jpg`);
    await fsp.writeFile(/*turbopackIgnore: true*/ source, Buffer.from(await response.arrayBuffer()));
    await runFfmpeg(["-i", source, "-frames:v", "1", "-vf", "scale=240:-2", "-q:v", "6", output]);
    const data = await fsp.readFile(/*turbopackIgnore: true*/ output);
    return `data:image/jpeg;base64,${data.toString("base64")}`;
  } catch {
    return null;
  }
}

export async function waveformImage(record: MediaRecord): Promise<string> {
  if ((record.info.duration ?? 0) > 3600) throw new AppError("INVALID_INPUT", "Waveform is only drawn for audio up to 1 hour");
  const directory = ensureDir(path.join(/*turbopackIgnore: true*/ TEMP_DIR, "frames", record.info.id));
  const output = path.join(/*turbopackIgnore: true*/ directory, "waveform.png");
  if (fs.existsSync(/*turbopackIgnore: true*/ output)) return output;
  let input = record.info.url;
  let options: string[] = [];
  if (record.info.sourceType === "url") {
    const audio = record.info.formats.filter((f) => f.hasAudio).sort((a, b) => (a.tbr ?? 1e9) - (b.tbr ?? 1e9))[0];
    if (!audio) throw new AppError("NO_AUDIO", "No audio stream");
    options = audio.protocol.startsWith("m3u8") ? await hlsInputOptions() : [];
    input = await internalStreamUrl(streamFor(record, audio));
  }
  await limited(() =>
    runFfmpeg([...options, "-i", input, "-filter_complex", "[0:a:0]aformat=channel_layouts=mono,showwavespic=s=1600x120:colors=0x8b6dff", "-frames:v", "1", output]),
  );
  return output;
}

export async function cuesFor(record: MediaRecord, lang: string, auto: boolean): Promise<Cue[]> {
  const key = `${auto ? "auto" : "sub"}-${lang}`;
  const cached = record.cues.get(key);
  if (cached) return cached;
  if (!record.infoFile) throw new AppError("UNAVAILABLE", "Subtitles are only available for online videos");
  const directory = path.join(/*turbopackIgnore: true*/ TEMP_DIR, "subs", record.info.id, key.replace(/[^\w.-]/g, "_"));
  const file = await ytdlpSubtitles(record.infoFile, lang, auto, directory);
  const ext = path.extname(file).slice(1).toLowerCase();
  const cues = parseSubtitle(await fsp.readFile(/*turbopackIgnore: true*/ file, "utf8"), ext);
  if (!cues.length) throw new AppError("UNAVAILABLE", "The subtitle track is empty");
  record.cues.set(key, cues);
  return cues;
}

/** Converts sources the browser cannot play into a small H.264 preview. */
export async function generatePreview(record: MediaRecord, signal?: AbortSignal): Promise<string> {
  if (record.previewFile && fs.existsSync(/*turbopackIgnore: true*/ record.previewFile)) return record.previewFile;
  const directory = ensureDir(path.join(/*turbopackIgnore: true*/ TEMP_DIR, "preview"));
  const output = path.join(/*turbopackIgnore: true*/ directory, `${record.info.id}.mp4`);
  const inputs: string[] = [];
  let videoCodec: string | null = null;
  let audioCodec: string | null = null;
  const maps: string[] = [];
  if (record.info.sourceType === "local") {
    inputs.push("-i", record.info.url);
    videoCodec = record.probe?.video?.codec ?? null;
    audioCodec = record.probe?.audio[0]?.codec ?? null;
    maps.push("-map", "0:v:0?", "-map", "0:a:0?");
  } else {
    const videos = record.info.formats.filter((f) => f.hasVideo).sort((a, b) => Math.abs((a.quality ?? 999) - 360) - Math.abs((b.quality ?? 999) - 360));
    const video = videos[0];
    const audio = video?.hasAudio ? video : record.info.formats.find((f) => f.hasAudio);
    let index = 0;
    for (const format of [...new Set([video, audio].filter(Boolean) as SourceFormat[])]) {
      const hls = format.protocol.startsWith("m3u8");
      inputs.push(...(hls ? await hlsInputOptions() : []), "-i", await internalStreamUrl(streamFor(record, format)));
      if (format === video) maps.push("-map", `${index}:v:0`);
      if (format === audio) maps.push("-map", `${index}:a:0?`);
      index++;
    }
  }
  const copy = videoCodec === "h264" && (!audioCodec || audioCodec === "aac" || audioCodec === "mp3");
  const codecs = copy
    ? ["-c", "copy"]
    : ["-vf", "scale=-2:'min(360,ih)'", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-ac", "2"];
  await runFfmpeg([...inputs, ...maps, ...codecs, "-sn", "-dn", "-movflags", "+faststart", output], { signal });
  record.previewFile = output;
  return output;
}
