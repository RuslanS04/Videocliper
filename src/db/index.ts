import { mkdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { Pool } from "pg";

/**
 * Web/preview deployments use PostgreSQL via DATABASE_URL.
 * The Windows desktop app uses PGlite (embedded PostgreSQL) stored in the user's app data folder,
 * so both run the same Drizzle schema without requiring a database server.
 */
function createDatabase(): NodePgDatabase {
  if (process.env.KESIT_DESKTOP === "1") {
    const directory = path.join(/*turbopackIgnore: true*/ process.env.KESIT_DATA_DIR ?? ".", "db");
    mkdirSync(/*turbopackIgnore: true*/ directory, { recursive: true });
    return drizzlePglite(new PGlite(directory)) as unknown as NodePgDatabase;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  return drizzle(new Pool({ connectionString: databaseUrl }));
}

const globalForDb = globalThis as typeof globalThis & { __kesitDb?: NodePgDatabase };

export const db = (globalForDb.__kesitDb ??= createDatabase());
