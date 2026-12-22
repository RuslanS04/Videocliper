import fsp from "node:fs/promises";
import path from "node:path";
import type { ReleaseFile } from "../shared/types";
import { IS_DESKTOP } from "./env";

export const RELEASE_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), "release");

/** Windows builds produced by `node scripts/build-desktop.mjs`, offered for download in web mode. */
export async function listReleases(): Promise<ReleaseFile[]> {
  if (IS_DESKTOP) return [];
  const names = await fsp.readdir(/*turbopackIgnore: true*/ RELEASE_DIR).catch(() => [] as string[]);
  const files: ReleaseFile[] = [];
  for (const name of names.filter((n) => n.endsWith(".exe")).sort()) {
    const stat = await fsp.stat(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ RELEASE_DIR, name));
    files.push({ name, size: stat.size, kind: /setup/i.test(name) ? "installer" : /portable/i.test(name) ? "portable" : "other" });
  }
  return files;
}
