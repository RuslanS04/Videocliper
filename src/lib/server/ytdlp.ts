import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { AppError, classifyError, errorSummary } from "../shared/errors";
import type { Segment } from "../shared/types";
import { dependencies } from "./binaries";
import { CACHE_DIR, ensureDir, TEMP_DIR } from "./env";
import type { RawInfo } from "./normalize";
import { run } from "./process";
import { getSettings } from "./settings";

/** Runs a callback with the yt-dlp executable and the arguments every invocation needs. */
export async function withYtdlp<T>(callback: (command: string, baseArgs: string[]) => Promise<T>): Promise<T> {
  await dependencies.ensureAll();
  const paths = dependencies.paths();
  const settings = await getSettings();
  const args = [
    "--ignore-config",
    "--no-colors",
    "--no-update",
    "--encoding",
    "utf-8",
    "--cache-dir",
    path.join(/*turbopackIgnore: true*/ CACHE_DIR, "yt-dlp"),
    "--ffmpeg-location",
    paths.ffmpegDir,
  ];
  if (paths.jsRuntime) args.push("--no-js-runtimes", "--js-runtimes", paths.jsRuntime);
  if (settings.proxy) args.push("--proxy", settings.proxy);
  if (settings.cookiesFromBrowser) args.push("--cookies-from-browser", settings.cookiesFromBrowser);
  let cookieCopy: string | null = null;
  if (settings.cookiesFile && fs.existsSync(/*turbopackIgnore: true*/ settings.cookiesFile)) {
    // yt-dlp rewrites the cookie file it is given, so work on a private copy.
    cookieCopy = path.join(/*turbopackIgnore: true*/ ensureDir(TEMP_DIR), `cookies-${crypto.randomUUID()}.txt`);
    await fsp.copyFile(/*turbopackIgnore: true*/ settings.cookiesFile, cookieCopy);
    args.push("--cookies", cookieCopy);
  }
  try {
    return await callback(paths.ytdlp, args);
  } finally {
    if (cookieCopy) await fsp.rm(/*turbopackIgnore: true*/ cookieCopy, { force: true });
  }
}

function failure(stderr: string): AppError {
  const summary = errorSummary(stderr);
  const fromSummary = classifyError(summary);
  return new AppError(fromSummary === "UNKNOWN" ? classifyError(stderr) : fromSummary, summary, stderr.slice(-4000));
}

export async function extractInfo(url: string, signal?: AbortSignal): Promise<RawInfo> {
  return withYtdlp(async (command, base) => {
    const result = await run(command, [...base, "--no-playlist", "--flat-playlist", "-J", "--", url], {
      signal,
      timeoutMs: 180_000,
      captureAll: true,
    });
    if (result.code !== 0) throw failure(result.stderr);
    try {
      return JSON.parse(result.stdout) as RawInfo;
    } catch {
      throw new AppError("UNKNOWN", "yt-dlp returned unreadable data", result.stderr.slice(-4000));
    }
  });
}

export interface DownloadProgress {
  downloadedBytes: number | null;
  totalBytes: number | null;
  speed: number | null;
  eta: number | null;
  formatId: string | null;
  /** Seconds of media written, reported when ffmpeg performs a section download. */
  outSeconds: number | null;
}

const PREFIX = "KESIT|";

export function parseProgressLine(line: string): DownloadProgress | null {
  const num = (v: string | undefined) => (v && v !== "NA" && Number.isFinite(Number(v)) ? Number(v) : null);
  if (line.startsWith(PREFIX)) {
    const [downloaded, total, estimate, speed, eta, formatId] = line.slice(PREFIX.length).split("|");
    return {
      downloadedBytes: num(downloaded),
      totalBytes: num(total) ?? num(estimate),
      speed: num(speed),
      eta: num(eta),
      formatId: formatId ?? null,
      outSeconds: null,
    };
  }
  const time = line.match(/^out_time_us=(\d+)/);
  if (time) return { downloadedBytes: null, totalBytes: null, speed: null, eta: null, formatId: null, outSeconds: Number(time[1]) / 1e6 };
  const size = line.match(/^total_size=(\d+)/);
  if (size) return { downloadedBytes: Number(size[1]), totalBytes: null, speed: null, eta: null, formatId: null, outSeconds: null };
  return null;
}

export interface DownloadOptions {
  infoFile: string;
  format: string;
  /** Output template without extension, e.g. /tmp/x/source */
  output: string;
  section?: Segment;
  forceKeyframes?: boolean;
  signal: AbortSignal;
  onProgress: (progress: DownloadProgress) => void;
  onLog: (line: string) => void;
}

/** Downloads the selected streams (optionally only a time range) using yt-dlp's own downloader. */
export async function ytdlpDownload(options: DownloadOptions): Promise<string> {
  const settings = await getSettings();
  return withYtdlp(async (command, base) => {
    const args = [
      ...base,
      "--load-info-json",
      options.infoFile,
      "--no-playlist",
      "-f",
      options.format,
      "--newline",
      "--progress",
      "--progress-template",
      `download:${PREFIX}%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(info.format_id)s`,
      "--merge-output-format",
      "mkv",
      "--retries",
      "10",
      "--fragment-retries",
      "10",
      "-N",
      "4",
      "-o",
      `${options.output}.%(ext)s`,
    ];
    if (settings.rateLimitMBps > 0) args.push("--limit-rate", `${settings.rateLimitMBps}M`);
    if (options.section) {
      args.push("--download-sections", `*${options.section.start}-${options.section.end}`);
      args.push("--downloader-args", "ffmpeg:-progress pipe:2 -nostats");
      if (options.forceKeyframes) args.push("--force-keyframes-at-cuts");
    }
    const handle = (line: string) => {
      const progress = parseProgressLine(line);
      if (progress) options.onProgress(progress);
      else if (/^(\[|WARNING|ERROR)/.test(line) && !line.startsWith("[hls @")) options.onLog(line);
    };
    const result = await run(command, args, { signal: options.signal, onStdout: handle, onStderr: handle });
    if (result.code !== 0) throw failure(result.stderr);
    const directory = path.dirname(options.output);
    const prefix = `${path.basename(options.output)}.`;
    const files = (await fsp.readdir(/*turbopackIgnore: true*/ directory)).filter((f) => f.startsWith(prefix) && !/\.(part|ytdl|json)$/.test(f));
    if (!files.length) throw new AppError("MEDIA", "Download finished but no file was produced");
    // Prefer the merged container when intermediate streams are still around.
    const file = files.find((f) => f.endsWith(".mkv")) ?? files[0];
    return path.join(/*turbopackIgnore: true*/ directory, file);
  });
}

/** Downloads a subtitle track (any protocol) and returns the file path. */
export async function ytdlpSubtitles(infoFile: string, lang: string, auto: boolean, directory: string): Promise<string> {
  ensureDir(directory);
  return withYtdlp(async (command, base) => {
    const escaped = lang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const result = await run(
      command,
      [
        ...base,
        "--load-info-json",
        infoFile,
        "--skip-download",
        auto ? "--write-auto-subs" : "--write-subs",
        "--sub-langs",
        `^${escaped}$`,
        "--sub-format",
        "json3/vtt/srt/ttml/best",
        "-o",
        path.join(/*turbopackIgnore: true*/ directory, "sub"),
      ],
      { timeoutMs: 120_000 },
    );
    if (result.code !== 0) throw failure(result.stderr);
    const file = (await fsp.readdir(/*turbopackIgnore: true*/ directory)).find((f) => f.startsWith("sub."));
    if (!file) throw new AppError("UNAVAILABLE", "These subtitles are not available");
    return path.join(/*turbopackIgnore: true*/ directory, file);
  });
}
