import fsp from "node:fs/promises";
import os from "node:os";
import type { SystemStatus } from "../shared/types";
import { DEP_NAMES, dependencies } from "./binaries";
import { APP_VERSION, BIN_DIR, DATA_DIR, IS_DESKTOP } from "./env";
import { detectHardwareEncoders } from "./ffmpeg";
import { jobQueue } from "./jobs";
import { getSettings } from "./settings";

export async function systemStatus(): Promise<SystemStatus> {
  await dependencies.detect();
  const settings = await getSettings();
  const ready = DEP_NAMES.every((name) => dependencies.status[name].state === "ready" || !!dependencies.status[name].path);
  let hardwareEncoders: string[] = [];
  if (ready) {
    // Encoder detection runs test encodes once; never make the status request wait long for it.
    hardwareEncoders = await Promise.race([detectHardwareEncoders(), new Promise<string[]>((r) => setTimeout(() => r([]), 1500))]);
  }
  const disk = await fsp.statfs(/*turbopackIgnore: true*/ settings.outputDir).catch(() => null);
  return {
    mode: IS_DESKTOP ? "desktop" : "web",
    platform: process.platform,
    appVersion: APP_VERSION,
    ready,
    deps: structuredClone(dependencies.status),
    hardwareEncoders,
    outputDir: settings.outputDir,
    freeBytes: disk ? disk.bavail * disk.bsize : null,
    lastUpdateCheck: dependencies.lastUpdateCheck,
  };
}

async function reach(url: string): Promise<string> {
  const started = Date.now();
  try {
    const response = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(10_000) });
    return `HTTP ${response.status} in ${Date.now() - started} ms`;
  } catch (error) {
    return `FAILED (${error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : error})`;
  }
}

/** Plain-text report users can attach to bug reports. Secrets are redacted. */
export async function diagnosticsReport(): Promise<string> {
  const status = await systemStatus();
  await jobQueue.ready();
  const settings = await getSettings();
  const redacted = {
    ...settings,
    proxy: settings.proxy ? settings.proxy.replace(/\/\/[^@/]*@/, "//***@") : "",
    cookiesFile: settings.cookiesFile ? "(set)" : "",
  };
  const [github, youtube] = await Promise.all([reach("https://github.com"), reach("https://www.youtube.com")]);
  const lines = [
    `Kesit ${APP_VERSION} diagnostics — ${new Date().toISOString()}`,
    `Mode: ${status.mode}`,
    `OS: ${os.type()} ${os.release()} (${process.platform}/${process.arch}), ${os.cpus().length} CPUs, ${(os.totalmem() / 2 ** 30).toFixed(1)} GB RAM`,
    `Node: ${process.versions.node}`,
    `Data: ${DATA_DIR}`,
    `Tools: ${BIN_DIR}`,
    "",
    ...DEP_NAMES.map((name) => {
      const dep = status.deps[name];
      return `${name}: ${dep.state} ${dep.version ?? ""} [${dep.source ?? "-"}] ${dep.path ?? ""}${dep.error ? ` error=${dep.error}` : ""}`;
    }),
    `Hardware encoders: ${status.hardwareEncoders.join(", ") || "none"}`,
    `Free space: ${status.freeBytes ? (status.freeBytes / 2 ** 30).toFixed(1) + " GB" : "unknown"}`,
    "",
    `github.com: ${github}`,
    `youtube.com: ${youtube}`,
    "",
    `Settings: ${JSON.stringify(redacted, null, 2)}`,
    "",
    "Recent failed jobs:",
    ...jobQueue
      .list()
      .filter((j) => j.status === "failed")
      .slice(0, 5)
      .flatMap((j) => [`--- ${j.createdAt} ${j.sourceUrl}`, `${j.errorCode}: ${j.errorMessage}`, j.log.slice(-2000)]),
  ];
  return lines.join("\n");
}
