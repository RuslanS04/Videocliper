import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeWebStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { ensureDir, UPLOAD_DIR } from "@/lib/server/env";
import { handle } from "@/lib/server/http";
import { openLocalFile } from "@/lib/server/media";
import { AppError } from "@/lib/shared/errors";
import { sanitizeFileName } from "@/lib/shared/filename";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 4 * 1024 ** 3;

// Excluded from the proxy matcher so large bodies are streamed, not buffered; the token is checked here.
export async function POST(request: Request) {
  return handle(async () => {
    const token = process.env.KESIT_TOKEN;
    if (token && !request.headers.get("cookie")?.includes(`kesit_token=${token}`)) {
      return new Response("Forbidden", { status: 403 });
    }
    const name = new URL(request.url).searchParams.get("name") ?? "video";
    const ext = path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 6);
    if (!request.body) throw new AppError("INVALID_INPUT", "Empty upload");
    const directory = ensureDir(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, crypto.randomUUID()));
    const target = path.join(/*turbopackIgnore: true*/ directory, `${sanitizeFileName(path.basename(name, ext))}${ext}`);
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        callback(size > MAX_BYTES ? new AppError("INVALID_INPUT", "Files up to 4 GB can be uploaded") : null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(request.body as NodeWebStream), limit, fs.createWriteStream(/*turbopackIgnore: true*/ target));
      return Response.json((await openLocalFile(target, path.basename(name))).info);
    } catch (error) {
      await fsp.rm(/*turbopackIgnore: true*/ directory, { recursive: true, force: true });
      throw error;
    }
  });
}
