import { handle } from "@/lib/server/http";
import { getRecord } from "@/lib/server/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => Response.json(getRecord((await params).id).info));
}
