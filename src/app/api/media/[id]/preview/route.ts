import { handle } from "@/lib/server/http";
import { generatePreview, getRecord } from "@/lib/server/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const record = getRecord((await params).id);
    await generatePreview(record, request.signal);
    return Response.json({ url: `/api/media/${record.info.id}/file?preview=1` });
  });
}
