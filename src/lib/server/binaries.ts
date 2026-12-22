import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { AppError } from "../shared/errors";
import type { DepName, DepStatus } from "../shared/types";
import { BIN_DIR, ensureDir, exeName, IS_DESKTOP, IS_WINDOWS } from "./env";
import { run } from "./process";

/**
 * Installs and updates the external tools (yt-dlp, FFmpeg, Deno) into the app data folder.
 * Downloads come from the projects' official GitHub releases and are SHA-256 verified.
 */

const GITHUB = "https://github.com";
export const DEP_NAMES: DepName[] = ["ytdlp", "ffmpeg", "deno"];

interface ManifestEntry {
  version: string;
  checksum?: string;
  channel?: "stable" | "nightly";
  installedAt: string;
}
type Manifest = Partial<Record<DepName, ManifestEntry>> & { lastUpdateCheck?: string };

function ytdlpAsset(): string | null {
  const arm = process.arch === "arm64";
  if (IS_WINDOWS) return arm ? "yt-dlp_arm64.exe" : "yt-dlp.exe";
  if (process.platform === "linux") return arm ? "yt-dlp_linux_aarch64" : "yt-dlp_linux";
  if (process.platform === "darwin") return "yt-dlp_macos";
  return null;
}

function ffmpegAsset(): string | null {
  const arm = process.arch === "arm64";
  if (IS_WINDOWS) return `ffmpeg-master-latest-${arm ? "winarm64" : "win64"}-gpl-shared.zip`;
  if (process.platform === "linux") return `ffmpeg-master-latest-${arm ? "linuxarm64" : "linux64"}-gpl.tar.xz`;
  return null;
}

function denoAsset(): string | null {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (IS_WINDOWS) return `deno-${arch}-pc-windows-msvc.zip`;
  if (process.platform === "linux") return `deno-${arch}-unknown-linux-gnu.zip`;
  if (process.platform === "darwin") return `deno-${arch}-apple-darwin.zip`;
  return null;
}

async function latestTag(repo: string): Promise<string> {
  const response = await fetch(`${GITHUB}/${repo}/releases/latest`, {
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  const tag = response.headers.get("location")?.match(/\/releases\/tag\/([^/?#]+)/)?.[1];
  if (!tag) throw new AppError("NETWORK", `Could not resolve the latest release of ${repo}`);
  return decodeURIComponent(tag);
}

async function findChecksum(url: string, fileName: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new AppError("NETWORK", `Checksum download failed (HTTP ${response.status})`);
  const text = await response.text();
  for (const line of text.split("\n")) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (match && path.basename(match[2].trim()) === fileName) return match[1].toLowerCase();
  }
  // Single-file checksum (Deno publishes PowerShell Get-FileHash output on Windows).
  const all = text.match(/\b[a-f0-9]{64}\b/gi);
  if (all?.length === 1) return all[0].toLowerCase();
  throw new AppError("DEPENDENCY", `No checksum published for ${fileName}`);
}

async function download(url: string, destination: string, onProgress: (fraction: number | null) => void) {
  const controller = new AbortController();
  let stall = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(url, { redirect: "follow", signal: controller.signal });
    if (!response.ok || !response.body) throw new AppError("NETWORK", `Download failed (HTTP ${response.status})`);
    const total = Number(response.headers.get("content-length")) || null;
    const hash = crypto.createHash("sha256");
    let received = 0;
    let lastReport = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        clearTimeout(stall);
        stall = setTimeout(() => controller.abort(), 60_000);
        hash.update(chunk);
        received += chunk.length;
        if (Date.now() - lastReport > 250) {
          lastReport = Date.now();
          onProgress(total ? received / total : null);
        }
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as WebReadableStream), meter, fs.createWriteStream(/*turbopackIgnore: true*/ destination));
    return hash.digest("hex");
  } finally {
    clearTimeout(stall);
  }
}

/** Extracts selected entries (flattened to their base name, so no path traversal is possible). */
function unzip(archive: string, directory: string, select: (name: string) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    yauzl.open(archive, { lazyEntries: true }, (openError, zip) => {
      if (openError || !zip) return reject(openError);
      zip.on("entry", (entry: yauzl.Entry) => {
        if (entry.fileName.endsWith("/") || !select(entry.fileName)) return zip.readEntry();
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return reject(streamError);
          const target = path.join(/*turbopackIgnore: true*/ directory, path.basename(entry.fileName));
          pipeline(stream, fs.createWriteStream(/*turbopackIgnore: true*/ target)).then(() => zip.readEntry(), reject);
        });
      });
      zip.on("end", resolve);
      zip.on("error", reject);
      zip.readEntry();
    });
  });
}

function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(/*turbopackIgnore: true*/ dir, exeName(name));
    if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) return candidate;
  }
  return null;
}

async function readVersion(name: DepName, executable: string): Promise<string | null> {
  try {
    const args = name === "ffmpeg" ? ["-hide_banner", "-version"] : ["--version"];
    const result = await run(executable, args, { timeoutMs: 60_000 });
    if (result.code !== 0) return null;
    const text = result.stdout.trim();
    if (name === "ytdlp") return text.split(/\s+/)[0] ?? null;
    const match = text.match(name === "ffmpeg" ? /ffmpeg version (\S+)/ : /deno (\S+)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

async function replace(source: string, target: string) {
  const old = `${target}.old`;
  await fsp.rm(/*turbopackIgnore: true*/ old, { recursive: true, force: true }).catch(() => {});
  if (fs.existsSync(/*turbopackIgnore: true*/ target)) await fsp.rename(/*turbopackIgnore: true*/ target, old);
  await fsp.rename(/*turbopackIgnore: true*/ source, target);
  await fsp.rm(/*turbopackIgnore: true*/ old, { recursive: true, force: true }).catch(() => {});
}

const emptyStatus = (): DepStatus => ({
  state: "checking",
  version: null,
  latest: null,
  source: null,
  path: null,
  progress: null,
  error: null,
});

class DependencyManager {
  readonly status: Record<DepName, DepStatus> = { ytdlp: emptyStatus(), ffmpeg: emptyStatus(), deno: emptyStatus() };
  private listeners = new Set<() => void>();
  private tasks = new Map<DepName, Promise<void>>();
  private detection: Promise<void> | null = null;
  private manifest: Manifest = {};
  private channel: "stable" | "nightly" = "stable";

  get lastUpdateCheck(): string | null {
    return this.manifest.lastUpdateCheck ?? null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(name: DepName, patch: Partial<DepStatus>) {
    Object.assign(this.status[name], patch);
    for (const listener of this.listeners) listener();
  }

  private managedPath(name: DepName): string {
    if (name === "ytdlp") return path.join(/*turbopackIgnore: true*/ BIN_DIR, exeName("yt-dlp"));
    if (name === "ffmpeg") return path.join(/*turbopackIgnore: true*/ BIN_DIR, "ffmpeg", exeName("ffmpeg"));
    return path.join(/*turbopackIgnore: true*/ BIN_DIR, exeName("deno"));
  }

  private async saveManifest() {
    ensureDir(BIN_DIR);
    await fsp.writeFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ BIN_DIR, "manifest.json"), JSON.stringify(this.manifest, null, 2));
  }

  detect(): Promise<void> {
    this.detection ??= (async () => {
      try {
        const raw = await fsp.readFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ BIN_DIR, "manifest.json"), "utf8");
        this.manifest = JSON.parse(raw) as Manifest;
      } catch {
        this.manifest = {};
      }
      await Promise.all(DEP_NAMES.map((name) => this.detectOne(name)));
    })();
    return this.detection;
  }

  private async detectOne(name: DepName) {
    const managed = this.managedPath(name);
    if (fs.existsSync(/*turbopackIgnore: true*/ managed)) {
      const version = await readVersion(name, managed);
      if (version) return this.set(name, { state: "ready", version, source: "managed", path: managed, error: null });
    }
    const system = findOnPath(name === "ytdlp" ? "yt-dlp" : name);
    const usable = system && (name !== "ffmpeg" || findOnPath("ffprobe"));
    // A system yt-dlp from a distro package is often outdated; prefer a managed download for it.
    if (usable && name !== "ytdlp") {
      const version = await readVersion(name, system);
      if (version) return this.set(name, { state: "ready", version, source: "system", path: system, error: null });
    }
    // Server/preview mode can run yt-dlp's JavaScript challenges with the Node runtime itself.
    if (name === "deno" && !IS_DESKTOP && Number(process.versions.node.split(".")[0]) >= 22) {
      return this.set(name, {
        state: "ready",
        version: `node ${process.versions.node}`,
        source: "runtime",
        path: process.execPath,
        error: null,
      });
    }
    this.set(name, { state: "missing", version: null, source: null, path: null });
  }

  async ensure(name: DepName): Promise<void> {
    await this.detect();
    if (this.status[name].state === "ready") return;
    await this.install(name);
  }

  async ensureAll(): Promise<void> {
    await this.detect();
    const results = await Promise.allSettled(DEP_NAMES.map((name) => this.ensure(name)));
    const failed = results.find((r) => r.status === "rejected");
    if (failed && failed.status === "rejected") throw failed.reason;
  }

  setChannel(channel: "stable" | "nightly") {
    this.channel = channel;
  }

  install(name: DepName): Promise<void> {
    let task = this.tasks.get(name);
    if (!task) {
      task = this.performInstall(name)
        .catch(async (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          // Keep a previously working copy usable when an update fails.
          const managed = this.managedPath(name);
          const version = fs.existsSync(/*turbopackIgnore: true*/ managed) ? await readVersion(name, managed) : null;
          if (version) this.set(name, { state: "ready", version, source: "managed", path: managed, error: message, progress: null });
          else this.set(name, { state: "error", error: message, progress: null });
          throw new AppError("DEPENDENCY", `${name}: ${message}`);
        })
        .finally(() => this.tasks.delete(name));
      this.tasks.set(name, task);
    }
    return task;
  }

  private async performInstall(name: DepName) {
    ensureDir(BIN_DIR);
    this.set(name, { state: "downloading", progress: 0, error: null });
    const report = (fraction: number | null) => this.set(name, { progress: fraction });
    const staging = await fsp.mkdtemp(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ BIN_DIR, `.install-${name}-`));
    try {
      let entry: ManifestEntry;
      if (name === "ytdlp") {
        const asset = ytdlpAsset();
        if (!asset) throw new Error("Unsupported platform");
        const repo = this.channel === "nightly" ? "yt-dlp/yt-dlp-nightly-builds" : "yt-dlp/yt-dlp";
        const tag = await latestTag(repo);
        const base = `${GITHUB}/${repo}/releases/download/${tag}`;
        const expected = await findChecksum(`${base}/SHA2-256SUMS`, asset);
        const file = path.join(/*turbopackIgnore: true*/ staging, asset);
        const actual = await download(`${base}/${asset}`, file, report);
        if (actual !== expected) throw new Error("Checksum mismatch for yt-dlp");
        await fsp.chmod(/*turbopackIgnore: true*/ file, 0o755);
        this.set(name, { state: "installing", progress: null });
        await replace(file, this.managedPath(name));
        entry = { version: tag, channel: this.channel, installedAt: new Date().toISOString() };
      } else if (name === "ffmpeg") {
        const asset = ffmpegAsset();
        if (!asset) throw new Error("Please install FFmpeg with your package manager (e.g. brew install ffmpeg)");
        const base = `${GITHUB}/yt-dlp/FFmpeg-Builds/releases/download/latest`;
        const expected = await findChecksum(`${base}/checksums.sha256`, asset);
        const file = path.join(/*turbopackIgnore: true*/ staging, asset);
        const actual = await download(`${base}/${asset}`, file, report);
        if (actual !== expected) throw new Error("Checksum mismatch for FFmpeg");
        this.set(name, { state: "installing", progress: null });
        const unpacked = path.join(/*turbopackIgnore: true*/ staging, "out");
        await fsp.mkdir(/*turbopackIgnore: true*/ unpacked);
        if (asset.endsWith(".zip")) {
          await unzip(file, unpacked, (n) => /\/bin\/[^/]+\.(exe|dll)$/i.test(n) && !/ffplay/i.test(n));
        } else {
          const result = await run(
            "tar",
            ["-xJf", file, "-C", unpacked, "--strip-components=2", "--wildcards", "*/bin/ffmpeg", "*/bin/ffprobe"],
            { timeoutMs: 600_000 },
          );
          if (result.code !== 0) throw new Error(`Extraction failed: ${result.stderr.slice(-300)}`);
        }
        await replace(unpacked, path.dirname(this.managedPath(name)));
        const version = (await readVersion(name, this.managedPath(name))) ?? "latest";
        entry = { version, checksum: expected, installedAt: new Date().toISOString() };
      } else {
        const asset = denoAsset();
        if (!asset) throw new Error("Unsupported platform");
        const tag = await latestTag("denoland/deno");
        const base = `${GITHUB}/denoland/deno/releases/download/${tag}`;
        const expected = await findChecksum(`${base}/${asset}.sha256sum`, asset);
        const file = path.join(/*turbopackIgnore: true*/ staging, asset);
        const actual = await download(`${base}/${asset}`, file, report);
        if (actual !== expected) throw new Error("Checksum mismatch for Deno");
        this.set(name, { state: "installing", progress: null });
        await unzip(file, staging, (n) => /(^|\/)deno(\.exe)?$/i.test(n));
        const binary = path.join(/*turbopackIgnore: true*/ staging, exeName("deno"));
        await fsp.chmod(/*turbopackIgnore: true*/ binary, 0o755);
        await replace(binary, this.managedPath(name));
        entry = { version: tag, installedAt: new Date().toISOString() };
      }
      const version = await readVersion(name, this.managedPath(name));
      if (!version) throw new Error("The downloaded program could not be started");
      this.manifest[name] = entry;
      await this.saveManifest();
      this.set(name, { state: "ready", version, latest: entry.version, source: "managed", path: this.managedPath(name), progress: null });
    } finally {
      await fsp.rm(/*turbopackIgnore: true*/ staging, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async latestFor(name: DepName): Promise<{ version: string; stale: boolean }> {
    const installed = this.manifest[name];
    if (name === "ffmpeg") {
      const asset = ffmpegAsset();
      if (!asset) return { version: this.status.ffmpeg.version ?? "", stale: false };
      const checksum = await findChecksum(`${GITHUB}/yt-dlp/FFmpeg-Builds/releases/download/latest/checksums.sha256`, asset);
      const stale = installed?.checksum !== checksum;
      return { version: stale ? "latest" : (installed?.version ?? ""), stale };
    }
    const repo =
      name === "deno" ? "denoland/deno" : this.channel === "nightly" ? "yt-dlp/yt-dlp-nightly-builds" : "yt-dlp/yt-dlp";
    const tag = await latestTag(repo);
    const stale = installed?.version !== tag || (name === "ytdlp" && (installed?.channel ?? "stable") !== this.channel);
    return { version: tag, stale };
  }

  /**
   * Checks for newer releases of managed tools and optionally installs them.
   * FFmpeg publishes daily snapshots, so automatic mode only refreshes it monthly.
   */
  async checkUpdates(options: { apply: boolean; automatic?: boolean }): Promise<void> {
    await this.detect();
    let failure: unknown = null;
    for (const name of DEP_NAMES) {
      if (this.status[name].source !== "managed") continue;
      try {
        const { version, stale } = await this.latestFor(name);
        this.set(name, { latest: version, error: null });
        const age = Date.now() - Date.parse(this.manifest[name]?.installedAt ?? "1970-01-01");
        const skip = options.automatic && name === "ffmpeg" && age < 30 * 86_400_000;
        if (stale && options.apply && !skip) await this.install(name);
      } catch (error) {
        failure = error;
      }
    }
    if (failure) throw failure;
    this.manifest.lastUpdateCheck = new Date().toISOString();
    await this.saveManifest();
    for (const listener of this.listeners) listener();
  }

  paths() {
    const get = (name: DepName) => {
      const status = this.status[name];
      if (status.state !== "ready" && !(status.path && status.state !== "error")) {
        throw new AppError("DEPENDENCY", `${name} is not installed yet`);
      }
      return status.path!;
    };
    const ffmpeg = get("ffmpeg");
    const deno = this.status.deno;
    const ffmpegDir = path.dirname(ffmpeg);
    return {
      ytdlp: get("ytdlp"),
      ffmpeg,
      ffprobe: path.join(/*turbopackIgnore: true*/ ffmpegDir, exeName("ffprobe")),
      ffmpegDir,
      jsRuntime: deno.path ? `${deno.source === "runtime" ? "node" : "deno"}:${deno.path}` : null,
    };
  }
}

const g = globalThis as typeof globalThis & { __kesitDeps?: DependencyManager };
export const dependencies = (g.__kesitDeps ??= new DependencyManager());
