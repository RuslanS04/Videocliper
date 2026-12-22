import dns from "node:dns/promises";
import net from "node:net";
import { AppError } from "../shared/errors";
import { IS_DESKTOP } from "./env";

export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const lower = address.toLowerCase();
  if (lower.startsWith("::ffff:")) return isPrivateAddress(lower.slice(7));
  return lower === "::1" || lower === "::" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb");
}

/** Normalizes user input to an http(s) URL. In server mode, private network targets are refused (SSRF). */
export async function assertSafeUrl(input: string): Promise<string> {
  let value = input.trim();
  if (!/^https?:\/\//i.test(value)) {
    if (/^[\w-]+(\.[\w-]+)+(\/|\?|$)/.test(value)) value = `https://${value}`;
    else throw new AppError("INVALID_URL", "Please enter a valid video link");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("INVALID_URL", "Please enter a valid video link");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new AppError("INVALID_URL", "Only http(s) links are supported");
  if (!IS_DESKTOP && process.env.KESIT_ALLOW_PRIVATE !== "1") {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
    if (addresses.some((a) => isPrivateAddress(a.address))) {
      throw new AppError("INVALID_URL", "Private network addresses are not allowed");
    }
  }
  return url.href;
}
