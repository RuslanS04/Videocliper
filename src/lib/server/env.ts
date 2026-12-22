import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const IS_DESKTOP = process.env.KESIT_DESKTOP === "1";
export const IS_WINDOWS = process.platform === "win32";
export const APP_VERSION = process.env.KESIT_VERSION || "1.0.0";

// In web/preview mode everything lives in the OS temp directory; the desktop shell passes userData.
export const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.KESIT_DATA_DIR || path.join(/*turbopackIgnore: true*/ os.tmpdir(), "kesit-data"));
export const BIN_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.KESIT_BIN_DIR || path.join(/*turbopackIgnore: true*/ DATA_DIR, "bin"));
export const TEMP_DIR = path.join(/*turbopackIgnore: true*/ DATA_DIR, "temp");
export const UPLOAD_DIR = path.join(/*turbopackIgnore: true*/ DATA_DIR, "uploads");
export const CACHE_DIR = path.join(/*turbopackIgnore: true*/ DATA_DIR, "cache");
export const DEFAULT_OUTPUT_DIR = path.resolve(
  /*turbopackIgnore: true*/ process.env.KESIT_DOWNLOADS_DIR || path.join(/*turbopackIgnore: true*/ DATA_DIR, "downloads"),
);

export function ensureDir(dir: string): string {
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  return dir;
}

export function exeName(name: string): string {
  return IS_WINDOWS ? `${name}.exe` : name;
}
