import { handle, readJson } from "@/lib/server/http";
import { analyzeUrl } from "@/lib/server/media";
import { AppError } from "@/lib/shared/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handle(async () => {
    const { url } = await readJson(request);
    if (typeof url !== "string" || !url.trim() || url.length > 4000) throw new AppError("INVALID_URL", "Please enter a video link");
    return Response.json(await analyzeUrl(url, request.signal));
  });
}
