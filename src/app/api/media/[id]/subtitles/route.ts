import { contentDisposition, handle } from "@/lib/server/http";
import { cuesFor, getRecord } from "@/lib/server/media";
import { AppError } from "@/lib/shared/errors";
import { sanitizeFileName } from "@/lib/shared/filename";
import { cuesInRange, toSrt } from "@/lib/shared/subtitles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cues as JSON, or (?download=1) an SRT file retimed to the selected range. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const record = getRecord((await params).id);
    const query = new URL(request.url).searchParams;
    const lang = query.get("lang") ?? "";
    if (!record.info.subtitles.some((s) => s.lang === lang)) throw new AppError("UNAVAILABLE", "These subtitles are not available");
    let cues = await cuesFor(record, lang, query.get("auto") === "1");
    if (query.get("download") !== "1") return Response.json({ cues });
    const start = Number(query.get("start") ?? NaN);
    const end = Number(query.get("end") ?? NaN);
    if (Number.isFinite(start) && Number.isFinite(end)) cues = cuesInRange(cues, start, end);
    const name = `${sanitizeFileName(record.info.title, 100)}.${lang}.srt`;
    return new Response(toSrt(cues), {
      headers: { "Content-Type": "application/x-subrip; charset=utf-8", "Content-Disposition": contentDisposition(name) },
    });
  });
}
