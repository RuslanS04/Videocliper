import { dependencies } from "@/lib/server/binaries";
import { jobQueue } from "@/lib/server/jobs";
import { systemStatus } from "@/lib/server/system";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Server-sent events: job progress and dependency installation status. */
export async function GET(request: Request) {
  await jobQueue.ready();
  const encoder = new TextEncoder();
  let close = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (data: unknown) => {
        if (open) controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };
      let systemTimer: NodeJS.Timeout | null = null;
      const sendSystem = () => {
        systemTimer ??= setTimeout(async () => {
          systemTimer = null;
          send({ type: "system", status: await systemStatus().catch(() => null) });
        }, 300);
      };
      send({ type: "snapshot", jobs: jobQueue.list() });
      sendSystem();
      const offJobs = jobQueue.subscribe(send);
      const offDeps = dependencies.subscribe(sendSystem);
      const ping = setInterval(() => send({ type: "ping" }), 15_000);
      close = () => {
        if (!open) return;
        open = false;
        offJobs();
        offDeps();
        clearInterval(ping);
        if (systemTimer) clearTimeout(systemTimer);
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      };
      request.signal.addEventListener("abort", () => close(), { once: true });
    },
    cancel() {
      close();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
