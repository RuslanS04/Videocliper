import crypto from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebStream } from "node:stream/web";
import { fetch as undiciFetch, ProxyAgent } from "undici";

/**
 * Streams remote media through the app for two consumers:
 *  - the in-app preview player (avoids CORS/cookie/header restrictions), and
 *  - ffmpeg, which reads only the byte ranges / HLS segments it needs for a clip.
 * Large ranges are requested in chunks, which avoids server-side throttling.
 * Only URLs registered by the server can be requested (no open proxy).
 */

const CHUNK = 10 * 1024 * 1024;

export interface StreamSpec {
  url: string;
  headers: Record<string, string>;
  hls: boolean;
  /** Synthesized HLS master playlist (separate video/audio renditions). */
  master?: string;
}

interface Entry extends StreamSpec {
  id: string;
  subs: Map<string, string>;
  bytes: number;
  lastUsed: number;
}

interface ProxyState {
  streams: Map<string, Entry>;
  upstreamProxy: string | null;
  limitBytesPerSecond: number;
  server: Promise<string> | null;
}

const g = globalThis as typeof globalThis & { __kesitStreams?: ProxyState };
const state = (g.__kesitStreams ??= { streams: new Map(), upstreamProxy: null, limitBytesPerSecond: 0, server: null });

export function configureUpstream(options: { proxy?: string; rateLimitMBps?: number }) {
  state.upstreamProxy = options.proxy && /^https?:\/\//i.test(options.proxy) ? options.proxy : null;
  state.limitBytesPerSecond = (options.rateLimitMBps ?? 0) * 1024 * 1024;
}

export function createStream(spec: StreamSpec): string {
  const now = Date.now();
  for (const [id, entry] of state.streams) if (now - entry.lastUsed > 12 * 3600_000) state.streams.delete(id);
  const id = crypto.randomBytes(9).toString("hex");
  state.streams.set(id, { ...spec, id, subs: new Map(), bytes: 0, lastUsed: now });
  return id;
}

export function rootFile(id: string): string {
  const entry = state.streams.get(id);
  return entry?.hls || entry?.master ? "root.m3u8" : "root.media";
}

export function hasStream(id: string): boolean {
  return state.streams.has(id);
}

export function setMaster(id: string, content: string) {
  const entry = state.streams.get(id);
  if (entry) entry.master = content;
}

/** Total bytes fetched from the origin for a stream (used for speed and "saved data" figures). */
export function streamBytes(id: string): number {
  return state.streams.get(id)?.bytes ?? 0;
}

function extensionOf(url: string, fallback: string): string {
  const match = new URL(url).pathname.match(/\.([a-z0-9]{1,5})$/i);
  const ext = match?.[1].toLowerCase();
  return ext && ["ts", "m4s", "mp4", "m4a", "m4v", "aac", "mp3", "vtt", "webvtt", "cmfv", "cmfa", "key"].includes(ext) ? ext : fallback;
}

export function registerChild(id: string, url: string, kind: "playlist" | "segment" | "init" | "key"): string {
  const entry = state.streams.get(id);
  if (!entry) throw new Error("Unknown stream");
  const hash = crypto.createHash("sha1").update(url).digest("hex").slice(0, 24);
  const ext =
    kind === "playlist" ? "m3u8" : kind === "init" ? extensionOf(url, "mp4") : kind === "key" ? "key" : extensionOf(url, "ts");
  const key = `${hash}.${ext}`;
  entry.subs.set(key, url);
  return key;
}

/** Rewrites every URI of a playlist so that it is fetched through this proxy. */
export function rewritePlaylist(
  text: string,
  baseUrl: string,
  map: (absoluteUrl: string, kind: "playlist" | "segment" | "init" | "key") => string,
): string {
  let nextIsPlaylist = false;
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (line.startsWith("#")) {
        if (line.startsWith("#EXT-X-STREAM-INF")) nextIsPlaylist = true;
        return line.replace(/URI="([^"]+)"/g, (all, uri: string) => {
          if (/^(data|skd):/i.test(uri)) return all;
          const kind =
            line.startsWith("#EXT-X-MEDIA:") || line.startsWith("#EXT-X-I-FRAME")
              ? "playlist"
              : line.startsWith("#EXT-X-KEY") || line.startsWith("#EXT-X-SESSION-KEY")
                ? "key"
                : line.startsWith("#EXT-X-MAP")
                  ? "init"
                  : "segment";
          return `URI="${map(new URL(uri, baseUrl).href, kind)}"`;
        });
      }
      const absolute = new URL(line.trim(), baseUrl).href;
      const kind = nextIsPlaylist || /\.m3u8(\?|$)/i.test(absolute) ? "playlist" : "segment";
      nextIsPlaylist = false;
      return map(absolute, kind);
    })
    .join("\n");
}

const agents = new Map<string, ProxyAgent>();

export async function upstreamFetch(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  const init = { headers: { ...headers, "Accept-Encoding": "identity" }, signal, redirect: "follow" as const };
  if (state.upstreamProxy) {
    let agent = agents.get(state.upstreamProxy);
    if (!agent) {
      agent = new ProxyAgent(state.upstreamProxy);
      agents.set(state.upstreamProxy, agent);
    }
    return (await undiciFetch(url, { ...init, dispatcher: agent })) as unknown as Response;
  }
  return fetch(url, init);
}

async function servePlaylist(entry: Entry, url: string, signal: AbortSignal): Promise<Response> {
  const response = await upstreamFetch(url, entry.headers, signal);
  if (!response.ok) return new Response(null, { status: response.status });
  const text = await response.text();
  entry.bytes += text.length;
  const body = text.trimStart().startsWith("#EXTM3U")
    ? rewritePlaylist(text, response.url || url, (u, kind) => registerChild(entry.id, u, kind))
    : text;
  return new Response(body, { headers: { "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "no-store" } });
}

const CONTENT_TYPES: Record<string, string> = {
  ts: "video/mp2t",
  m4s: "video/iso.segment",
  mp4: "video/mp4",
  m4a: "audio/mp4",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  vtt: "text/vtt",
};

async function serveRange(entry: Entry, url: string, file: string, range: string | null, signal: AbortSignal, throttle: boolean): Promise<Response> {
  const match = range?.match(/bytes=(\d*)-(\d*)/);
  const suffix = match && !match[1] && match[2] ? Number(match[2]) : null;
  const start = match?.[1] ? Number(match[1]) : 0;
  const requestedEnd = match?.[1] && match[2] ? Number(match[2]) : null;
  const firstEnd = Math.min(requestedEnd ?? Number.MAX_SAFE_INTEGER, start + CHUNK - 1);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });

  const request = (from: number, to: number) =>
    upstreamFetch(url, { ...entry.headers, Range: `bytes=${from}-${to}` }, controller.signal);
  let first = await upstreamFetch(
    url,
    { ...entry.headers, Range: suffix !== null ? `bytes=-${suffix}` : `bytes=${start}-${firstEnd}` },
    controller.signal,
  );
  if (first.status === 416) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */*" } });
  if (first.status === 403 || first.status === 429 || first.status >= 500) {
    await new Promise((r) => setTimeout(r, 800));
    first = await request(start, firstEnd);
  }
  if (!first.ok || !first.body) return new Response(null, { status: first.status || 502 });

  const contentRange = first.headers.get("content-range")?.match(/bytes (\d+)-(\d+)\/(\d+|\*)/);
  const ranged = first.status === 206 && !!contentRange;
  const total = ranged
    ? contentRange![3] === "*"
      ? null
      : Number(contentRange![3])
    : Number(first.headers.get("content-length")) || null;
  const from = ranged ? Number(contentRange![1]) : start;
  const last = total !== null ? Math.min(requestedEnd ?? total - 1, total - 1) : requestedEnd;

  let position = ranged ? from : 0;
  let skip = ranged ? 0 : start; // Origin ignored Range: discard the prefix ourselves.
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = first.body.getReader();
  let chunkBytes = 0;
  let failures = 0;
  const startedAt = Date.now();
  let sent = 0;

  const body = new ReadableStream<Uint8Array>({
    async pull(output) {
      for (;;) {
        if (last !== null && position + skip > last && skip === 0) {
          controller.abort();
          output.close();
          return;
        }
        try {
          if (!reader) {
            if (!ranged || (last !== null && position > last)) return output.close();
            const next = await request(position, Math.min(last ?? Number.MAX_SAFE_INTEGER, position + CHUNK - 1));
            if (next.status === 416) return output.close();
            if (next.status !== 206 || !next.body) throw new Error(`Upstream returned ${next.status}`);
            reader = next.body.getReader();
            chunkBytes = 0;
          }
          const { done, value } = await reader.read();
          if (done) {
            reader = null;
            // A short or empty chunk without a known size means we reached the end.
            if (total === null && chunkBytes < CHUNK) return output.close();
            if (!chunkBytes) return output.close();
            continue;
          }
          failures = 0;
          chunkBytes += value.length;
          entry.bytes += value.length;
          let data = value;
          if (skip > 0) {
            const drop = Math.min(skip, data.length);
            skip -= drop;
            position += drop;
            data = data.subarray(drop);
            if (!data.length) continue;
          }
          if (last !== null && position + data.length > last + 1) data = data.subarray(0, last + 1 - position);
          position += data.length;
          sent += data.length;
          if (throttle && state.limitBytesPerSecond > 0) {
            const wait = (sent / state.limitBytesPerSecond) * 1000 - (Date.now() - startedAt);
            if (wait > 5) await new Promise((r) => setTimeout(r, wait));
          }
          output.enqueue(data);
          return;
        } catch (error) {
          if (controller.signal.aborted) return output.error(error);
          reader = null;
          if (++failures > 4 || !ranged) return output.error(error);
          await new Promise((r) => setTimeout(r, 500 * failures));
        }
      }
    },
    cancel() {
      controller.abort();
      signal.removeEventListener("abort", abort);
    },
  });

  const ext = file.split(".").pop() ?? "";
  const upstreamType = first.headers.get("content-type") ?? "";
  const headers = new Headers({
    "Content-Type": upstreamType && !upstreamType.includes("octet-stream") ? upstreamType : (CONTENT_TYPES[ext] ?? "video/mp4"),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  });
  if (total !== null && last !== null) {
    headers.set("Content-Length", String(Math.max(0, last - start + 1)));
    if (range) headers.set("Content-Range", `bytes ${start}-${last}/${total}`);
  }
  return new Response(body, { status: range && total !== null ? 206 : 200, headers });
}

export async function serveStream(
  id: string,
  file: string,
  range: string | null,
  signal: AbortSignal,
  throttle = false,
): Promise<Response> {
  const entry = state.streams.get(id);
  if (!entry) return new Response("Unknown stream", { status: 404 });
  entry.lastUsed = Date.now();
  if (file === "root.m3u8" && entry.master) {
    return new Response(entry.master, { headers: { "Content-Type": "application/vnd.apple.mpegurl" } });
  }
  const url = file.startsWith("root.") ? entry.url : entry.subs.get(file);
  if (!url) return new Response("Unknown segment", { status: 404 });
  if (file.endsWith(".m3u8")) return servePlaylist(entry, url, signal);
  return serveRange(entry, url, file, range, signal, throttle);
}

/** Loopback-only server so ffmpeg can read streams; protected by a random path secret. */
function internalServer(): Promise<string> {
  state.server ??= new Promise((resolve, reject) => {
    const secret = crypto.randomBytes(16).toString("hex");
    const server = http.createServer(async (request, response) => {
      const [, key, id, file] = (request.url ?? "").split("/");
      if (key !== secret || !id || !file) {
        response.writeHead(403).end();
        return;
      }
      const controller = new AbortController();
      response.on("close", () => controller.abort());
      try {
        const result = await serveStream(id, file, request.headers.range ?? null, controller.signal, true);
        response.writeHead(result.status, Object.fromEntries(result.headers));
        if (request.method === "HEAD" || !result.body) {
          void result.body?.cancel();
          response.end();
          return;
        }
        Readable.fromWeb(result.body as NodeWebStream)
          .on("error", () => response.destroy())
          .pipe(response);
      } catch {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Proxy server failed to start"));
      resolve(`http://127.0.0.1:${address.port}/${secret}`);
    });
  });
  return state.server;
}

export async function internalStreamUrl(id: string): Promise<string> {
  return `${await internalServer()}/${id}/${rootFile(id)}`;
}
