// Lógica común de los ejecutores y las pruebas de migración: transacción, orden, suma de
// verificación, tabla de control y base temporal. El bloqueo y el rol los fija quien llama.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import {
  assertApprovedLocalDatabase,
  type DatabaseTargetIdentity,
  databaseTargetIdentitySql,
} from "../src/local-database-guard";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** Nombres de las migraciones, en orden de aplicación. */
export function listMigrations() {
  return readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
}

export function readMigration(file: string) {
  return readFileSync(join(migrationsDir, file), "utf8");
}

/** Crea la tabla de control si falta y devuelve lo aplicado (versión y suma de verificación). */
export async function readAppliedMigrations(client: Client) {
  await client.query(`CREATE TABLE IF NOT EXISTS public.migraciones (
    version text primary key,
    suma_verificacion text not null,
    aplicada_en timestamptz not null default now()
  )`);
  const existing = await client.query<{ version: string; checksum: string }>(
    "SELECT version, suma_verificacion AS checksum FROM public.migraciones",
  );
  return new Map(existing.rows.map((row) => [row.version, row.checksum]));
}

/**
 * Abre la transacción de las migraciones, siempre en READ COMMITTED aunque la base tenga otro
 * valor predeterminado. En repetible, la primera consulta fija lo que se ve antes de que las
 * migraciones bloqueen: lo confirmado mientras esperan quedaría fuera de las copias y se
 * perdería al borrar la tabla de origen.
 */
export async function beginMigrationTransaction(client: Client) {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
}

type ApplyOptions = {
  /** Última migración que se aplica; sin ella, todas las pendientes. */
  through?: string;
  /** Solo registra las pendientes, sin ejecutarlas. */
  recordOnly?: boolean;
  onApplied?: (file: string) => void;
};

/** Aplica en orden lo pendiente, dentro de la transacción de `beginMigrationTransaction`. */
export async function applyPendingMigrations(
  client: Client,
  applied: Map<string, string>,
  options: ApplyOptions = {},
) {
  const isolation = await client.query<{ level: string }>(
    "SELECT current_setting('transaction_isolation') AS level",
  );
  if (isolation.rows[0]?.level !== "read committed")
    throw new Error("Migrations require a read committed transaction");
  const files = listMigrations();
  if (options.through && !files.includes(options.through))
    throw new Error(`Unknown migration: ${options.through}`);
  for (const file of files) {
    if (options.through && file > options.through) break;
    const sql = readMigration(file);
    const checksum = createHash("sha256").update(sql).digest("hex");
    const recorded = applied.get(file);
    if (recorded) {
      if (recorded !== checksum) throw new Error(`Migration changed after application: ${file}`);
      continue;
    }
    if (!options.recordOnly) await client.query(sql);
    await client.query(
      "INSERT INTO public.migraciones (version, suma_verificacion) VALUES ($1, $2)",
      [file, checksum],
    );
    options.onApplied?.(file);
  }
}

/** Crea una base temporal en la PostgreSQL local aprobada y la elimina al terminar. */
export async function withTemporaryDatabase(run: (db: Client) => Promise<void>) {
  const database = `notesia_migration_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const adminConfig = { host: "127.0.0.1", port: 5432, user: "postgres" } as const;
  const admin = new Client({ ...adminConfig, database: "postgres" });
  let created = false;
  try {
    await admin.connect();
    const target = await admin.query<DatabaseTargetIdentity>(databaseTargetIdentitySql);
    if (!target.rows[0]) throw new Error("Migration smoke test could not identify PostgreSQL");
    assertApprovedLocalDatabase(target.rows[0], "postgres", process.env);
    const role = await admin.query("select 1 from pg_roles where rolname = 'notesia_app'");
    if (!role.rowCount) throw new Error("Local notesia_app role is required");
    await admin.query(`create database "${database}"`);
    created = true;
    const testDb = new Client({ ...adminConfig, database });
    try {
      await testDb.connect();
      await run(testDb);
    } finally {
      await testDb.end();
    }
  } finally {
    if (created) await admin.query(`drop database "${database}"`);
    await admin.end();
  }
}
