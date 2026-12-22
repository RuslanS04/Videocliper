import { AppError, classifyError, errorSummary } from "../shared/errors";
import { normalizeCodec } from "../shared/formats";
import { dependencies } from "./binaries";
import { run } from "./process";

export interface ProbeVideo {
  index: number;
  codec: string;
  width: number;
  height: number;
  fps: number | null;
  hdr: boolean;
}

export interface ProbeAudio {
  index: number;
  codec: string;
  channels: number | null;
  language: string | null;
}

export interface Probe {
  duration: number | null;
  startTime: number;
  formatName: string;
  video: ProbeVideo | null;
  audio: ProbeAudio[];
}

let hlsFlags: Promise<string[]> | null = null;

/** Input options needed to read (proxied) HLS playlists, depending on the FFmpeg version. */
export function hlsInputOptions(): Promise<string[]> {
  hlsFlags ??= (async () => {
    const { ffmpeg } = dependencies.paths();
    const help = await run(ffmpeg, ["-hide_banner", "-h", "demuxer=hls"], { timeoutMs: 30_000 });
    const flags = ["-allowed_extensions", "ALL"];
    if (help.stdout.includes("extension_picky")) flags.push("-extension_picky", "0");
    return flags;
  })().catch((error) => {
    hlsFlags = null;
    throw error;
  });
  return hlsFlags;
}

function rate(value: string | undefined): number | null {
  if (!value) return null;
  const [n, d] = value.split("/").map(Number);
  return n && d ? Math.round((n / d) * 1000) / 1000 : null;
}

export async function probe(input: string, options: { hls?: boolean; signal?: AbortSignal } = {}): Promise<Probe> {
  await dependencies.ensure("ffmpeg");
  const { ffprobe } = dependencies.paths();
  const inputOptions = options.hls ? await hlsInputOptions() : [];
  const result = await run(
    ffprobe,
    [
      "-v",
      "error",
      ...inputOptions,
      "-show_entries",
      "format=duration,start_time,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,channels,color_transfer:stream_tags=language:stream_disposition=attached_pic",
      "-of",
      "json",
      input,
    ],
    { signal: options.signal, timeoutMs: 120_000, captureAll: true },
  );
  if (result.code !== 0) throw new AppError("MEDIA", errorSummary(result.stderr || "Could not read media"), result.stderr);
  const data = JSON.parse(result.stdout) as {
    format?: { duration?: string; start_time?: string; format_name?: string };
    streams?: Array<{
      index: number;
      codec_type: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      channels?: number;
      color_transfer?: string;
      tags?: { language?: string };
      disposition?: { attached_pic?: number };
    }>;
  };
  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic && s.width);
  const audio = streams.filter((s) => s.codec_type === "audio");
  const duration = Number(data.format?.duration);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    startTime: Number(data.format?.start_time) || 0,
    formatName: data.format?.format_name ?? "",
    video: video
      ? {
          index: video.index,
          codec: normalizeCodec(video.codec_name) ?? "unknown",
          width: video.width!,
          height: video.height!,
          fps: rate(video.avg_frame_rate) ?? rate(video.r_frame_rate),
          hdr: video.color_transfer === "smpte2084" || video.color_transfer === "arib-std-b67",
        }
      : null,
    audio: audio.map((s) => ({
      index: s.index,
      codec: normalizeCodec(s.codec_name) ?? "unknown",
      channels: s.channels ?? null,
      language: s.tags?.language && s.tags.language !== "und" ? s.tags.language : null,
    })),
  };
}

/** Timestamp (relative to the file start) of the keyframe at or before `time`. */
export async function keyframeBefore(input: string, time: number, startTime: number, hls: boolean, signal?: AbortSignal): Promise<number> {
  const { ffprobe } = dependencies.paths();
  const inputOptions = hls ? await hlsInputOptions() : [];
  const result = await run(
    ffprobe,
    [
      "-v",
      "error",
      ...inputOptions,
      "-select_streams",
      "v:0",
      "-read_intervals",
      `${time + startTime}%+#1`,
      "-show_entries",
      "packet=pts_time",
      "-of",
      "csv=p=0",
      input,
    ],
    { signal, timeoutMs: 60_000 },
  );
  const pts = Number(result.stdout.trim().split(/\s|,/)[0]);
  if (result.code !== 0 || !Number.isFinite(pts)) return time;
  const relative = pts - startTime;
  return relative >= 0 && relative <= time + 0.001 ? relative : time;
}

export interface FfmpegProgress {
  seconds: number;
  sizeBytes: number | null;
}

export async function runFfmpeg(
  args: string[],
  options: {
    signal?: AbortSignal;
    cwd?: string;
    onProgress?: (progress: FfmpegProgress) => void;
    onLog?: (line: string) => void;
  } = {},
): Promise<void> {
  await dependencies.ensure("ffmpeg");
  const { ffmpeg } = dependencies.paths();
  let seconds = 0;
  let sizeBytes: number | null = null;
  const result = await run(ffmpeg, ["-hide_banner", "-nostdin", "-y", "-loglevel", "warning", "-nostats", "-progress", "pipe:1", ...args], {
    signal: options.signal,
    cwd: options.cwd,
    onStdout: (line) => {
      const [key, value] = line.split("=");
      if (key === "out_time_us" && Number.isFinite(Number(value))) seconds = Math.max(0, Number(value) / 1e6);
      else if (key === "total_size" && Number.isFinite(Number(value))) sizeBytes = Number(value);
      else if (key === "progress") options.onProgress?.({ seconds, sizeBytes });
    },
    onStderr: options.onLog,
  });
  if (result.code !== 0) {
    const summary = errorSummary(result.stderr || `FFmpeg exited with code ${result.code}`);
    const code = classifyError(result.stderr);
    throw new AppError(code === "UNKNOWN" ? "MEDIA" : code, summary, result.stderr.slice(-4000));
  }
}

const HARDWARE_ENCODERS = [
  "h264_nvenc",
  "hevc_nvenc",
  "av1_nvenc",
  "h264_qsv",
  "hevc_qsv",
  "av1_qsv",
  "h264_amf",
  "hevc_amf",
  "av1_amf",
  "h264_videotoolbox",
  "hevc_videotoolbox",
];

const g = globalThis as typeof globalThis & { __kesitEncoders?: Promise<string[]> };

/** Hardware encoders that actually work on this machine (verified with a tiny test encode). */
export function detectHardwareEncoders(): Promise<string[]> {
  g.__kesitEncoders ??= (async () => {
    await dependencies.ensure("ffmpeg");
    const { ffmpeg } = dependencies.paths();
    const list = await run(ffmpeg, ["-hide_banner", "-encoders"], { timeoutMs: 30_000 });
    const candidates = HARDWARE_ENCODERS.filter((e) => list.stdout.includes(` ${e} `));
    const results = await Promise.all(
      candidates.map(async (encoder) => {
        const test = await run(
          ffmpeg,
          ["-hide_banner", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=256x144:d=0.3", "-pix_fmt", "yuv420p", "-c:v", encoder, "-f", "null", "-"],
          { timeoutMs: 30_000 },
        ).catch(() => null);
        return test?.code === 0 ? encoder : null;
      }),
    );
    return results.filter((e): e is string => e !== null);
  })().catch(() => []);
  return g.__kesitEncoders;
}
