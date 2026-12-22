import type { AudioBitrate, Container, OutputOptions, SourceFormat, VideoCodecPref } from "./types";
import { isAudioContainer } from "./types";

export function normalizeCodec(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.toLowerCase();
  if (v === "none") return "none";
  if (/^(avc|h264)/.test(v)) return "h264";
  if (/^(hvc|hev|h265|bytevc1|dvh)/.test(v)) return "h265";
  if (/^(vp09|vp9)/.test(v)) return "vp9";
  if (/^(vp08|vp8)/.test(v)) return "vp8";
  if (/^(av01|av1)/.test(v)) return "av1";
  if (/^(mp3|mp4a\.6b|mp4a\.40\.34)/.test(v)) return "mp3";
  if (/^(mp4a|aac)/.test(v)) return "aac";
  if (v.startsWith("opus")) return "opus";
  if (v.startsWith("vorbis")) return "vorbis";
  if (/^(ac-3|ac3)/.test(v)) return "ac3";
  if (/^(ec-3|eac3)/.test(v)) return "eac3";
  return v.split(".")[0];
}

const STANDARD_QUALITIES = [144, 240, 360, 480, 720, 1080, 1440, 2160, 4320];

/** "1080p"-style label that works for landscape, portrait and cinematic aspect ratios. */
export function qualityOf(width: number | null | undefined, height: number | null | undefined): number | null {
  let q: number | null = null;
  if (width && height) {
    q = width >= height ? Math.max(height, Math.round((width * 9) / 16)) : Math.max(width, Math.round((height * 9) / 16));
  } else if (height) {
    q = height;
  }
  if (q === null) return null;
  const snapped = STANDARD_QUALITIES.find((s) => Math.abs(q! - s) / s <= 0.07);
  return snapped ?? q;
}

export function availableQualities(formats: SourceFormat[]): number[] {
  const set = new Set<number>();
  for (const f of formats) if (f.hasVideo && f.quality) set.add(f.quality);
  return [...set].sort((a, b) => b - a);
}

/** Highest quality not above the target, otherwise the closest one above it. */
export function pickQuality(qualities: number[], target: number | "best"): number | null {
  if (!qualities.length) return null;
  const sorted = [...qualities].sort((a, b) => b - a);
  if (target === "best") return sorted[0];
  return sorted.find((q) => q <= target * 1.02) ?? sorted[sorted.length - 1];
}

export function availableFps(formats: SourceFormat[], quality: number | "best"): number[] {
  const chosen = pickQuality(availableQualities(formats), quality);
  const set = new Set<number>();
  for (const f of formats) if (f.hasVideo && f.fps && (!chosen || f.quality === chosen)) set.add(Math.round(f.fps));
  return [...set].sort((a, b) => b - a);
}

export function availableCodecs(formats: SourceFormat[]): string[] {
  const set = new Set<string>();
  for (const f of formats) if (f.hasVideo && f.vcodec && f.vcodec !== "none") set.add(f.vcodec);
  return [...set];
}

function videoCodecRank(codec: string | null, container: Container, pref: VideoCodecPref): number {
  // Progressive formats without codec metadata are almost always H.264.
  const c = codec ?? "h264";
  if (pref !== "auto" && c === pref) return 20;
  const table: Record<string, string[]> = {
    webm: ["vp9", "av1", "vp8", "h264", "h265"],
    mkv: ["av1", "vp9", "h265", "h264", "vp8"],
    default: ["h264", "h265", "av1", "vp9", "vp8"],
  };
  const order = table[container] ?? table.default;
  const index = order.indexOf(c);
  return index === -1 ? 0 : 10 - index;
}

function audioCodecRank(codec: string | null, container: Container): number {
  const c = codec ?? "aac";
  if (container === "webm") return c === "opus" ? 3 : c === "vorbis" ? 2 : 1;
  if (container === "mp4" || container === "mov" || container === "m4a" || container === "aac") {
    return c === "aac" ? 3 : c === "mp3" ? 2 : 1;
  }
  return 1;
}

function protocolRank(protocol: string): number {
  if (protocol === "https" || protocol === "http") return 3;
  if (protocol.startsWith("m3u8")) return 2;
  if (protocol.includes("dash")) return 1;
  return 0;
}

function effectiveVideoBitrate(f: SourceFormat): number {
  if (f.vbr) return f.vbr;
  const tbr = f.tbr ?? 0;
  // Muxed formats include audio and are usually a weaker encode than split streams.
  return f.hasAudio ? Math.max(0, tbr - (f.abr ?? 128)) * 0.7 : tbr;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
}

export function pickVideo(formats: SourceFormat[], options: OutputOptions): SourceFormat | null {
  const videos = formats.filter((f) => f.hasVideo);
  if (!videos.length) return null;
  const quality = pickQuality(availableQualities(videos), options.container === "gif" && options.quality === "best" ? 480 : options.quality);
  const pool = quality === null ? videos : videos.filter((f) => f.quality === quality);
  const fpsTarget = options.fps === "source" ? null : options.fps;
  const score = (f: SourceFormat): number[] => {
    const fps = f.fps ? Math.round(f.fps) : 30;
    const fpsScore = fpsTarget ? -Math.abs(fps - fpsTarget) : fps;
    const codec = videoCodecRank(f.vcodec, options.container, options.vcodec);
    const base = [f.hdr ? 0 : 1];
    const ordered = options.vcodec !== "auto" ? [codec, fpsScore] : [fpsScore, codec];
    return [...base, ...ordered, protocolRank(f.protocol), effectiveVideoBitrate(f)];
  };
  return [...pool].sort((a, b) => compare(score(a), score(b)))[0] ?? null;
}

export function pickAudio(formats: SourceFormat[], options: OutputOptions): SourceFormat | null {
  let pool = formats.filter((f) => f.hasAudio);
  if (!pool.length) return null;
  if (options.audioLang) {
    const matching = pool.filter((f) => f.language === options.audioLang);
    if (matching.length) pool = matching;
  }
  const audioOnly = pool.filter((f) => !f.hasVideo);
  if (audioOnly.length) {
    const score = (f: SourceFormat) => [
      f.languagePreference,
      /drc/i.test(f.id) ? 0 : 1,
      audioCodecRank(f.acodec, options.container),
      protocolRank(f.protocol),
      f.abr ?? f.tbr ?? 0,
    ];
    return [...audioOnly].sort((a, b) => compare(score(a), score(b)))[0];
  }
  // Only muxed formats: prefer the smallest one that still carries decent audio.
  const score = (f: SourceFormat) => [
    f.languagePreference,
    protocolRank(f.protocol),
    (f.quality ?? 0) >= 360 ? 1 : 0,
    -(f.tbr ?? 1e9),
  ];
  return [...pool].sort((a, b) => compare(score(a), score(b)))[0];
}

export interface Selection {
  video: SourceFormat | null;
  audio: SourceFormat | null;
}

/** Chooses the concrete source streams for the requested output. */
export function selectFormats(formats: SourceFormat[], options: OutputOptions): Selection {
  if (isAudioContainer(options.container)) return { video: null, audio: pickAudio(formats, options) };
  const wantsAudio = !options.removeAudio && options.container !== "gif";
  const video = pickVideo(formats, options);
  if (!video) return { video: null, audio: wantsAudio ? pickAudio(formats, options) : null };
  if (!wantsAudio) return { video, audio: null };
  const languageOk = !options.audioLang || !video.language || video.language === options.audioLang;
  if (video.hasAudio && languageOk) return { video, audio: video };
  return { video, audio: pickAudio(formats, options) ?? (video.hasAudio ? video : null) };
}

export const COPY_VIDEO: Record<string, string[] | "any"> = {
  mp4: ["h264", "h265", "av1", "vp9", "mpeg4"],
  mkv: "any",
  webm: ["vp8", "vp9", "av1"],
  mov: ["h264", "h265", "mpeg4", "prores"],
  gif: [],
};

export const COPY_AUDIO: Record<string, string[] | "any"> = {
  mp4: ["aac", "mp3", "ac3", "eac3", "alac"],
  mkv: "any",
  webm: ["opus", "vorbis"],
  mov: ["aac", "mp3", "ac3", "alac", "pcm_s16le"],
  mp3: ["mp3"],
  m4a: ["aac", "alac"],
  aac: ["aac"],
  wav: ["pcm_s16le", "pcm_s24le"],
  flac: ["flac"],
  gif: [],
};

export function canCopy(map: Record<string, string[] | "any">, container: Container, codec: string | null): boolean {
  const allowed = map[container];
  if (allowed === "any") return true;
  return !!codec && !!allowed && allowed.includes(codec);
}

export type ReencodeReason = "gif" | "precise" | "aspect" | "fade" | "burn" | "scale" | "fps" | "codec" | "container";

export function videoReencodeReasons(
  source: { codec: string | null; quality: number | null; fps: number | null },
  options: OutputOptions,
  isCut: boolean,
): ReencodeReason[] {
  const reasons: ReencodeReason[] = [];
  if (options.container === "gif") return ["gif"];
  if (isCut && options.cutMode === "precise") reasons.push("precise");
  if (options.aspect !== "original") reasons.push("aspect");
  if (options.fade) reasons.push("fade");
  if (options.subtitles?.mode === "burn") reasons.push("burn");
  if (options.quality !== "best" && source.quality && source.quality > options.quality * 1.05) reasons.push("scale");
  if (options.fps !== "source" && source.fps && source.fps > options.fps + 1) reasons.push("fps");
  if (options.vcodec !== "auto" && source.codec && source.codec !== options.vcodec) reasons.push("codec");
  if (source.codec && !canCopy(COPY_VIDEO, options.container, source.codec)) reasons.push("container");
  return reasons;
}

const DEFAULT_KBPS: Array<[number, number]> = [
  [144, 120],
  [240, 300],
  [360, 700],
  [480, 1200],
  [720, 2500],
  [1080, 5000],
  [1440, 9000],
  [2160, 18000],
  [4320, 45000],
];

export function guessVideoKbps(quality: number | null): number {
  if (!quality) return 2500;
  const found = DEFAULT_KBPS.find(([q]) => quality <= q * 1.05);
  return found ? found[1] : 45000;
}

function formatKbps(f: SourceFormat, duration: number | null): number | null {
  if (f.filesize && duration) return (f.filesize * 8) / duration / 1000;
  return f.tbr ?? null;
}

function audioKbps(audio: SourceFormat | null, duration: number | null): number {
  if (!audio) return 0;
  if (audio.abr) return audio.abr;
  if (!audio.hasVideo) return formatKbps(audio, duration) ?? 128;
  return 128;
}

function targetAudioKbps(container: Container, bitrate: AudioBitrate, source: number): number {
  if (container === "wav") return 1536;
  if (container === "flac") return 900;
  if (bitrate !== "original") return bitrate;
  if (container === "mp3") return source && source >= 200 ? source : 220;
  return source || 160;
}

/** Approximate output size in bytes for `seconds` of the selected streams. */
export function estimateSize(
  selection: Selection,
  options: OutputOptions,
  sourceDuration: number | null,
  seconds: number,
): number | null {
  if (!seconds || seconds <= 0 || (!selection.video && !selection.audio)) return null;
  const sourceAudio = audioKbps(selection.audio, sourceDuration);
  if (isAudioContainer(options.container)) {
    return (targetAudioKbps(options.container, options.audioBitrate, sourceAudio) * 1000 * seconds) / 8;
  }
  const video = selection.video;
  if (options.container === "gif") {
    const q = Math.min(video?.quality ?? 480, options.quality === "best" ? 480 : options.quality);
    return ((q * q * 16) / 9) * Math.min(video?.fps ?? 15, 15) * 0.12 * seconds;
  }
  let videoKbps = 0;
  if (video) {
    const total = formatKbps(video, sourceDuration);
    videoKbps = video.vbr ?? (total ? total - (video.hasAudio ? sourceAudio : 0) : guessVideoKbps(video.quality));
    videoKbps = Math.max(videoKbps, 50);
    if (options.quality !== "best" && video.quality && video.quality > options.quality) {
      videoKbps *= Math.pow(options.quality / video.quality, 1.6);
    }
  }
  const audio = selection.audio && !options.removeAudio ? targetAudioKbps(options.container, options.audioBitrate, sourceAudio) : 0;
  return ((videoKbps + audio) * 1000 * seconds) / 8;
}
