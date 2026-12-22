import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { AppError, toAppError } from "../shared/errors";
import type { ErrorCode } from "../shared/types";

const STATUS: Partial<Record<ErrorCode, number>> = {
  INVALID_URL: 400,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  UNSUPPORTED_URL: 422,
  PRIVATE: 422,
  LOGIN_REQUIRED: 422,
  BOT_CHECK: 422,
  AGE_RESTRICTED: 422,
  GEO_RESTRICTED: 422,
  DRM: 422,
  UNAVAILABLE: 422,
  NO_FORMATS: 422,
  NO_AUDIO: 422,
  LIVE: 422,
  RATE_LIMITED: 429,
  NETWORK: 502,
  FORBIDDEN: 502,
  DEPENDENCY: 503,
};

export function errorResponse(error: unknown): Response {
  const failure = toAppError(error);
  if (failure.code === "UNKNOWN") console.error("[kesit]", error);
  return Response.json(
    { error: { code: failure.code, message: failure.message, detail: failure.detail?.slice(-4000) } },
    { status: STATUS[failure.code] ?? 500 },
  );
}

export async function handle(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    return errorResponse(error);
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new AppError("INVALID_INPUT", "Invalid request body");
  return body as Record<string, unknown>;
}

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mov: "video/quicktime",
  gif: "image/gif",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  png: "image/png",
  jpg: "image/jpeg",
  srt: "application/x-subrip",
  exe: "application/vnd.microsoft.portable-executable",
};

export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Streams a local file with HTTP Range support (needed for seeking in <video>). */
export async function fileResponse(filePath: string, request: Request, options: { downloadName?: string } = {}): Promise<Response> {
  const stat = await fsp.stat(/*turbopackIgnore: true*/ filePath).catch(() => null);
  if (!stat?.isFile()) throw new AppError("NOT_FOUND", "File not found. It may have been moved or deleted.");
  const headers = new Headers({
    "Content-Type": MIME[path.extname(filePath).slice(1).toLowerCase()] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  });
  if (options.downloadName) headers.set("Content-Disposition", contentDisposition(options.downloadName));
  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  const match = request.headers.get("range")?.match(/bytes=(\d*)-(\d*)/);
  if (match && (match[1] || match[2])) {
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    } else {
      start = Math.max(0, stat.size - Number(match[2]));
    }
    if (start >= stat.size || start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
    }
    status = 206;
    headers.set("Content-Range", `bytes ${start}-${end}/${stat.size}`);
  }
  headers.set("Content-Length", String(Math.max(0, end - start + 1)));
  if (request.method === "HEAD" || stat.size === 0) return new Response(null, { status, headers });
  const stream = Readable.toWeb(fs.createReadStream(/*turbopackIgnore: true*/ filePath, { start, end })) as unknown as ReadableStream;
  return new Response(stream, { status, headers });
}
