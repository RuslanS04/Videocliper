import fsp from "node:fs/promises";
import { handle } from "@/lib/server/http";
import { frameAt, getRecord } from "@/lib/server/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const record = getRecord((await params).id);
    const time = Number(new URL(request.url).searchParams.get("t")) || 0;
    const file = await frameAt(record, time);
    return new Response(await fsp.readFile(/*turbopackIgnore: true*/ file), {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" },
    });
  });
}
