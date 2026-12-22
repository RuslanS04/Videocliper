import { normalizeCodec, qualityOf } from "../shared/formats";
import type { AudioTrack, Chapter, SourceFormat, SubtitleTrack } from "../shared/types";

/** Subset of yt-dlp's info JSON that the app relies on. */
export interface RawFormat {
  format_id?: string;
  url?: string;
  manifest_url?: string;
  ext?: string;
  protocol?: string;
  vcodec?: string | null;
  acodec?: string | null;
  width?: number | null;
  height?: number | null;
  resolution?: string | null;
  fps?: number | null;
  tbr?: number | null;
  vbr?: number | null;
  abr?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  language?: string | null;
  language_preference?: number | null;
  format_note?: string | null;
  dynamic_range?: string | null;
  video_ext?: string | null;
  audio_ext?: string | null;
  has_drm?: boolean | string | null;
  http_headers?: Record<string, string>;
  cookies?: string | null;
}

export interface RawInfo extends RawFormat {
  _type?: string;
  id?: string;
  title?: string;
  uploader?: string | null;
  channel?: string | null;
  duration?: number | null;
  thumbnail?: string | null;
  thumbnails?: Array<{ url?: string; width?: number; height?: number; preference?: number }>;
  webpage_url?: string;
  extractor?: string;
  extractor_key?: string;
  is_live?: boolean;
  live_status?: string;
  formats?: RawFormat[];
  entries?: RawInfo[];
  subtitles?: Record<string, Array<{ ext?: string; name?: string }>>;
  automatic_captions?: Record<string, Array<{ ext?: string; name?: string }>>;
  chapters?: Array<{ start_time?: number; end_time?: number; title?: string }> | null;
  _has_drm?: boolean;
}

const AUDIO_EXTS = new Set(["mp3", "m4a", "aac", "opus", "ogg", "oga", "wav", "flac", "weba"]);
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif", "mhtml"]);

export function normalizeFormat(raw: RawFormat, index = 0): SourceFormat | null {
  const protocol = raw.protocol ?? "https";
  const ext = (raw.ext ?? "").toLowerCase();
  if (protocol === "mhtml" || IMAGE_EXTS.has(ext) || raw.format_note === "storyboard") return null;
  if (raw.has_drm === true) return null;
  if (!raw.url) return null;
  const vcodec = normalizeCodec(raw.vcodec);
  const acodec = normalizeCodec(raw.acodec);
  let width = raw.width ?? null;
  let height = raw.height ?? null;
  const size = raw.resolution?.match(/^(\d+)x(\d+)$/);
  if (!height && size) {
    width = Number(size[1]);
    height = Number(size[2]);
  }
  const audioOnlyHint =
    raw.resolution === "audio only" || AUDIO_EXTS.has(ext) || (raw.video_ext === "none" && !!raw.audio_ext && raw.audio_ext !== "none");
  const hasVideo = vcodec === "none" ? false : vcodec ? true : !audioOnlyHint;
  const hasAudio = acodec !== "none";
  if (!hasVideo && !hasAudio) return null;
  return {
    id: raw.format_id ?? String(index),
    ext,
    protocol,
    hasVideo,
    hasAudio,
    vcodec: vcodec === "none" ? null : vcodec,
    acodec: acodec === "none" ? null : acodec,
    width: hasVideo ? width : null,
    height: hasVideo ? height : null,
    quality: hasVideo ? qualityOf(width, height) : null,
    fps: hasVideo ? (raw.fps ?? null) : null,
    tbr: raw.tbr ?? null,
    vbr: raw.vbr || null,
    abr: raw.abr || null,
    filesize: raw.filesize ?? raw.filesize_approx ?? null,
    language: raw.language ?? null,
    languagePreference: raw.language_preference ?? -1,
    note: raw.format_note ?? null,
    hdr: !!raw.dynamic_range && raw.dynamic_range !== "SDR",
  };
}

export function audioTracks(formats: SourceFormat[]): AudioTrack[] {
  const tracks = new Map<string, AudioTrack & { preference: number }>();
  for (const f of formats) {
    if (!f.hasAudio || !f.language) continue;
    const existing = tracks.get(f.language);
    if (!existing || f.languagePreference > existing.preference) {
      tracks.set(f.language, { lang: f.language, label: f.note ?? f.language, isDefault: false, preference: f.languagePreference });
    }
  }
  const list = [...tracks.values()].sort((a, b) => b.preference - a.preference);
  return list.map((t, i) => ({ lang: t.lang, label: t.label, isDefault: i === 0 }));
}

export function subtitleTracks(raw: RawInfo): SubtitleTrack[] {
  const tracks: SubtitleTrack[] = [];
  for (const [lang, list] of Object.entries(raw.subtitles ?? {})) {
    if (lang !== "live_chat" && list?.length) tracks.push({ lang, name: list[0].name ?? lang, auto: false });
  }
  const automatic = Object.keys(raw.automatic_captions ?? {});
  const wanted = automatic.filter((l) => l.endsWith("-orig") || l === raw.language || l === "tr" || l === "en");
  for (const lang of wanted) {
    tracks.push({ lang, name: raw.automatic_captions?.[lang]?.[0]?.name ?? lang, auto: true });
  }
  return tracks.slice(0, 60);
}

export function chapters(raw: RawInfo): Chapter[] {
  return (raw.chapters ?? [])
    .filter((c) => typeof c.start_time === "number" && typeof c.end_time === "number" && c.end_time > c.start_time)
    .map((c, i) => ({ start: c.start_time!, end: c.end_time!, title: c.title ?? `#${i + 1}` }));
}

export function bestThumbnail(raw: RawInfo): string | null {
  const list = (raw.thumbnails ?? []).filter((t) => t.url && t.width);
  const medium = list.filter((t) => t.width! >= 320 && t.width! <= 1280).sort((a, b) => b.width! - a.width!)[0];
  return medium?.url ?? raw.thumbnail ?? raw.thumbnails?.at(-1)?.url ?? null;
}

export type PreviewChoice =
  | { type: "progressive"; video: SourceFormat }
  | { type: "hls"; video: SourceFormat }
  | { type: "hls-master"; manifestUrl: string; video: SourceFormat }
  | { type: "dual"; video: SourceFormat; audio: SourceFormat }
  | { type: "hls-synth"; video: SourceFormat; audio: SourceFormat }
  | { type: "audio"; audio: SourceFormat }
  | { type: "none" };

const isHttp = (f: SourceFormat) => f.protocol === "https" || f.protocol === "http";
const isHls = (f: SourceFormat) => f.protocol.startsWith("m3u8");
const browserCodec = (f: SourceFormat) => !f.vcodec || ["h264", "vp9", "vp8", "av1"].includes(f.vcodec);
// Prefer ~480–720p for a responsive preview.
const previewDistance = (f: SourceFormat) => {
  const q = f.quality ?? 500;
  return q <= 720 ? 720 - q : 1000 + q;
};
const codecPenalty = (f: SourceFormat) => (!f.vcodec || f.vcodec === "h264" ? 0 : 50);
const closest = (list: SourceFormat[]) =>
  [...list].sort((a, b) => previewDistance(a) + codecPenalty(a) - previewDistance(b) - codecPenalty(b))[0];

/** Picks a source the browser can play directly, without converting anything. */
export function choosePreview(formats: SourceFormat[], raw: Map<string, RawFormat>): PreviewChoice {
  const videos = formats.filter((f) => f.hasVideo && browserCodec(f));
  const audios = formats
    .filter((f) => f.hasAudio && !f.hasVideo)
    .sort((a, b) => b.languagePreference - a.languagePreference || (b.abr ?? b.tbr ?? 0) - (a.abr ?? a.tbr ?? 0));
  const httpAudio = audios.find((f) => isHttp(f) && f.acodec !== "ac3" && f.acodec !== "eac3");
  if (!formats.some((f) => f.hasVideo)) {
    const source = httpAudio ?? formats.find((f) => f.hasAudio && isHttp(f)) ?? formats.find((f) => f.hasAudio);
    return source && (isHttp(source) || isHls(source)) ? { type: "audio", audio: source } : { type: "none" };
  }
  const progressive = closest(videos.filter((f) => isHttp(f) && f.hasAudio && ["mp4", "webm", "mov", "m4v"].includes(f.ext)));
  if (progressive && (progressive.quality ?? 480) >= 240) return { type: "progressive", video: progressive };
  const muxedHls = closest(videos.filter((f) => isHls(f) && f.hasAudio));
  if (muxedHls) return { type: "hls", video: muxedHls };
  const videoOnlyHttp = closest(videos.filter((f) => isHttp(f) && !f.hasAudio));
  if (videoOnlyHttp && httpAudio) return { type: "dual", video: videoOnlyHttp, audio: httpAudio };
  const videoHls = closest(videos.filter(isHls));
  const hlsAudio = audios.find(isHls);
  if (videoHls && hlsAudio) {
    const manifestUrl = raw.get(videoHls.id)?.manifest_url;
    if (manifestUrl) return { type: "hls-master", manifestUrl, video: videoHls };
    return { type: "hls-synth", video: videoHls, audio: hlsAudio };
  }
  if (progressive) return { type: "progressive", video: progressive };
  if (videoOnlyHttp) return { type: "progressive", video: videoOnlyHttp };
  if (videoHls) return { type: "hls", video: videoHls };
  return { type: "none" };
}
