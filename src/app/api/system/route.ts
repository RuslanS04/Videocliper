import { DEP_NAMES, dependencies } from "@/lib/server/binaries";
import { IS_DESKTOP } from "@/lib/server/env";
import { handle, readJson } from "@/lib/server/http";
import { jobQueue } from "@/lib/server/jobs";
import { killAllChildren } from "@/lib/server/process";
import { systemStatus } from "@/lib/server/system";
import { AppError } from "@/lib/shared/errors";
import type { DepName } from "@/lib/shared/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => Response.json(await systemStatus()));
}

export async function POST(request: Request) {
  return handle(async () => {
    const body = await readJson(request);
    if (body.action === "install") {
      const name = body.name as DepName | undefined;
      // Runs in the background; progress is reported through /api/events.
      void (name && DEP_NAMES.includes(name) ? dependencies.install(name) : dependencies.ensureAll()).catch((e) =>
        console.error("[kesit] install failed", String(e)),
      );
    } else if (body.action === "checkUpdates") {
      await dependencies.ensureAll();
      await dependencies.checkUpdates({ apply: true });
    } else if (body.action === "shutdown" && IS_DESKTOP) {
      await jobQueue.shutdown();
      killAllChildren();
    } else {
      throw new AppError("INVALID_INPUT", "Unknown action");
    }
    return Response.json(await systemStatus());
  });
}
