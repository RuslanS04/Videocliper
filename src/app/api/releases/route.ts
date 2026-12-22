import { handle } from "@/lib/server/http";
import { listReleases } from "@/lib/server/releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => Response.json({ files: await listReleases() }));
}
