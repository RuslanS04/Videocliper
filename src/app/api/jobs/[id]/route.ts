import { handle, readJson } from "@/lib/server/http";
import { jobQueue } from "@/lib/server/jobs";
import { AppError } from "@/lib/shared/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Context) {
  return handle(async () => {
    const { id } = await params;
    const { action } = await readJson(request);
    if (action === "cancel") await jobQueue.cancel(id);
    else if (action === "retry") await jobQueue.retry(id);
    else throw new AppError("INVALID_INPUT", "Unknown action");
    return Response.json({ job: jobQueue.get(id) });
  });
}

export async function DELETE(request: Request, { params }: Context) {
  return handle(async () => {
    const { id } = await params;
    await jobQueue.remove(id, new URL(request.url).searchParams.get("file") === "1");
    return Response.json({ ok: true });
  });
}
