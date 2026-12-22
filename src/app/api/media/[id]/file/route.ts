import { fileResponse, handle } from "@/lib/server/http";
import { getRecord } from "@/lib/server/media";
import { AppError } from "@/lib/shared/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const record = getRecord((await params).id);
    const preview = new URL(request.url).searchParams.get("preview") === "1";
    const file = preview ? record.previewFile : record.info.sourceType === "local" ? record.info.url : null;
    if (!file) throw new AppError("NOT_FOUND", "No file for this media");
    return fileResponse(file, request);
  });
}
