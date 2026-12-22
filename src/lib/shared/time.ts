/** Formats seconds as [H:]MM:SS[.mmm]. */
export function formatTime(seconds: number, options: { ms?: boolean } = {}): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const totalMs = Math.round(seconds * 1000);
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  const pad = (n: number, l = 2) => String(n).padStart(l, "0");
  const base = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return options.ms ? `${base}.${pad(ms, 3)}` : base;
}

/**
 * Parses user time input. Accepts "1:02:03.5", "62:10", "95.25", "95,25" and "1h2m3s".
 * Returns null when the input is not a valid time.
 */
export function parseTime(input: string): number | null {
  const value = input.trim().toLowerCase().replace(/,/g, ".");
  if (!value) return null;
  let match = value.match(/^(\d+):([0-5]?\d):([0-5]?\d(?:\.\d+)?)$/);
  if (match) return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  match = value.match(/^(\d+):([0-5]?\d(?:\.\d+)?)$/);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  if (/^\d+(\.\d+)?$|^\.\d+$/.test(value)) return Number(value);
  match = value.match(/^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+(?:\.\d+)?)\s*s)?$/);
  if (match && (match[1] || match[2] || match[3])) {
    return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  }
  return null;
}

/** Time token safe for file names, e.g. 00.01.05 */
export function fileTimeToken(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}.${pad(Math.floor((s % 3600) / 60))}.${pad(s % 60)}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit === 0 || value >= 100 ? 0 : 1)} ${units[unit]}`;
}
