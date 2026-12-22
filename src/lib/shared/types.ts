export type Lang = "tr" | "en";
export type Theme = "dark" | "light" | "system";

export type VideoContainer = "mp4" | "mkv" | "webm" | "mov" | "gif";
export type AudioContainer = "mp3" | "m4a" | "aac" | "wav" | "flac";
export type Container = VideoContainer | AudioContainer;

export const VIDEO_CONTAINERS: VideoContainer[] = ["mp4", "mkv", "webm", "mov", "gif"];
export const AUDIO_CONTAINERS: AudioContainer[] = ["mp3", "m4a", "aac", "wav", "flac"];

export function isAudioContainer(c: Container): c is AudioContainer {
  return (AUDIO_CONTAINERS as string[]).includes(c);
}

export type VideoCodecPref = "auto" | "h264" | "h265" | "vp9" | "av1";
export type AudioBitrate = "original" | 320 | 256 | 192 | 128 | 96 | 64;
export type CutMode = "fast" | "precise";
export type AspectRatio = "original" | "9:16" | "1:1" | "4:5" | "16:9";
export type AspectFit = "crop" | "blur" | "pad";
export type SubtitleMode = "file" | "embed" | "burn";
export type CookieBrowser = "" | "chrome" | "edge" | "firefox" | "brave" | "opera" | "vivaldi" | "chromium";
export type EncodePreset = "fast" | "balanced" | "quality";

export interface SubtitleChoice {
  lang: string;
  auto: boolean;
  mode: SubtitleMode;
}

export interface OutputOptions {
  container: Container;
  quality: number | "best";
  fps: number | "source";
  vcodec: VideoCodecPref;
  audioLang: string | null;
  audioBitrate: AudioBitrate;
  cutMode: CutMode;
  removeAudio: boolean;
  normalizeAudio: boolean;
  fade: boolean;
  aspect: AspectRatio;
  aspectFit: AspectFit;
  subtitles: SubtitleChoice | null;
}

export const DEFAULT_OUTPUT: OutputOptions = {
  container: "mp4",
  quality: "best",
  fps: "source",
  vcodec: "auto",
  audioLang: null,
  audioBitrate: "original",
  cutMode: "fast",
  removeAudio: false,
  normalizeAudio: false,
  fade: false,
  aspect: "original",
  aspectFit: "crop",
  subtitles: null,
};

/** A single stream offered by a source (normalized from yt-dlp or ffprobe). */
export interface SourceFormat {
  id: string;
  ext: string;
  protocol: string;
  hasVideo: boolean;
  hasAudio: boolean;
  vcodec: string | null;
  acodec: string | null;
  width: number | null;
  height: number | null;
  quality: number | null;
  fps: number | null;
  tbr: number | null;
  vbr: number | null;
  abr: number | null;
  filesize: number | null;
  language: string | null;
  languagePreference: number;
  note: string | null;
  hdr: boolean;
}

export interface SubtitleTrack {
  lang: string;
  name: string;
  auto: boolean;
}

export interface Chapter {
  start: number;
  end: number;
  title: string;
}

export interface AudioTrack {
  lang: string;
  label: string;
  isDefault: boolean;
}

export type PreviewSource =
  | { type: "progressive"; url: string }
  | { type: "hls"; url: string }
  | { type: "dual"; url: string; audioUrl: string }
  | { type: "audio"; url: string; hls: boolean }
  | { type: "none" };

export interface MediaInfo {
  id: string;
  sourceType: "url" | "local";
  url: string;
  extractor: string;
  title: string;
  uploader: string | null;
  duration: number | null;
  thumbnail: string | null;
  isLive: boolean;
  formats: SourceFormat[];
  subtitles: SubtitleTrack[];
  chapters: Chapter[];
  audioTracks: AudioTrack[];
  preview: PreviewSource;
  fileSize: number | null;
}

export interface PlaylistEntry {
  url: string;
  title: string;
  duration: number | null;
  thumbnail: string | null;
}

export interface PlaylistInfo {
  title: string;
  url: string;
  extractor: string;
  entries: PlaylistEntry[];
}

export type AnalyzeResult =
  | { kind: "media"; media: MediaInfo }
  | { kind: "playlist"; playlist: PlaylistInfo };

export interface Segment {
  start: number;
  end: number;
  name?: string;
}

export interface JobRequest {
  mediaId?: string;
  url?: string;
  title?: string;
  segments: Segment[] | null;
  merge: boolean;
  output: OutputOptions;
}

export type JobStatus = "queued" | "running" | "completed" | "failed" | "canceled";
export type JobStage =
  | "queued"
  | "preparing"
  | "analyzing"
  | "downloading"
  | "processing"
  | "merging"
  | "finalizing"
  | "done";

export type ErrorCode =
  | "UNSUPPORTED_URL"
  | "INVALID_URL"
  | "PRIVATE"
  | "LOGIN_REQUIRED"
  | "BOT_CHECK"
  | "AGE_RESTRICTED"
  | "GEO_RESTRICTED"
  | "DRM"
  | "RATE_LIMITED"
  | "FORBIDDEN"
  | "UNAVAILABLE"
  | "NO_FORMATS"
  | "NO_AUDIO"
  | "LIVE"
  | "NETWORK"
  | "DISK_FULL"
  | "PERMISSION"
  | "COOKIES"
  | "DEPENDENCY"
  | "MEDIA"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CANCELED"
  | "INTERRUPTED"
  | "UNKNOWN";

export interface JobView {
  id: string;
  status: JobStatus;
  stage: JobStage;
  title: string;
  thumbnail: string | null;
  sourceType: "url" | "local";
  sourceUrl: string;
  extractor: string;
  segments: Segment[] | null;
  merge: boolean;
  output: OutputOptions;
  progress: number;
  speed: number | null;
  eta: number | null;
  downloadedBytes: number | null;
  sourceBytes: number | null;
  strategy: string | null;
  outputPath: string | null;
  outputName: string | null;
  outputSize: number | null;
  errorCode: ErrorCode | null;
  errorMessage: string | null;
  log: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface Settings {
  language: Lang;
  theme: Theme;
  outputDir: string;
  filenameTemplate: string;
  concurrency: number;
  output: OutputOptions;
  lastVideoContainer: VideoContainer;
  lastAudioContainer: AudioContainer;
  cookiesFromBrowser: CookieBrowser;
  cookiesFile: string;
  proxy: string;
  rateLimitMBps: number;
  ytdlpChannel: "stable" | "nightly";
  autoUpdate: boolean;
  hardwareAccel: boolean;
  encodePreset: EncodePreset;
  notifications: boolean;
  termsAccepted: boolean;
}

export type DepName = "ytdlp" | "ffmpeg" | "deno";
export type DepState = "checking" | "missing" | "downloading" | "installing" | "ready" | "error";

export interface DepStatus {
  state: DepState;
  version: string | null;
  latest: string | null;
  source: "managed" | "system" | "runtime" | null;
  path: string | null;
  progress: number | null;
  error: string | null;
}

export interface SystemStatus {
  mode: "desktop" | "web";
  platform: string;
  appVersion: string;
  ready: boolean;
  deps: Record<DepName, DepStatus>;
  hardwareEncoders: string[];
  outputDir: string;
  freeBytes: number | null;
  lastUpdateCheck: string | null;
}

export interface Cue {
  start: number;
  end: number;
  text: string;
}

export interface ReleaseFile {
  name: string;
  size: number;
  kind: "installer" | "portable" | "other";
}

export interface ApiError {
  code: ErrorCode;
  message: string;
  detail?: string;
}
