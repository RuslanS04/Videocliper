import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSchema } from "@/db/ensure";
import { appSettings } from "@/db/schema";
import {
  AUDIO_CONTAINERS,
  DEFAULT_OUTPUT,
  VIDEO_CONTAINERS,
  type OutputOptions,
  type Settings,
} from "../shared/types";
import { AppError } from "../shared/errors";
import { DEFAULT_OUTPUT_DIR, IS_DESKTOP } from "./env";
import { dependencies } from "./binaries";

const KEY = "settings";

export function defaultSettings(): Settings {
  return {
    language: "tr",
    theme: "dark",
    outputDir: DEFAULT_OUTPUT_DIR,
    filenameTemplate: "{title}{clip}",
    concurrency: 2,
    output: { ...DEFAULT_OUTPUT },
    lastVideoContainer: "mp4",
    lastAudioContainer: "mp3",
    cookiesFromBrowser: "",
    cookiesFile: "",
    proxy: "",
    rateLimitMBps: 0,
    ytdlpChannel: "stable",
    autoUpdate: true,
    hardwareAccel: true,
    encodePreset: "balanced",
    notifications: true,
    termsAccepted: false,
  };
}

type Input = Record<string, unknown>;

function oneOf<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}
const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const text = (value: unknown, fallback: string, max = 500) => (typeof value === "string" ? value.slice(0, max) : fallback);

export function sanitizeOutput(input: unknown, base: OutputOptions = DEFAULT_OUTPUT): OutputOptions {
  const o = (input && typeof input === "object" ? input : {}) as Input;
  const quality = o.quality === "best" ? "best" : typeof o.quality === "number" && o.quality >= 100 && o.quality <= 8640 ? o.quality : base.quality;
  const fps = o.fps === "source" ? "source" : typeof o.fps === "number" && o.fps >= 1 && o.fps <= 240 ? o.fps : base.fps;
  const subs = o.subtitles as Input | null | undefined;
  return {
    container: oneOf(o.container, [...VIDEO_CONTAINERS, ...AUDIO_CONTAINERS], base.container),
    quality,
    fps,
    vcodec: oneOf(o.vcodec, ["auto", "h264", "h265", "vp9", "av1"] as const, base.vcodec),
    audioLang: typeof o.audioLang === "string" && /^[\w-]{1,20}$/.test(o.audioLang) ? o.audioLang : o.audioLang === null ? null : base.audioLang,
    audioBitrate: oneOf(o.audioBitrate, ["original", 320, 256, 192, 128, 96, 64] as const, base.audioBitrate),
    cutMode: oneOf(o.cutMode, ["fast", "precise"] as const, base.cutMode),
    removeAudio: bool(o.removeAudio, base.removeAudio),
    normalizeAudio: bool(o.normalizeAudio, base.normalizeAudio),
    fade: bool(o.fade, base.fade),
    aspect: oneOf(o.aspect, ["original", "9:16", "1:1", "4:5", "16:9"] as const, base.aspect),
    aspectFit: oneOf(o.aspectFit, ["crop", "blur", "pad"] as const, base.aspectFit),
    subtitles:
      subs && typeof subs.lang === "string" && /^[\w.-]{1,30}$/.test(subs.lang)
        ? { lang: subs.lang, auto: bool(subs.auto, false), mode: oneOf(subs.mode, ["file", "embed", "burn"] as const, "file") }
        : subs === undefined
          ? base.subtitles
          : null,
  };
}

function sanitizeSettings(input: Input, base: Settings): Settings {
  const template = text(input.filenameTemplate, base.filenameTemplate, 120).trim();
  return {
    language: oneOf(input.language, ["tr", "en"] as const, base.language),
    theme: oneOf(input.theme, ["dark", "light", "system"] as const, base.theme),
    outputDir: text(input.outputDir, base.outputDir, 1000) || base.outputDir,
    filenameTemplate: template || "{title}{clip}",
    concurrency: typeof input.concurrency === "number" ? Math.min(6, Math.max(1, Math.round(input.concurrency))) : base.concurrency,
    output: input.output ? sanitizeOutput(input.output, base.output) : base.output,
    lastVideoContainer: oneOf(input.lastVideoContainer, VIDEO_CONTAINERS, base.lastVideoContainer),
    lastAudioContainer: oneOf(input.lastAudioContainer, AUDIO_CONTAINERS, base.lastAudioContainer),
    cookiesFromBrowser: oneOf(
      input.cookiesFromBrowser,
      ["", "chrome", "edge", "firefox", "brave", "opera", "vivaldi", "chromium"] as const,
      base.cookiesFromBrowser,
    ),
    cookiesFile: text(input.cookiesFile, base.cookiesFile, 1000),
    proxy: text(input.proxy, base.proxy).trim(),
    rateLimitMBps: typeof input.rateLimitMBps === "number" ? Math.min(1000, Math.max(0, input.rateLimitMBps)) : base.rateLimitMBps,
    ytdlpChannel: oneOf(input.ytdlpChannel, ["stable", "nightly"] as const, base.ytdlpChannel),
    autoUpdate: bool(input.autoUpdate, base.autoUpdate),
    hardwareAccel: bool(input.hardwareAccel, base.hardwareAccel),
    encodePreset: oneOf(input.encodePreset, ["fast", "balanced", "quality"] as const, base.encodePreset),
    notifications: bool(input.notifications, base.notifications),
    termsAccepted: bool(input.termsAccepted, base.termsAccepted),
  };
}

/** Server/preview mode never lets clients point the server at arbitrary files, folders or proxies. */
function restrictForWeb(settings: Settings): Settings {
  if (IS_DESKTOP) return settings;
  return { ...settings, outputDir: DEFAULT_OUTPUT_DIR, cookiesFile: "", cookiesFromBrowser: "", proxy: "" };
}

const g = globalThis as typeof globalThis & { __kesitSettings?: Settings | null };

export async function getSettings(): Promise<Settings> {
  if (g.__kesitSettings) return g.__kesitSettings;
  await ensureSchema();
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  const settings = restrictForWeb(sanitizeSettings((row?.value ?? {}) as Input, defaultSettings()));
  dependencies.setChannel(settings.ytdlpChannel);
  g.__kesitSettings = settings;
  return settings;
}

export async function updateSettings(patch: unknown): Promise<Settings> {
  if (!patch || typeof patch !== "object") throw new AppError("INVALID_INPUT", "Invalid settings");
  const current = await getSettings();
  const next = restrictForWeb(sanitizeSettings(patch as Input, current));
  if (next.outputDir !== current.outputDir) {
    if (!path.isAbsolute(next.outputDir)) throw new AppError("INVALID_INPUT", "The output folder must be an absolute path");
    try {
      fs.mkdirSync(/*turbopackIgnore: true*/ next.outputDir, { recursive: true });
      fs.accessSync(/*turbopackIgnore: true*/ next.outputDir, fs.constants.W_OK);
    } catch {
      throw new AppError("PERMISSION", "The output folder is not writable");
    }
  }
  await db
    .insert(appSettings)
    .values({ key: KEY, value: next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: next, updatedAt: new Date() } });
  dependencies.setChannel(next.ytdlpChannel);
  g.__kesitSettings = next;
  return next;
}
