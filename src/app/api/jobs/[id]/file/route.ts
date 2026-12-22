import { fileResponse, handle } from "@/lib/server/http";
import { jobQueue } from "@/lib/server/jobs";
import { AppError } from "@/lib/shared/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    await jobQueue.ready();
    const job = jobQueue.get((await params).id);
    if (job.status !== "completed" || !job.outputPath) throw new AppError("NOT_FOUND", "This download is not finished");
    return fileResponse(job.outputPath, request, { downloadName: job.outputName ?? "download" });
  });
}
