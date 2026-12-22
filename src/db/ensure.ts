import { sql } from "drizzle-orm";
import { db } from "./index";

/** Idempotent schema bootstrap so the desktop app's embedded database needs no migration tooling. */
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS app_settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id text PRIMARY KEY,
    status text NOT NULL,
    stage text NOT NULL,
    title text NOT NULL,
    thumbnail text,
    source_type text NOT NULL,
    source_url text NOT NULL,
    extractor text NOT NULL DEFAULT '',
    segments jsonb,
    merge boolean NOT NULL DEFAULT false,
    output jsonb NOT NULL,
    downloaded_bytes bigint,
    source_bytes bigint,
    strategy text,
    output_path text,
    output_name text,
    output_size bigint,
    error_code text,
    error_message text,
    log text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS jobs_created_idx ON jobs (created_at)`,
];

const g = globalThis as typeof globalThis & { __kesitSchema?: Promise<void> | null };

export function ensureSchema(): Promise<void> {
  g.__kesitSchema ??= (async () => {
    for (const statement of STATEMENTS) await db.execute(sql.raw(statement));
  })().catch((error) => {
    g.__kesitSchema = null;
    throw error;
  });
  return g.__kesitSchema;
}
