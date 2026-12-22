import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { ensureSchema } from "@/db/ensure";
import { jobs as jobsTable } from "@/db/schema";
import { AppError, toAppError } from "../shared/errors";
import type { JobRequest, JobView, Segment } from "../shared/types";
import { ensureDir, TEMP_DIR } from "./env";
import { getRecord } from "./media";
import { executeJob, normalizeSegments } from "./pipeline";
import { assertSafeUrl } from "./security";
import { getSettings, sanitizeOutput } from "./settings";

export type JobEvent = { type: "job"; job: JobView } | { type: "removed"; id: string };

type Row = typeof jobsTable.$inferSelect;

function toView(row: Row): JobView {
  return {
    ...row,
    segments: row.segments ?? null,
    progress: row.status === "completed" ? 1 : 0,
    speed: null,
    eta: null,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function toRow(job: JobView): typeof jobsTable.$inferInsert {
  const { progress: _progress, speed: _speed, eta: _eta, ...rest } = job;
  return {
    ...rest,
    createdAt: new Date(job.createdAt),
    startedAt: job.startedAt ? new Date(job.startedAt) : null,
    finishedAt: job.finishedAt ? new Date(job.finishedAt) : null,
  };
}

const FINISHED = ["completed", "failed", "canceled"];

class JobQueue {
  private jobs = new Map<string, JobView>();
  private running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private listeners = new Set<(event: JobEvent) => void>();
  private loading: Promise<void> | null = null;
  private throttled = new Map<string, NodeJS.Timeout>();
  private concurrency = 2;
  private stopping = false;

  ready(): Promise<void> {
    this.loading ??= (async () => {
      await ensureSchema();
      this.concurrency = (await getSettings()).concurrency;
      const rows = await db.select().from(jobsTable).orderBy(desc(jobsTable.createdAt)).limit(500);
      for (const row of rows.reverse()) {
        const job = toView(row);
        if (job.status === "running") {
          // The application closed while this job was processing.
          Object.assign(job, { status: "failed", errorCode: "INTERRUPTED", errorMessage: "Interrupted", finishedAt: new Date().toISOString() });
          await this.persist(job);
        }
        this.jobs.set(job.id, job);
      }
      queueMicrotask(() => this.pump());
    })().catch((error) => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  subscribe(listener: (event: JobEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private broadcast(event: JobEvent) {
    for (const listener of this.listeners) listener(event);
  }

  /** Sends progress updates at most ~4 times per second per job. */
  private emit(job: JobView, immediate = false) {
    const pending = this.throttled.get(job.id);
    if (immediate) {
      if (pending) clearTimeout(pending);
      this.throttled.delete(job.id);
      this.broadcast({ type: "job", job: { ...job } });
    } else if (!pending) {
      this.throttled.set(
        job.id,
        setTimeout(() => {
          this.throttled.delete(job.id);
          if (this.jobs.has(job.id)) this.broadcast({ type: "job", job: { ...job } });
        }, 250),
      );
    }
  }

  private async persist(job: JobView) {
    const row = toRow(job);
    await db.insert(jobsTable).values(row).onConflictDoUpdate({ target: jobsTable.id, set: row });
  }

  list(): JobView[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): JobView {
    const job = this.jobs.get(id);
    if (!job) throw new AppError("NOT_FOUND", "Job not found");
    return job;
  }

  async add(requests: JobRequest[]): Promise<JobView[]> {
    await this.ready();
    if (!Array.isArray(requests) || !requests.length || requests.length > 500) throw new AppError("INVALID_INPUT", "Nothing to download");
    const prepared: Array<Pick<JobView, "title" | "sourceType" | "sourceUrl" | "extractor" | "segments" | "merge" | "output">> = [];
    for (const request of requests) {
      const output = sanitizeOutput(request.output);
      let base: Pick<JobView, "title" | "sourceType" | "sourceUrl" | "extractor">;
      let duration: number | null = null;
      if (request.mediaId) {
        const { info } = getRecord(request.mediaId);
        base = { title: info.title, sourceType: info.sourceType, sourceUrl: info.url, extractor: info.extractor };
        duration = info.duration;
      } else if (request.url) {
        const url = await assertSafeUrl(request.url);
        base = { title: request.title?.slice(0, 300) || url, sourceType: "url", sourceUrl: url, extractor: "" };
      } else {
        throw new AppError("INVALID_INPUT", "Missing source");
      }
      const segments: Segment[] | null = request.segments?.length ? normalizeSegments(request.segments.slice(0, 100), duration) : null;
      const merge = !!request.merge && !!segments && segments.length > 1;
      // Without merging, every clip is its own job so it can be tracked, cancelled and retried.
      const groups = segments && !merge ? segments.map((s) => [s]) : [segments];
      for (const group of groups) prepared.push({ ...base, segments: group, merge, output });
    }
    const now = Date.now();
    const created: JobView[] = prepared.map((item, i) => ({
      ...item,
      id: crypto.randomBytes(8).toString("hex"),
      status: "queued",
      stage: "queued",
      thumbnail: null,
      progress: 0,
      speed: null,
      eta: null,
      downloadedBytes: null,
      sourceBytes: null,
      strategy: null,
      outputPath: null,
      outputName: null,
      outputSize: null,
      errorCode: null,
      errorMessage: null,
      log: "",
      createdAt: new Date(now + i).toISOString(),
      startedAt: null,
      finishedAt: null,
    }));
    for (const job of created) {
      const thumbnail = this.list().find((j) => j.sourceUrl === job.sourceUrl && j.thumbnail)?.thumbnail ?? null;
      job.thumbnail = thumbnail;
      this.jobs.set(job.id, job);
      await this.persist(job);
      this.emit(job, true);
    }
    this.pump();
    return created;
  }

  setConcurrency(value: number) {
    this.concurrency = value;
    this.pump();
  }

  private pump() {
    if (this.stopping) return;
    const queued = [...this.jobs.values()].filter((j) => j.status === "queued").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const job of queued) {
      if (this.running.size >= this.concurrency) break;
      const controller = new AbortController();
      const entry = { controller, done: Promise.resolve() };
      this.running.set(job.id, entry);
      entry.done = this.execute(job, controller).catch((error) => console.error("[kesit] job crashed", error));
    }
  }

  private async execute(job: JobView, controller: AbortController) {
    Object.assign(job, { status: "running", stage: "preparing", progress: 0, startedAt: new Date().toISOString() });
    const directory = path.join(/*turbopackIgnore: true*/ TEMP_DIR, "jobs", job.id);
    const log = (line: string) => {
      job.log = `${job.log}${line}\n`.slice(-20_000);
    };
    try {
      await this.persist(job);
      this.emit(job, true);
      ensureDir(directory);
      const result = await executeJob(
        {
          sourceType: job.sourceType,
          sourceUrl: job.sourceUrl,
          title: job.title,
          segments: job.segments,
          merge: job.merge,
          output: job.output,
        },
        {
          signal: controller.signal,
          dir: directory,
          log,
          update: (patch) => {
            const stageChanged = patch.stage && patch.stage !== job.stage;
            Object.assign(job, patch);
            if (patch.downloadedBytes !== undefined && patch.downloadedBytes !== null) job.downloadedBytes = Math.round(patch.downloadedBytes);
            this.emit(job, !!stageChanged);
          },
        },
      );
      Object.assign(job, result, { status: "completed", stage: "done", progress: 1 });
    } catch (error) {
      const failure = toAppError(error);
      if (controller.signal.aborted) {
        Object.assign(job, this.stopping ? { status: "failed", errorCode: "INTERRUPTED", errorMessage: "Interrupted" } : { status: "canceled" });
        log("Canceled");
      } else {
        console.error(`[kesit] job ${job.id} failed: ${failure.message}`);
        Object.assign(job, { status: "failed", errorCode: failure.code, errorMessage: failure.message.slice(0, 1000) });
        log(`Error: ${failure.message}`);
      }
    } finally {
      Object.assign(job, { speed: null, eta: null, finishedAt: new Date().toISOString() });
      this.running.delete(job.id);
      await fsp.rm(/*turbopackIgnore: true*/ directory, { recursive: true, force: true }).catch(() => {});
      if (this.jobs.has(job.id)) {
        await this.persist(job).catch((error) => console.error("[kesit] could not save job", error));
        this.emit(job, true);
      }
      this.pump();
    }
  }

  async cancel(id: string) {
    await this.ready();
    const job = this.get(id);
    const active = this.running.get(id);
    if (active) {
      active.controller.abort();
      await active.done;
    } else if (job.status === "queued") {
      Object.assign(job, { status: "canceled", finishedAt: new Date().toISOString() });
      await this.persist(job);
      this.emit(job, true);
    }
  }

  async retry(id: string) {
    await this.ready();
    const job = this.get(id);
    if (!FINISHED.includes(job.status)) return;
    Object.assign(job, {
      status: "queued",
      stage: "queued",
      progress: 0,
      speed: null,
      eta: null,
      downloadedBytes: null,
      strategy: null,
      outputPath: null,
      outputName: null,
      outputSize: null,
      errorCode: null,
      errorMessage: null,
      log: "",
      startedAt: null,
      finishedAt: null,
      createdAt: new Date().toISOString(),
    });
    await this.persist(job);
    this.emit(job, true);
    this.pump();
  }

  async remove(id: string, deleteFile: boolean) {
    await this.ready();
    const job = this.get(id);
    await this.cancel(id);
    if (deleteFile && job.outputPath) await fsp.rm(/*turbopackIgnore: true*/ job.outputPath, { force: true });
    this.jobs.delete(id);
    await db.delete(jobsTable).where(eq(jobsTable.id, id));
    this.broadcast({ type: "removed", id });
  }

  async clearFinished() {
    await this.ready();
    const ids = [...this.jobs.values()].filter((j) => FINISHED.includes(j.status)).map((j) => j.id);
    if (!ids.length) return;
    for (const id of ids) this.jobs.delete(id);
    await db.delete(jobsTable).where(inArray(jobsTable.id, ids));
    for (const id of ids) this.broadcast({ type: "removed", id });
  }

  async shutdown() {
    this.stopping = true;
    const active = [...this.running.values()];
    for (const entry of active) entry.controller.abort();
    await Promise.allSettled(active.map((e) => e.done));
  }
}

const g = globalThis as typeof globalThis & { __kesitJobs?: JobQueue };
export const jobQueue = (g.__kesitJobs ??= new JobQueue());
