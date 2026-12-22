import path from "node:path";
import { fileResponse, handle } from "@/lib/server/http";
import { listReleases, RELEASE_DIR } from "@/lib/server/releases";
import { AppError } from "@/lib/shared/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  return handle(async () => {
    const { name } = await params;
    if (!(await listReleases()).some((f) => f.name === name)) throw new AppError("NOT_FOUND", "Release not found");
    return fileResponse(path.join(/*turbopackIgnore: true*/ RELEASE_DIR, name), request, { downloadName: name });
  });
}
