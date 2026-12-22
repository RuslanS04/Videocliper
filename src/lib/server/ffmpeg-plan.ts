import { canCopy, COPY_AUDIO, qualityOf, videoReencodeReasons, type ReencodeReason } from "../shared/formats";
import { isAudioContainer, type AspectRatio, type EncodePreset, type OutputOptions, type VideoCodecPref } from "../shared/types";

export interface PlanInput {
  options: OutputOptions;
  video: { codec: string; width: number; height: number; fps: number | null } | null;
  audio: { codec: string } | null;
  isCut: boolean;
  /** Output duration in seconds (needed for fade-out). */
  duration: number | null;
  encoder: { hardware: string[]; useHardware: boolean; preset: EncodePreset };
  /** Subtitle file name relative to ffmpeg's working directory, when burning captions. */
  burnSubtitles?: string | null;
}

export interface Plan {
  includeVideo: boolean;
  includeAudio: boolean;
  reencodeVideo: boolean;
  reencodeAudio: boolean;
  reasons: ReencodeReason[];
  videoArgs: string[];
  videoFilter: string | null;
  audioArgs: string[];
  audioFilters: string[];
  containerArgs: string[];
}

type Codec = Exclude<VideoCodecPref, "auto">;

const CRF: Record<Codec, Record<EncodePreset, number>> = {
  h264: { fast: 21, balanced: 19, quality: 17 },
  h265: { fast: 25, balanced: 22, quality: 19 },
  vp9: { fast: 34, balanced: 31, quality: 27 },
  av1: { fast: 35, balanced: 30, quality: 25 },
};

export function videoEncoderArgs(codec: Codec, encoder: PlanInput["encoder"]): string[] {
  const { preset } = encoder;
  const q = CRF[codec][preset];
  const hwCodec = codec === "h265" ? "hevc" : codec;
  if (encoder.useHardware && codec !== "vp9") {
    const nvenc = `${hwCodec}_nvenc`;
    const qsv = `${hwCodec}_qsv`;
    const amf = `${hwCodec}_amf`;
    const videotoolbox = `${hwCodec}_videotoolbox`;
    if (encoder.hardware.includes(nvenc)) {
      const p = { fast: "p3", balanced: "p5", quality: "p7" }[preset];
      return ["-c:v", nvenc, "-preset", p, "-rc", "vbr", "-cq", String(q + 1), "-b:v", "0", "-pix_fmt", "yuv420p"];
    }
    if (encoder.hardware.includes(qsv)) {
      const p = { fast: "veryfast", balanced: "medium", quality: "slow" }[preset];
      return ["-c:v", qsv, "-preset", p, "-global_quality", String(q + 2), "-pix_fmt", "nv12"];
    }
    if (encoder.hardware.includes(amf)) {
      const p = { fast: "speed", balanced: "balanced", quality: "quality" }[preset];
      return ["-c:v", amf, "-quality", p, "-rc", "cqp", "-qp_i", String(q), "-qp_p", String(q + 2), "-pix_fmt", "yuv420p"];
    }
    if (encoder.hardware.includes(videotoolbox)) {
      return ["-c:v", videotoolbox, "-q:v", preset === "quality" ? "70" : "60", "-pix_fmt", "yuv420p"];
    }
  }
  if (codec === "h264") {
    const p = { fast: "veryfast", balanced: "fast", quality: "slow" }[preset];
    return ["-c:v", "libx264", "-preset", p, "-crf", String(q), "-pix_fmt", "yuv420p"];
  }
  if (codec === "h265") {
    const p = { fast: "veryfast", balanced: "fast", quality: "medium" }[preset];
    return ["-c:v", "libx265", "-preset", p, "-crf", String(q), "-pix_fmt", "yuv420p"];
  }
  if (codec === "vp9") {
    const cpu = { fast: "5", balanced: "4", quality: "2" }[preset];
    return ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(q), "-deadline", "good", "-cpu-used", cpu, "-row-mt", "1", "-pix_fmt", "yuv420p"];
  }
  const speed = { fast: "10", balanced: "8", quality: "5" }[preset];
  return ["-c:v", "libsvtav1", "-preset", speed, "-crf", String(q), "-pix_fmt", "yuv420p"];
}

export function targetCodec(options: OutputOptions, sourceCodec: string): Codec {
  if (options.vcodec !== "auto") {
    // Respect container limits even when a codec is requested explicitly.
    if (options.container === "webm" && (options.vcodec === "h264" || options.vcodec === "h265")) return "vp9";
    if (options.container === "mov" && (options.vcodec === "vp9" || options.vcodec === "av1")) return "h264";
    return options.vcodec;
  }
  if (options.container === "webm") return "vp9";
  if (sourceCodec === "h265" && options.container !== "mov") return "h265";
  return "h264";
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const floorEven = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
const RATIOS: Record<Exclude<AspectRatio, "original">, number> = { "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "16:9": 16 / 9 };

function videoFilterChain(input: PlanInput, reasons: ReencodeReason[]): string | null {
  const { options } = input;
  const video = input.video!;
  const filters: string[] = [];
  let width = video.width;
  let height = video.height;
  const sourceQuality = qualityOf(width, height) ?? Math.min(width, height);
  const gif = options.container === "gif";
  const targetQuality = gif ? (options.quality === "best" ? Math.min(480, sourceQuality) : options.quality) : options.quality;
  if (gif) {
    const fps = options.fps === "source" ? Math.min(15, Math.round(video.fps ?? 15)) : Math.min(options.fps, 50);
    filters.push(`fps=${fps}`);
  } else if (reasons.includes("fps") && options.fps !== "source") {
    filters.push(`fps=${options.fps}`);
  }
  if (targetQuality !== "best" && sourceQuality > targetQuality * 1.05) {
    const factor = targetQuality / sourceQuality;
    width = even(width * factor);
    height = even(height * factor);
    filters.push(`scale=${width}:${height}:flags=lanczos`);
  }
  if (options.aspect !== "original") {
    const ratio = RATIOS[options.aspect];
    const wider = width / height > ratio;
    if (options.aspectFit === "crop") {
      // Crop only the dimension that overflows the target ratio.
      if (wider) {
        width = floorEven(height * ratio);
        height = floorEven(height);
      } else {
        height = floorEven(width / ratio);
        width = floorEven(width);
      }
      filters.push(`crop=${width}:${height}`);
    } else if (options.aspectFit === "pad") {
      if (wider) {
        height = even(width / ratio);
        width = even(width);
      } else {
        width = even(height * ratio);
        height = even(height);
      }
      filters.push(`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`);
    } else {
      const base = Math.min(qualityOf(width, height) ?? Math.min(width, height), 1080);
      width = even(ratio <= 1 ? base : base * ratio);
      height = even(ratio <= 1 ? base / ratio : base);
      const radius = Math.max(2, Math.floor(Math.min(width, height) / 40));
      filters.push(
        `split=2[bg][fg];[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=${radius}:2[blurred];` +
          `[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2[front];[blurred][front]overlay=(W-w)/2:(H-h)/2`,
      );
    }
  } else if (width % 2 || height % 2) {
    filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
  }
  if (options.fade && input.duration && input.duration > 1.2) {
    filters.push("fade=t=in:st=0:d=0.5", `fade=t=out:st=${(input.duration - 0.5).toFixed(3)}:d=0.5`);
  }
  if (input.burnSubtitles) filters.push(`subtitles=${input.burnSubtitles}`);
  if (gif) {
    filters.push("split[s0][s1];[s0]palettegen=stats_mode=diff[palette];[s1][palette]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle");
  }
  return filters.length ? filters.join(",") : null;
}

function audioEncoderArgs(options: OutputOptions): string[] {
  const bitrate = options.audioBitrate === "original" ? null : `${options.audioBitrate}k`;
  switch (options.container) {
    case "mp3":
      return ["-c:a", "libmp3lame", ...(bitrate ? ["-b:a", bitrate] : ["-q:a", "0"])];
    case "wav":
      return ["-c:a", "pcm_s16le"];
    case "flac":
      return ["-c:a", "flac", "-compression_level", "8"];
    case "webm":
      return ["-c:a", "libopus", "-b:a", bitrate ?? "160k"];
    default:
      return ["-c:a", "aac", "-b:a", bitrate ?? "192k"];
  }
}

export function planOutput(input: PlanInput): Plan {
  const { options } = input;
  const includeVideo = !isAudioContainer(options.container) && !!input.video;
  const includeAudio = !!input.audio && options.container !== "gif" && !(options.removeAudio && !isAudioContainer(options.container));

  let reasons: ReencodeReason[] = [];
  let videoArgs: string[] = [];
  let videoFilter: string | null = null;
  if (includeVideo) {
    const source = input.video!;
    reasons = videoReencodeReasons(
      { codec: source.codec, quality: qualityOf(source.width, source.height), fps: source.fps },
      options,
      input.isCut,
    );
    if (reasons.includes("burn") && !input.burnSubtitles) reasons = reasons.filter((r) => r !== "burn");
    if (options.fade && (!input.duration || input.duration <= 1.2)) reasons = reasons.filter((r) => r !== "fade");
    if (reasons.length) {
      videoFilter = videoFilterChain(input, reasons);
      videoArgs = options.container === "gif" ? ["-c:v", "gif"] : videoEncoderArgs(targetCodec(options, source.codec), input.encoder);
    } else {
      videoArgs = ["-c:v", "copy"];
    }
  }

  const audioFilters: string[] = [];
  let audioArgs: string[] = [];
  let reencodeAudio = false;
  if (includeAudio) {
    reencodeAudio =
      !canCopy(COPY_AUDIO, options.container, input.audio!.codec) ||
      options.audioBitrate !== "original" ||
      options.normalizeAudio ||
      options.fade ||
      (input.isCut && options.cutMode === "precise");
    if (options.normalizeAudio) audioFilters.push("loudnorm=I=-16:TP=-1.5:LRA=11", "aresample=48000");
    if (options.fade && input.duration && input.duration > 1.2) {
      audioFilters.push("afade=t=in:st=0:d=0.5", `afade=t=out:st=${(input.duration - 0.5).toFixed(3)}:d=0.5`);
    }
    if (reencodeAudio && options.container === "webm") audioFilters.push("aformat=channel_layouts=7.1|5.1|stereo|mono");
    // Without stream-copied video, don't keep audio packets from before the requested start
    // (seeking a muxed source lands on the previous video keyframe).
    const videoCopied = includeVideo && !reasons.length;
    audioArgs = reencodeAudio ? audioEncoderArgs(options) : ["-c:a", "copy", ...(videoCopied ? [] : ["-copypriorss:a", "0"])];
  }

  const containerArgs: string[] = [];
  const hevc = includeVideo && ((videoArgs.includes("copy") && input.video!.codec === "h265") || videoArgs.some((a) => a.includes("265") || a.startsWith("hevc_")));
  if (options.container === "mp4" || options.container === "mov" || options.container === "m4a") {
    containerArgs.push("-movflags", "+faststart");
    if (hevc) containerArgs.push("-tag:v", "hvc1");
  }
  if (options.container === "gif") containerArgs.push("-loop", "0");
  if (options.container === "mp3") containerArgs.push("-id3v2_version", "3");

  return {
    includeVideo,
    includeAudio,
    reencodeVideo: includeVideo && reasons.length > 0,
    reencodeAudio,
    reasons,
    videoArgs,
    videoFilter,
    audioArgs,
    audioFilters,
    containerArgs,
  };
}

export interface FfmpegInput {
  url: string;
  options: string[];
}

export const MUXER: Record<string, string> = {
  mp4: "mp4",
  mkv: "matroska",
  webm: "webm",
  mov: "mov",
  gif: "gif",
  mp3: "mp3",
  m4a: "ipod",
  aac: "adts",
  wav: "wav",
  flac: "flac",
};

const ISO_639_2: Record<string, string> = {
  tr: "tur", en: "eng", de: "deu", fr: "fra", es: "spa", it: "ita", pt: "por", ru: "rus", ar: "ara", ja: "jpn", ko: "kor", zh: "zho", nl: "nld", pl: "pol", uk: "ukr", az: "aze",
};

export interface BuildArgs {
  inputs: FfmpegInput[];
  plan: Plan;
  videoInput: number;
  audioInput: number;
  /** Stream index inside the audio input's audio streams. */
  audioStream?: number;
  duration?: number | null;
  subtitle?: { input: number; lang: string } | null;
  metadata?: Record<string, string>;
  container: string;
  output: string;
}

export function buildFfmpegArgs(spec: BuildArgs): string[] {
  const { plan } = spec;
  const args: string[] = [];
  for (const input of spec.inputs) args.push(...input.options, "-i", input.url);
  if (spec.duration) args.push("-t", spec.duration.toFixed(3));
  if (plan.includeVideo) args.push("-map", `${spec.videoInput}:v:0`);
  if (plan.includeAudio) args.push("-map", `${spec.audioInput}:a:${spec.audioStream ?? 0}`);
  if (spec.subtitle) args.push("-map", `${spec.subtitle.input}:s:0`);
  if (plan.includeVideo) {
    args.push(...plan.videoArgs);
    if (plan.videoFilter) args.push("-vf", plan.videoFilter);
  }
  if (plan.includeAudio) {
    args.push(...plan.audioArgs);
    if (plan.audioFilters.length) args.push("-af", plan.audioFilters.join(","));
  }
  if (spec.subtitle) {
    const codec = spec.container === "mkv" ? "srt" : spec.container === "webm" ? "webvtt" : "mov_text";
    args.push("-c:s", codec, "-metadata:s:s:0", `language=${ISO_639_2[spec.subtitle.lang.split("-")[0]] ?? "und"}`);
  }
  args.push("-dn", "-map_chapters", "-1");
  for (const [key, value] of Object.entries(spec.metadata ?? {})) args.push("-metadata", `${key}=${value}`);
  args.push(...plan.containerArgs, "-f", MUXER[spec.container] ?? spec.container, spec.output);
  return args;
}
