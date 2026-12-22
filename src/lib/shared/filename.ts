import { fileTimeToken } from "./time";

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Makes a string safe to use as a Windows (and POSIX) file name, without extension. */
export function sanitizeFileName(name: string, maxLength = 140): string {
  let out = name
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .replace(/^\.+/, "");
  if (Array.from(out).length > maxLength) out = Array.from(out).slice(0, maxLength).join("").trim();
  if (RESERVED.test(out)) out = `${out}_`;
  return out || "video";
}

export interface NameContext {
  title: string;
  uploader?: string | null;
  id?: string | null;
  quality?: string | null;
  start?: number | null;
  end?: number | null;
  clipName?: string | null;
  date?: Date;
}

export const FILENAME_TOKENS = ["{title}", "{uploader}", "{id}", "{quality}", "{date}", "{start}", "{end}", "{clip}"];

export function renderFileName(template: string, ctx: NameContext): string {
  const hasRange = ctx.start !== null && ctx.start !== undefined && ctx.end !== null && ctx.end !== undefined;
  const range = hasRange ? `${fileTimeToken(ctx.start!)}-${fileTimeToken(ctx.end!)}` : "";
  const clip = ctx.clipName ? ` - ${ctx.clipName}` : range ? ` [${range}]` : "";
  const date = (ctx.date ?? new Date()).toISOString().slice(0, 10);
  const values: Record<string, string> = {
    title: ctx.title,
    uploader: ctx.uploader ?? "",
    id: ctx.id ?? "",
    quality: ctx.quality ?? "",
    date,
    start: hasRange ? fileTimeToken(ctx.start!) : "",
    end: hasRange ? fileTimeToken(ctx.end!) : "",
    clip,
  };
  const safeTemplate = template.trim() || "{title}{clip}";
  // Keep the clip suffix intact by truncating the title, never the suffix.
  const titleBudget = Math.max(30, 150 - clip.length);
  values.title = sanitizeFileName(ctx.title, titleBudget);
  const rendered = safeTemplate.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? values[key] : all));
  return sanitizeFileName(rendered, 180);
}
