import { handle } from "@/lib/server/http";
import { diagnosticsReport } from "@/lib/server/system";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => new Response(await diagnosticsReport(), { headers: { "Content-Type": "text/plain; charset=utf-8" } }));
}
