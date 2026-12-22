import { handle, readJson } from "@/lib/server/http";
import { jobQueue } from "@/lib/server/jobs";
import type { JobRequest } from "@/lib/shared/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    await jobQueue.ready();
    return Response.json({ jobs: jobQueue.list() });
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const { requests } = await readJson(request);
    return Response.json({ jobs: await jobQueue.add(requests as JobRequest[]) }, { status: 201 });
  });
}

/** Clears finished entries from the history (files are kept). */
export async function DELETE() {
  return handle(async () => {
    await jobQueue.clearFinished();
    return Response.json({ ok: true });
  });
}
