import { bigint, boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { ErrorCode, JobStage, JobStatus, OutputOptions, Segment } from "../lib/shared/types";

// Keep in sync with the idempotent DDL in ./ensure.ts (used by the embedded desktop database).

export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    status: text("status").$type<JobStatus>().notNull(),
    stage: text("stage").$type<JobStage>().notNull(),
    title: text("title").notNull(),
    thumbnail: text("thumbnail"),
    sourceType: text("source_type").$type<"url" | "local">().notNull(),
    sourceUrl: text("source_url").notNull(),
    extractor: text("extractor").notNull().default(""),
    segments: jsonb("segments").$type<Segment[] | null>(),
    merge: boolean("merge").notNull().default(false),
    output: jsonb("output").$type<OutputOptions>().notNull(),
    downloadedBytes: bigint("downloaded_bytes", { mode: "number" }),
    sourceBytes: bigint("source_bytes", { mode: "number" }),
    strategy: text("strategy"),
    outputPath: text("output_path"),
    outputName: text("output_name"),
    outputSize: bigint("output_size", { mode: "number" }),
    errorCode: text("error_code").$type<ErrorCode>(),
    errorMessage: text("error_message"),
    log: text("log").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [index("jobs_created_idx").on(table.createdAt)],
);
