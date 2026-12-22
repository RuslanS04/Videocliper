import { handle } from "@/lib/server/http";
import { serveStream } from "@/lib/server/stream-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ stream: string; file: string }> }) {
  return handle(async () => {
    const { stream, file } = await params;
    return serveStream(stream, file, request.headers.get("range"), request.signal);
  });
}
