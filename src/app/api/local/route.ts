import { IS_DESKTOP } from "@/lib/server/env";
import { handle, readJson } from "@/lib/server/http";
import { openLocalFile } from "@/lib/server/media";
import { AppError } from "@/lib/shared/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Desktop only: open a file by path (no copy is made). */
export async function POST(request: Request) {
  return handle(async () => {
    if (!IS_DESKTOP) throw new AppError("INVALID_INPUT", "Upload the file instead");
    const { path } = await readJson(request);
    if (typeof path !== "string" || !path) throw new AppError("INVALID_INPUT", "Missing file path");
    return Response.json((await openLocalFile(path)).info);
  });
}
