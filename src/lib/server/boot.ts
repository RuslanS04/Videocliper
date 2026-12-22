import fsp from "node:fs/promises";
import path from "node:path";
import { dependencies } from "./binaries";
import { DEFAULT_OUTPUT_DIR, IS_DESKTOP, TEMP_DIR, UPLOAD_DIR } from "./env";
import { jobQueue } from "./jobs";
import { getSettings } from "./settings";
import { configureUpstream } from "./stream-proxy";

const DAY = 86_400_000;

async function removeOlderThan(directory: string, age: number) {
  const entries = await fsp.readdir(/*turbopackIgnore: true*/ directory).catch(() => [] as string[]);
  for (const entry of entries) {
    const file = path.join(/*turbopackIgnore: true*/ directory, entry);
    const stat = await fsp.stat(/*turbopackIgnore: true*/ file).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > age) await fsp.rm(/*turbopackIgnore: true*/ file, { recursive: true, force: true }).catch(() => {});
  }
}

async function cleanup() {
  await fsp.rm(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ TEMP_DIR, "jobs"), { recursive: true, force: true }).catch(() => {});
  for (const sub of ["info", "frames", "subs", "preview", "thumbs"]) await removeOlderThan(path.join(/*turbopackIgnore: true*/ TEMP_DIR, sub), DAY);
  if (!IS_DESKTOP) {
    // The hosted preview keeps files only for a day.
    await removeOlderThan(UPLOAD_DIR, DAY);
    await removeOlderThan(DEFAULT_OUTPUT_DIR, DAY);
  }
}

async function autoUpdate() {
  const settings = await getSettings();
  if (!settings.autoUpdate) return;
  const last = Date.parse(dependencies.lastUpdateCheck ?? "1970-01-01");
  if (Date.now() - last < 20 * 3600_000) return;
  await dependencies.checkUpdates({ apply: true, automatic: true }).catch((error) => console.warn("[kesit] update check failed", String(error)));
}

const g = globalThis as typeof globalThis & { __kesitBooted?: boolean };

export async function boot() {
  if (g.__kesitBooted) return;
  g.__kesitBooted = true;
  try {
    const settings = await getSettings();
    configureUpstream(settings);
    await cleanup();
    await jobQueue.ready();
    // Install missing tools in the background; the UI shows progress.
    void dependencies
      .ensureAll()
      .then(autoUpdate)
      .catch((error) => console.error("[kesit] dependency setup failed:", String(error)));
    setInterval(() => void autoUpdate(), 6 * 3600_000).unref();
  } catch (error) {
    g.__kesitBooted = false;
    console.error("[kesit] startup failed", error);
  }
}
