import { handle, readJson } from "@/lib/server/http";
import { jobQueue } from "@/lib/server/jobs";
import { getSettings, updateSettings } from "@/lib/server/settings";
import { configureUpstream } from "@/lib/server/stream-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => Response.json(await getSettings()));
}

export async function PUT(request: Request) {
  return handle(async () => {
    const settings = await updateSettings(await readJson(request));
    jobQueue.setConcurrency(settings.concurrency);
    configureUpstream(settings);
    return Response.json(settings);
  });
}
