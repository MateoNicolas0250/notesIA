// Aplica las migraciones pendientes a una base remota (producción).
//
//   MIGRATION_DATABASE_URL=postgresql://admin@host:puerto/notesia_db \
//     bun packages/db/scripts/migrate-remote.ts notesia_db
//
// El nombre de la base se repite como argumento para confirmar el destino.
// La conexión necesita poder hacer SET ROLE postgres: las migraciones fijan
// privilegios por defecto "for role postgres", así que ese rol (sin login) es
// el dueño de todos los objetos, igual que en local. Sin contraseña en la URL,
// pg la toma de ~/.pgpass.
import { Client } from "pg";
import {
  applyPendingMigrations,
  beginMigrationTransaction,
  readAppliedMigrations,
} from "./migrations";

const confirmed = process.argv[2];
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("Define MIGRATION_DATABASE_URL");
const database = new URL(url).pathname.slice(1);
if (!confirmed || confirmed !== database)
  throw new Error(`Confirma el destino repitiendo el nombre de la base (${database})`);
if (database === "notesia_dev") throw new Error("Para la base local usa db:migrate:local");

const client = new Client({ connectionString: url });

try {
  await client.connect();
  await beginMigrationTransaction(client);
  await client.query("SET LOCAL ROLE postgres");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('notesia-migrations'))");
  await applyPendingMigrations(client, await readAppliedMigrations(client), {
    onApplied: (file) => console.log(`Applied ${file} on ${database}`),
  });
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
