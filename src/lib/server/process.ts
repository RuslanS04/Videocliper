import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { AppError } from "../shared/errors";
import { IS_WINDOWS } from "./env";

export type Child = ChildProcessByStdio<null, Readable, Readable>;

type Globals = typeof globalThis & { __kesitChildren?: Set<Child>; __kesitExitHook?: boolean };
const g = globalThis as Globals;
const children = (g.__kesitChildren ??= new Set<Child>());

/** Kills a process together with everything it spawned (yt-dlp starts ffmpeg, deno…). */
export function killTree(child: Child): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (IS_WINDOWS) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () =>
      child.kill(),
    );
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

export function killAllChildren(): void {
  for (const child of children) killTree(child);
}

if (!g.__kesitExitHook) {
  g.__kesitExitHook = true;
  process.once("exit", killAllChildren);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      killAllChildren();
      setTimeout(() => process.exit(0), 300).unref();
    });
  }
}

export function spawnProcess(command: string, args: string[], options: { cwd?: string } = {}): Child {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", NO_COLOR: "1" },
    windowsHide: true,
    detached: !IS_WINDOWS,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  const forget = () => children.delete(child);
  child.once("close", forget);
  child.once("error", forget);
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  return child;
}

/** Splits a stream on \n and \r (progress output uses carriage returns). */
export function lineSplitter(onLine: (line: string) => void) {
  let rest = "";
  return {
    push(chunk: string) {
      const parts = (rest + chunk).split(/\r\n|\n|\r/);
      rest = parts.pop() ?? "";
      for (const part of parts) if (part) onLine(part);
    },
    flush() {
      if (rest) onLine(rest);
      rest = "";
    },
  };
}

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  /** Keep the complete stdout (JSON output). Otherwise only the tail is kept. */
  captureAll?: boolean;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const TAIL = 64 * 1024;

export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new AppError("CANCELED", "Canceled"));
    const child = spawnProcess(command, args, { cwd: options.cwd });
    const out: string[] = [];
    let outTail = "";
    let errTail = "";
    let timedOut = false;
    const outLines = lineSplitter((l) => options.onStdout?.(l));
    const errLines = lineSplitter((l) => options.onStderr?.(l));
    child.stdout.on("data", (chunk: string) => {
      if (options.captureAll) out.push(chunk);
      else outTail = (outTail + chunk).slice(-TAIL);
      if (options.onStdout) outLines.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      errTail = (errTail + chunk).slice(-TAIL);
      if (options.onStderr) errLines.push(chunk);
    });
    const abort = () => killTree(child);
    options.signal?.addEventListener("abort", abort, { once: true });
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, options.timeoutMs)
      : null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    };
    child.once("error", (error) => {
      cleanup();
      reject(new AppError("DEPENDENCY", `Could not start ${command}: ${error.message}`));
    });
    child.once("close", (code) => {
      cleanup();
      outLines.flush();
      errLines.flush();
      if (options.signal?.aborted) return reject(new AppError("CANCELED", "Canceled"));
      if (timedOut) return reject(new AppError("NETWORK", "The operation timed out"));
      resolve({ code: code ?? -1, stdout: options.captureAll ? out.join("") : outTail, stderr: errTail });
    });
  });
}
