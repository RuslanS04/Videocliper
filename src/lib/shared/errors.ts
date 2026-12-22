import type { ErrorCode } from "./types";

const PATTERNS: Array<[RegExp, ErrorCode]> = [
  [/sign in to confirm you.?re not a bot|confirm you are not a bot/i, "BOT_CHECK"],
  [/sign in to confirm your age|age[- ]restricted|inappropriate for some users/i, "AGE_RESTRICTED"],
  [/private video|video is private|account is private|this post is private/i, "PRIVATE"],
  [/drm protect|uses drm|\bDRM\b/, "DRM"],
  [/not available in your country|not available from your location|geo[- ]?restrict|blocked it in your country/i, "GEO_RESTRICTED"],
  [/could not (find|copy|decrypt).{0,40}cookie|failed to decrypt with dpapi|cookies database/i, "COOKIES"],
  [/members[- ]only|join this channel|login required|requires? (authentication|login)|only works when logged.?in|account authentication is required|use --cookies|accessible in your browser without being logged|registered users|you need to log ?in/i, "LOGIN_REQUIRED"],
  [/unsupported url/i, "UNSUPPORTED_URL"],
  [/is not a valid url|invalid url/i, "INVALID_URL"],
  [/premieres in|live event will begin|is currently live|this live stream/i, "LIVE"],
  [/http error 429|too many requests|rate.?limit/i, "RATE_LIMITED"],
  [/video (is )?(unavailable|not available)|has been removed|no longer available|does not exist|http error 404|http error 410|no video could be found|there.?s no video|no video in this/i, "UNAVAILABLE"],
  [/no video formats found|requested format is not available/i, "NO_FORMATS"],
  [/http error 403|403 forbidden|server returned 403/i, "FORBIDDEN"],
  [/enospc|no space left|disk full|not enough space/i, "DISK_FULL"],
  [/eacces|eperm|permission denied|access is denied|read-only file system/i, "PERMISSION"],
  [/getaddrinfo|enotfound|eai_again|network is unreachable|timed? ?out|etimedout|econnreset|econnrefused|connection refused|temporary failure in name resolution|unable to connect|fetch failed|unable to download (webpage|api page|json)/i, "NETWORK"],
  [/invalid data found|error opening input|error while (decoding|opening)|conversion failed|could not find codec/i, "MEDIA"],
];

export function classifyError(text: string): ErrorCode {
  for (const [pattern, code] of PATTERNS) if (pattern.test(text)) return code;
  return "UNKNOWN";
}

/** Extracts the most relevant line from noisy yt-dlp / ffmpeg output. */
export function errorSummary(output: string): string {
  const lines = output
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const error = [...lines].reverse().find((l) => l.startsWith("ERROR:"));
  const line = error ?? lines[lines.length - 1] ?? "Unknown error";
  return line.replace(/^ERROR:\s*/, "").slice(0, 600);
}

export class AppError extends Error {
  code: ErrorCode;
  detail?: string;
  constructor(code: ErrorCode, message: string, detail?: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.detail = detail;
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error && error.cause instanceof Error ? ` ${error.cause.message}` : "";
  return new AppError(classifyError(message + cause), message + cause);
}
