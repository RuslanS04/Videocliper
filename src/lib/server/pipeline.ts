import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { AppError, toAppError } from "../shared/errors";
import { renderFileName } from "../shared/filename";
import { estimateSize, selectFormats, videoReencodeReasons, type Selection } from "../shared/formats";
import { cuesInRange, toSrt } from "../shared/subtitles";
import { formatBytes, formatTime } from "../shared/time";
import {
  DEFAULT_OUTPUT,
  isAudioContainer,
  type Cue,
  type JobView,
  type OutputOptions,
  type Segment,
  type Settings,
  type SourceFormat,
} from "../shared/types";
import { dependencies } from "./binaries";
import { ensureDir } from "./env";
import { detectHardwareEncoders, hlsInputOptions, keyframeBefore, probe, runFfmpeg, type Probe } from "./ffmpeg";
import { buildFfmpegArgs, MUXER, planOutput, type FfmpegInput } from "./ffmpeg-plan";
import { cuesFor, localRecord, recordForUrl, streamFor, thumbnailDataUrl, thumbnailResponse, type MediaRecord } from "./media";
import { getSettings } from "./settings";
import { configureUpstream, internalStreamUrl, streamBytes } from "./stream-proxy";
import { ytdlpDownload } from "./ytdlp";

export interface JobSpec {
  sourceType: "url" | "local";
  sourceUrl: string;
  title: string;
  segments: Segment[] | null;
  merge: boolean;
  output: OutputOptions;
}

export interface JobContext {
  signal: AbortSignal;
  /** Private working directory, removed after the job. */
  dir: string;
  update(patch: Partial<JobView>): void;
  log(line: string): void;
}

export interface JobResult {
  outputPath: string;
  outputName: string;
  outputSize: number;
}

interface InputRef {
  url: string;
  hls: boolean;
  /** Audio stream index for local files with several tracks. */
  audioIndex?: number;
}

interface Sources {
  video: InputRef | null;
  audio: InputRef | null;
}

interface RenderResult {
  file: string;
  /** Source time of the first frame (earlier than requested for keyframe-aligned lossless cuts). */
  start: number;
  duration: number | null;
}

export function normalizeSegments(segments: Segment[], duration: number | null): Segment[] {
  return segments.map((s) => {
    const start = Math.max(0, Number(s.start) || 0);
    let end = Number(s.end);
    if (duration) end = Math.min(end, duration);
    if (!Number.isFinite(end) || end - start < 0.05 || (duration && start >= duration)) {
      throw new AppError("INVALID_INPUT", `Invalid time range ${formatTime(start, { ms: true })} – ${formatTime(end || 0, { ms: true })}`);
    }
    return { start, end, name: s.name?.slice(0, 80) };
  });
}

const DIRECT_PROTOCOLS = new Set(["https", "http", "m3u8", "m3u8_native"]);

async function renderPart(params: {
  sources: Sources;
  seek: Segment | null;
  /** Source time range this part represents (also set when the input is already trimmed). */
  window: Segment | null;
  expected: number | null;
  options: OutputOptions;
  muxer: string;
  settings: Settings;
  ctx: JobContext;
  outFile: string;
  cues: Cue[] | null;
  metadata?: Record<string, string>;
  onProgress: (fraction: number) => void;
}): Promise<RenderResult> {
  const { sources, seek, options, settings, ctx, cues } = params;
  const audioOnly = isAudioContainer(options.container);
  const video = audioOnly ? null : sources.video;
  const audio = sources.audio;
  const shared = !!video && !!audio && video.url === audio.url;

  const probes = new Map<string, Probe>();
  for (const ref of [video, audio]) {
    if (ref && !probes.has(ref.url)) probes.set(ref.url, await probe(ref.url, { hls: ref.hls, signal: ctx.signal }));
  }
  const videoProbe = video ? probes.get(video.url)! : null;
  const audioProbe = audio ? probes.get(audio.url)! : null;
  let audioStream = audio?.audioIndex ?? 0;
  if (audioProbe && audio?.audioIndex === undefined && options.audioLang) {
    const found = audioProbe.audio.findIndex((a) => a.language?.startsWith(options.audioLang!.slice(0, 2)));
    if (found >= 0) audioStream = found;
  }
  const audioInfo = audioProbe?.audio[audioStream] ?? null;
  if (audioOnly && !audioInfo) throw new AppError("NO_AUDIO", "This source has no audio track");
  if (!videoProbe?.video && !audioInfo) throw new AppError("MEDIA", "No usable streams found");

  const sourceDuration = videoProbe?.duration ?? audioProbe?.duration ?? null;
  const length = seek ? seek.end - seek.start : (params.expected ?? sourceDuration);

  const useHardware = settings.hardwareAccel;
  const hardware = videoProbe?.video && useHardware ? await detectHardwareEncoders() : [];
  const burnName = cues && options.subtitles?.mode === "burn" && videoProbe?.video ? `burn-${path.basename(params.outFile)}.srt` : null;
  const planInput = {
    options,
    video: videoProbe?.video ?? null,
    audio: audioInfo,
    isCut: !!seek,
    duration: length,
    encoder: { hardware, useHardware, preset: settings.encodePreset },
    burnSubtitles: burnName,
  };
  let plan = planOutput(planInput);

  let start = seek?.start ?? 0;
  let duration = seek ? seek.end - seek.start : null;
  // Lossless cuts into MP4/MOV play from the exact time (edit list). Other containers start on the
  // preceding keyframe so audio and video stay in sync without re-encoding.
  if (seek && video && plan.includeVideo && !plan.reencodeVideo && !["mp4", "mov"].includes(options.container)) {
    const keyframe = await keyframeBefore(video.url, seek.start, videoProbe!.startTime, video.hls, ctx.signal);
    if (keyframe < seek.start) {
      duration = duration! + (seek.start - keyframe);
      start = keyframe;
      ctx.log(`Lossless cut aligned to keyframe at ${formatTime(keyframe, { ms: true })}`);
    }
  }
  const captionsFrom = (from: number) => (params.window ? cuesInRange(cues!, from, params.window.end) : cues!);
  if (burnName) await fsp.writeFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ ctx.dir, burnName), toSrt(captionsFrom(params.window?.start ?? 0)));
  if (params.muxer !== options.container) plan = { ...plan, containerArgs: [] };

  const inputs: FfmpegInput[] = [];
  const addInput = async (ref: InputRef) => {
    const opts = ref.hls ? [...(await hlsInputOptions())] : [];
    if (seek) opts.push("-ss", start.toFixed(3));
    inputs.push({ url: ref.url, options: opts });
    return inputs.length - 1;
  };
  const videoInput = video ? await addInput(video) : -1;
  const audioInput = audio && plan.includeAudio ? (shared ? videoInput : await addInput(audio)) : -1;

  let subtitle: { input: number; lang: string } | null = null;
  const embed = options.subtitles?.mode === "embed" && ["mp4", "mkv", "mov", "webm"].includes(params.muxer) && params.muxer === options.container;
  if (cues && embed) {
    const file = path.join(/*turbopackIgnore: true*/ ctx.dir, `embed-${path.basename(params.outFile)}.srt`);
    await fsp.writeFile(/*turbopackIgnore: true*/ file, toSrt(captionsFrom(seek ? start : (params.window?.start ?? 0))));
    inputs.push({ url: file, options: [] });
    subtitle = { input: inputs.length - 1, lang: options.subtitles!.lang };
  }

  if (plan.includeVideo) {
    ctx.log(
      plan.reencodeVideo
        ? `Video: re-encoding (${plan.reasons.join(", ")}) with ${plan.videoArgs[1]}`
        : `Video: stream copy (${videoProbe!.video!.codec})`,
    );
  }
  if (plan.includeAudio) ctx.log(`Audio: ${plan.reencodeAudio ? `encode ${plan.audioArgs[1]}` : `stream copy (${audioInfo!.codec})`}`);

  const args = buildFfmpegArgs({
    inputs,
    plan,
    videoInput,
    audioInput,
    audioStream,
    duration,
    subtitle,
    metadata: params.metadata,
    container: params.muxer,
    output: params.outFile,
  });
  const total = duration ?? length;
  await runFfmpeg(args, {
    signal: ctx.signal,
    cwd: ctx.dir,
    onProgress: ({ seconds }) => {
      if (total) params.onProgress(Math.min(1, seconds / total));
    },
  });

  const stat = await fsp.stat(/*turbopackIgnore: true*/ params.outFile).catch(() => null);
  if (!stat?.size) throw new AppError("MEDIA", "FFmpeg produced an empty file");
  let outputDuration: number | null = null;
  if (params.muxer !== "aac") {
    outputDuration = (await probe(params.outFile, { signal: ctx.signal }).catch(() => null))?.duration ?? null;
    if (seek && outputDuration !== null && length && length > 1.5 && outputDuration < length * 0.5) {
      throw new AppError("MEDIA", "The clip is shorter than requested; the source may not support seeking");
    }
  }
  return { file: params.outFile, start, duration: outputDuration ?? duration };
}

function sameInput(a: SourceFormat | null, b: SourceFormat | null) {
  return !!a && !!b && a.id === b.id;
}

async function proxySources(record: MediaRecord, selection: Selection): Promise<{ sources: Sources; streamIds: string[] }> {
  const streamIds: string[] = [];
  const ref = async (format: SourceFormat): Promise<InputRef> => {
    const id = streamFor(record, format, true);
    streamIds.push(id);
    return { url: await internalStreamUrl(id), hls: format.protocol.startsWith("m3u8") };
  };
  const video = selection.video ? await ref(selection.video) : null;
  const audio = selection.audio ? (sameInput(selection.audio, selection.video) ? video : await ref(selection.audio)) : null;
  return { sources: { video, audio }, streamIds };
}

function fileSources(file: string, selection: Selection): Sources {
  return {
    video: selection.video ? { url: file, hls: false } : null,
    audio: selection.audio ? { url: file, hls: false } : null,
  };
}

async function uniquePath(directory: string, base: string, ext: string): Promise<string> {
  for (let i = 1; i < 1000; i++) {
    const candidate = path.join(/*turbopackIgnore: true*/ directory, `${base}${i > 1 ? ` (${i})` : ""}.${ext}`);
    try {
      // Reserve the name so parallel jobs cannot overwrite each other.
      await (await fsp.open(/*turbopackIgnore: true*/ candidate, "wx")).close();
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new AppError("PERMISSION", "Could not find a free file name");
}

async function move(source: string, target: string) {
  try {
    await fsp.rename(/*turbopackIgnore: true*/ source, target);
  } catch {
    await fsp.copyFile(/*turbopackIgnore: true*/ source, target);
    await fsp.rm(/*turbopackIgnore: true*/ source, { force: true });
  }
}

async function addCoverArt(file: string, container: string, record: MediaRecord, ctx: JobContext) {
  if (!["mp3", "m4a", "flac"].includes(container) || !record.info.thumbnail) return;
  try {
    const cover = path.join(/*turbopackIgnore: true*/ ctx.dir, "cover.jpg");
    const response = await thumbnailResponse(record);
    await fsp.writeFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ ctx.dir, "cover.src"), Buffer.from(await response.arrayBuffer()));
    await runFfmpeg(["-i", path.join(/*turbopackIgnore: true*/ ctx.dir, "cover.src"), "-frames:v", "1", "-vf", "scale='min(800,iw)':-2", "-q:v", "3", cover], { signal: ctx.signal });
    const tagged = path.join(/*turbopackIgnore: true*/ ctx.dir, `tagged.${container}`);
    await runFfmpeg(
      [
        "-i",
        file,
        "-i",
        cover,
        "-map",
        "0:a",
        "-map",
        "1:v",
        "-map_metadata",
        "0",
        "-c",
        "copy",
        "-disposition:v:0",
        "attached_pic",
        ...(container === "mp3" ? ["-id3v2_version", "3"] : []),
        "-f",
        container === "m4a" ? "mp4" : MUXER[container],
        tagged,
      ],
      { signal: ctx.signal },
    );
    await move(tagged, file);
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    ctx.log("Cover art could not be embedded");
  }
}

export async function executeJob(spec: JobSpec, ctx: JobContext): Promise<JobResult> {
  const options = spec.output;
  ctx.update({ stage: "preparing" });
  await dependencies.ensureAll();
  const settings = await getSettings();
  configureUpstream(settings);

  ctx.update({ stage: "analyzing" });
  const record = spec.sourceType === "local" ? await localRecord(spec.sourceUrl) : await recordForUrl(spec.sourceUrl, ctx.signal);
  const info = record.info;
  if (info.isLive) throw new AppError("LIVE", "Live streams cannot be downloaded or trimmed. Try again after the stream ends.");
  ctx.update({ title: info.title, extractor: info.extractor, thumbnail: await thumbnailDataUrl(record) });

  const duration = info.duration;
  const segments = spec.segments?.length ? normalizeSegments(spec.segments, duration) : null;
  const selection = selectFormats(info.formats, options);
  if (isAudioContainer(options.container) && !selection.audio) throw new AppError("NO_AUDIO", "This source has no audio track");
  if (!selection.video && !selection.audio) throw new AppError("NO_FORMATS", "No suitable format found");
  if (options.container === "gif") {
    const total = segments ? segments.reduce((a, s) => a + s.end - s.start, 0) : (duration ?? 0);
    if (total > 120) throw new AppError("INVALID_INPUT", "GIF export is limited to 2 minutes. Select a shorter range.");
    if (!selection.video) throw new AppError("INVALID_INPUT", "GIF export needs a video source");
  }
  ctx.log(
    `Source formats: video=${selection.video ? `${selection.video.id} ${selection.video.quality ?? "?"}p ${selection.video.vcodec ?? ""}` : "none"}, audio=${selection.audio?.id ?? "none"}`,
  );

  const seconds = segments ? segments.reduce((a, s) => a + s.end - s.start, 0) : (duration ?? 0);
  const fullOptions: OutputOptions = { ...DEFAULT_OUTPUT, container: selection.video ? "mkv" : "m4a" };
  const sourceBytes = duration ? estimateSize(selection, fullOptions, duration, duration) : null;
  ctx.update({ sourceBytes: sourceBytes ? Math.round(sourceBytes) : null });

  const outputDir = ensureDir(settings.outputDir);
  const estimate = estimateSize(selection, options, duration, seconds) ?? 0;
  const disk = await fsp.statfs(/*turbopackIgnore: true*/ outputDir).catch(() => null);
  if (disk && disk.bavail * disk.bsize < estimate * 1.5 + 50 * 1024 * 1024) {
    throw new AppError("DISK_FULL", `Not enough free space. About ${formatBytes(estimate)} is needed.`);
  }

  let cues: Cue[] | null = null;
  if (options.subtitles && spec.sourceType === "url") {
    try {
      cues = await cuesFor(record, options.subtitles.lang, options.subtitles.auto);
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      ctx.log(`Subtitles unavailable: ${toAppError(error).message}`);
    }
  }

  const merged = !!segments && segments.length > 1 && spec.merge;
  const parts: Array<Segment | null> = segments ?? [null];
  const metadata: Record<string, string> = { title: info.title };
  if (info.uploader) metadata.artist = info.uploader;
  if (spec.sourceType === "url") metadata.comment = info.url;

  // Intermediate parts of a merge are Matroska files with the final codecs.
  const partOptions: OutputOptions =
    merged && options.container === "gif"
      ? { ...options, container: "mkv", removeAudio: true, quality: options.quality === "best" ? 480 : options.quality, subtitles: options.subtitles?.mode === "burn" ? options.subtitles : null }
      : options;
  const partMuxer = merged ? "mkv" : options.container;

  const started = Date.now();
  let processingBase = 0;
  const report = (fraction: number) => {
    const progress = Math.min(0.99, processingBase + fraction * (1 - processingBase) * (merged ? 0.95 : 1));
    const elapsed = (Date.now() - started) / 1000;
    ctx.update({ progress, eta: progress > 0.03 ? Math.round((elapsed * (1 - progress)) / progress) : null });
  };

  const renderAll = async (sourcesFor: (index: number) => Promise<{ sources: Sources; seek: Segment | null }>) => {
    const results: RenderResult[] = [];
    for (let i = 0; i < parts.length; i++) {
      const { sources, seek } = await sourcesFor(i);
      ctx.update({ stage: "processing" });
      const outFile = path.join(/*turbopackIgnore: true*/ ctx.dir, `part-${i}.${partMuxer === "mkv" ? "mkv" : options.container}`);
      const segment = parts[i];
      results.push(
        await renderPart({
          sources,
          seek,
          window: segment,
          expected: segment ? segment.end - segment.start : duration,
          options: partOptions,
          muxer: partMuxer,
          settings,
          ctx,
          outFile,
          cues: cues && !(merged && options.subtitles?.mode === "embed") ? cues : null,
          metadata: merged ? undefined : metadata,
          onProgress: (f) => report((i + f) / parts.length),
        }),
      );
    }
    return results;
  };

  const directAllowed =
    spec.sourceType === "url" &&
    !!segments &&
    [selection.video, selection.audio].every((f) => !f || DIRECT_PROTOCOLS.has(f.protocol)) &&
    !(settings.proxy && !/^https?:\/\//i.test(settings.proxy));
  const strategies: Array<"local" | "direct" | "sections" | "full"> =
    spec.sourceType === "local" ? ["local"] : segments ? (directAllowed ? ["direct", "sections", "full"] : ["sections", "full"]) : ["full"];

  const downloadWithYtdlp = async (label: string, section: Segment | undefined, share: { base: number; weight: number }) => {
    const videoId = selection.video?.id;
    const audioId = selection.audio && !sameInput(selection.audio, selection.video) ? selection.audio.id : null;
    const fallback = selection.video ? "/bestvideo*+bestaudio/best" : "/bestaudio/best";
    const format = [videoId, audioId].filter(Boolean).join("+") || selection.audio?.id || "best";
    const streams = new Map<string, { done: number; total: number }>();
    ctx.update({ stage: "downloading" });
    let finished = 0;
    return ytdlpDownload({
      infoFile: record.infoFile!,
      format: `${format}${fallback}`,
      output: path.join(/*turbopackIgnore: true*/ ctx.dir, label),
      section,
      forceKeyframes: !!section && options.cutMode === "precise",
      signal: ctx.signal,
      onLog: ctx.log,
      onProgress: (p) => {
        if (section) {
          if (p.outSeconds !== null) ctx.update({ progress: share.base + share.weight * Math.min(1, p.outSeconds / (section.end - section.start)) });
          if (p.downloadedBytes !== null) ctx.update({ downloadedBytes: p.downloadedBytes });
          return;
        }
        if (p.downloadedBytes === null) return;
        streams.set(p.formatId ?? "?", { done: p.downloadedBytes, total: p.totalBytes ?? p.downloadedBytes });
        finished = 0;
        let total = 0;
        for (const s of streams.values()) {
          finished += s.done;
          total += s.total;
        }
        const expectedStreams = audioId && videoId ? 2 : 1;
        const streamShare = streams.size / expectedStreams;
        ctx.update({
          progress: share.base + share.weight * Math.min(1, (finished / Math.max(total, 1)) * streamShare),
          speed: p.speed,
          eta: p.eta,
          downloadedBytes: finished,
        });
      },
    });
  };

  let results: RenderResult[] = [];
  let lastError: AppError | null = null;
  let usedStrategy: (typeof strategies)[number] = strategies[0];
  for (const strategy of strategies) {
    ctx.signal.throwIfAborted();
    try {
      ctx.update({ strategy, progress: 0 });
      processingBase = 0;
      if (strategy === "local") {
        const audioIndex = selection.audio ? Number(selection.audio.id.slice(1)) || 0 : 0;
        const sources = fileSources(record.info.url, selection);
        if (sources.audio) sources.audio.audioIndex = audioIndex;
        results = await renderAll(async (i) => ({ sources, seek: parts[i] }));
      } else if (strategy === "direct") {
        const { sources, streamIds } = await proxySources(record, selection);
        let lastBytes = 0;
        let lastTime = Date.now();
        const meter = setInterval(() => {
          const bytes = streamIds.reduce((a, id) => a + streamBytes(id), 0);
          const now = Date.now();
          const speed = ((bytes - lastBytes) * 1000) / Math.max(1, now - lastTime);
          lastBytes = bytes;
          lastTime = now;
          ctx.update({ downloadedBytes: bytes, speed });
        }, 500);
        try {
          results = await renderAll(async (i) => ({ sources, seek: parts[i] }));
        } finally {
          clearInterval(meter);
          const bytes = streamIds.reduce((a, id) => a + streamBytes(id), 0);
          ctx.update({ downloadedBytes: bytes });
        }
        ctx.log(`Partial download: fetched ${formatBytes(streamIds.reduce((a, id) => a + streamBytes(id), 0))} from the server`);
      } else if (strategy === "sections") {
        results = await renderAll(async (i) => {
          const segment = parts[i]!;
          const file = await downloadWithYtdlp(`section-${i}`, segment, { base: i / parts.length, weight: 0.7 / parts.length });
          processingBase = 0.7;
          return { sources: fileSources(file, selection), seek: null };
        });
      } else {
        const transcode =
          !!selection.video &&
          videoReencodeReasons({ codec: selection.video.vcodec, quality: selection.video.quality, fps: selection.video.fps }, options, !!segments).length > 0;
        const weight = transcode ? 0.45 : 0.85;
        const file = await downloadWithYtdlp("source", undefined, { base: 0, weight });
        processingBase = weight;
        ctx.update({ speed: null });
        const sources = fileSources(file, selection);
        results = await renderAll(async (i) => ({ sources, seek: parts[i] }));
      }
      lastError = null;
      usedStrategy = strategy;
      break;
    } catch (error) {
      if (ctx.signal.aborted) throw new AppError("CANCELED", "Canceled");
      lastError = toAppError(error);
      ctx.log(`${strategy} failed: ${lastError.message}`);
      if (lastError.detail) ctx.log(lastError.detail.slice(-1500));
      if (["DISK_FULL", "PERMISSION", "NO_AUDIO", "INVALID_INPUT", "DEPENDENCY"].includes(lastError.code)) break;
    }
  }
  if (lastError) throw lastError;

  let finalFile = results[0].file;
  const partDurations = results.map((r) => r.duration ?? 0);
  const mergedCues: Cue[] = [];
  if (cues) {
    let offset = 0;
    parts.forEach((segment, i) => {
      if (segment) {
        const origin = usedStrategy === "sections" ? segment.start : results[i].start;
        mergedCues.push(...cuesInRange(cues!, origin, segment.end, offset));
      } else {
        mergedCues.push(...cues!);
      }
      offset += partDurations[i];
    });
  }

  if (merged) {
    ctx.update({ stage: "merging", speed: null });
    const list = path.join(/*turbopackIgnore: true*/ ctx.dir, "concat.txt");
    await fsp.writeFile(/*turbopackIgnore: true*/ list, results.map((r) => `file '${path.basename(r.file)}'`).join("\n"));
    finalFile = path.join(/*turbopackIgnore: true*/ ctx.dir, `merged.${options.container}`);
    const args = ["-f", "concat", "-safe", "0", "-i", list];
    if (options.container === "gif") {
      args.push("-vf", "split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5", "-an", "-loop", "0");
    } else {
      const embed = cues && options.subtitles?.mode === "embed" && ["mp4", "mkv", "mov", "webm"].includes(options.container);
      if (embed) {
        const srt = path.join(/*turbopackIgnore: true*/ ctx.dir, "merged.srt");
        await fsp.writeFile(/*turbopackIgnore: true*/ srt, toSrt(mergedCues));
        args.push("-i", srt, "-map", "0", "-map", "1:s:0");
      } else {
        args.push("-map", "0");
      }
      args.push("-c", "copy");
      if (options.container === "flac") args.push("-c:a", "flac");
      if (options.container === "wav") args.push("-c:a", "pcm_s16le");
      if (embed) args.push("-c:s", options.container === "mkv" ? "srt" : options.container === "webm" ? "webvtt" : "mov_text");
      if (["mp4", "mov", "m4a"].includes(options.container)) args.push("-movflags", "+faststart");
    }
    for (const [key, value] of Object.entries(metadata)) args.push("-metadata", `${key}=${value}`);
    args.push("-f", MUXER[options.container], finalFile);
    const total = partDurations.reduce((a, b) => a + b, 0);
    await runFfmpeg(args, { signal: ctx.signal, cwd: ctx.dir, onProgress: ({ seconds: s }) => ctx.update({ progress: 0.95 + 0.04 * Math.min(1, total ? s / total : 0) }) });
  }

  ctx.update({ stage: "finalizing", progress: 0.99, speed: null, eta: null });
  await addCoverArt(finalFile, options.container, record, ctx);

  const segment = merged ? null : parts[0];
  const base = renderFileName(settings.filenameTemplate, {
    title: info.title,
    uploader: info.uploader,
    id: record.raw?.id ?? null,
    quality: selection.video?.quality && !isAudioContainer(options.container) ? `${selection.video.quality}p` : "audio",
    start: segment?.start,
    end: segment?.end,
    clipName: merged ? `${settings.language === "tr" ? "birleştirilmiş" : "merged"} (${parts.length})` : segment?.name,
  });
  const target = await uniquePath(outputDir, base, options.container);
  try {
    await move(finalFile, target);
  } catch (error) {
    await fsp.rm(/*turbopackIgnore: true*/ target, { force: true });
    throw error;
  }
  if (cues && options.subtitles?.mode === "file" && mergedCues.length) {
    const srt = target.replace(/\.[^.]+$/, `.${options.subtitles.lang}.srt`);
    await fsp.writeFile(/*turbopackIgnore: true*/ srt, toSrt(mergedCues));
    ctx.log(`Subtitles saved: ${path.basename(srt)}`);
  }
  const size = fs.statSync(/*turbopackIgnore: true*/ target).size;
  return { outputPath: target, outputName: path.basename(target), outputSize: size };
}
