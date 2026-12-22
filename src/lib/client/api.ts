import type { ErrorCode } from "@/lib/shared/types";

export class RequestError extends Error {
  code: ErrorCode;
  detail?: string;
  constructor(code: ErrorCode, message: string, detail?: string) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export async function api<T>(url: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method ?? "GET",
      headers: init.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  } catch (error) {
    throw new RequestError("NETWORK", error instanceof Error ? error.message : "Network error");
  }
  const data = (await response.json().catch(() => null)) as { error?: { code: ErrorCode; message: string; detail?: string } } | null;
  if (!response.ok) {
    throw new RequestError(data?.error?.code ?? "UNKNOWN", data?.error?.message ?? response.statusText, data?.error?.detail);
  }
  return data as T;
}

export function asRequestError(error: unknown): RequestError {
  return error instanceof RequestError ? error : new RequestError("UNKNOWN", error instanceof Error ? error.message : String(error));
}
