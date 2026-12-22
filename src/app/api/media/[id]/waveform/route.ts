import fsp from "node:fs/promises";
import { handle } from "@/lib/server/http";
import { getRecord, waveformImage } from "@/lib/server/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const file = await waveformImage(getRecord((await params).id));
    return new Response(await fsp.readFile(/*turbopackIgnore: true*/ file), {
      headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=3600" },
    });
  });
}
