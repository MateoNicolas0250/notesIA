// Prueba de migración con datos: lleva una base temporal hasta 0066, la llena con filas
// sintéticas, aplica todo lo pendiente y comprueba que lo que se queda no cambia.
//   bun run db:test:migration-data:local
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Client } from "pg";
import { type MigrationDataCase, migrationDataCases, type Snapshot } from "./migration-data-cases";
import { applyPendingMigrations, readAppliedMigrations, withTemporaryDatabase } from "./migrations";

const BASELINE = "0066_cursor_descanso_racha.sql";
const DROP_VERIFICATIONS = "0067_quitar_verificaciones.sql";
const TIMEOUT_MS = 60_000;
const baselineSeed = readFileSync(new URL("./migration-data-seed.sql", import.meta.url), "utf8");

/** Igual que los ejecutores: todo lo pendiente en una sola transacción. */
async function migrate(db: Client, through?: string) {
  try {
    await db.query("BEGIN");
    await applyPendingMigrations(db, await readAppliedMigrations(db), { through });
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

function withSeededBaseline(run: (db: Client) => Promise<void>) {
  return withTemporaryDatabase(async (db) => {
    await db.query("SET TIME ZONE 'UTC'");
    await migrate(db, BASELINE);
    await db.query(baselineSeed);
    for (const { seed } of migrationDataCases) if (seed) await db.query(seed);
    await run(db);
  });
}

const quote = (name: string) =>
  name
    .split(".")
    .map((part) => `"${part}"`)
    .join(".");

const sortRows = (rows: Snapshot[string]["rows"]) =>
  rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

async function columnsByTable(db: Client) {
  const result = await db.query<{ table: string; columns: string[] }>(
    `select t.table_schema || '.' || t.table_name as table,
       array_agg(c.column_name::text order by c.ordinal_position) as columns
     from information_schema.tables t
     join information_schema.columns c using (table_schema, table_name)
     where t.table_schema in ('autenticacion', 'dominio', 'public') and t.table_type = 'BASE TABLE'
     group by 1 order by 1`,
  );
  return new Map(result.rows.map((row) => [row.table, row.columns]));
}

/**
 * Foto de los datos. Con `like`, solo las tablas y columnas de esa foto que sigan existiendo,
 * para que las columnas nuevas no cuenten y las que falten se noten al comparar.
 */
async function snapshot(db: Client, like?: Snapshot) {
  const existing = await columnsByTable(db);
  const result: Snapshot = {};
  for (const table of like ? Object.keys(like) : existing.keys()) {
    const current = existing.get(table);
    if (!current) continue;
    const columns = like?.[table]?.columns.filter((column) => current.includes(column)) ?? current;
    const rows = await db.query<{ row: Snapshot[string]["rows"][number] }>(
      `select to_jsonb(t) as row
       from (select ${columns.map(quote).join(", ")} from ${quote(table)}) t`,
    );
    result[table] = { columns, rows: sortRows(rows.rows.map(({ row }) => row)) };
  }
  // Cada migración nueva se registra; solo importa que el historial hasta 0066 siga igual.
  const history = result["public.migraciones"];
  if (like && history) history.rows = history.rows.filter((row) => String(row.version) <= BASELINE);
  return result;
}

function removeDeclared(expected: Snapshot, removes: NonNullable<MigrationDataCase["removes"]>) {
  for (const item of removes) {
    const [schema, name, column] = item.split(".");
    const key = `${schema}.${name}`;
    const table = expected[key];
    if (!table) continue;
    if (!column) {
      delete expected[key];
      continue;
    }
    table.columns = table.columns.filter((current) => current !== column);
    for (const row of table.rows) delete row[column];
  }
}

/** Estructura y permisos de una tabla, para comparar antes y después de revertir. */
async function tableStructure(db: Client, table: string) {
  const result = await db.query(
    `select pg_get_userbyid(c.relowner) as owner,
       (select jsonb_agg(item::text order by item::text) from unnest(c.relacl) item) as grants,
       (select jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod),
            a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) order by a.attnum)
          from pg_attribute a
          left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
          where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns,
       (select jsonb_agg(conname || ': ' || pg_get_constraintdef(oid) order by conname)
          from pg_constraint where conrelid = c.oid) as constraints,
       (select jsonb_agg(pg_get_indexdef(indexrelid) order by pg_get_indexdef(indexrelid))
          from pg_index where indrelid = c.oid) as indexes
     from pg_class c where c.oid = to_regclass($1)`,
    [table],
  );
  return result.rows[0];
}

test(
  "la semilla deja al menos una fila en cada tabla de 0066",
  () =>
    withSeededBaseline(async (db) => {
      const tables = await snapshot(db);
      const empty = Object.keys(tables).filter((table) => !tables[table]?.rows.length);
      expect(empty).toEqual([]);
    }),
  TIMEOUT_MS,
);

test(
  "aplicar lo pendiente conserva los datos de todo lo que se queda",
  () =>
    withSeededBaseline(async (db) => {
      const expected = await snapshot(db);
      for (const { removes } of migrationDataCases) removeDeclared(expected, removes ?? []);
      await migrate(db);
      const actual = await snapshot(db, expected);
      for (const { intendedChanges } of migrationDataCases) intendedChanges?.(expected, actual);
      for (const table of Object.values(expected)) sortRows(table.rows);
      expect(actual).toEqual(expected);
    }),
  TIMEOUT_MS,
);

test(
  "lo que cada tarea retira ya no existe y sus comprobaciones pasan",
  () =>
    withSeededBaseline(async (db) => {
      const before = await columnsByTable(db);
      await migrate(db);
      const after = await columnsByTable(db);
      const exists = (tables: typeof before, item: string) => {
        const [schema, name, column] = item.split(".");
        const columns = tables.get(`${schema}.${name}`);
        return column ? Boolean(columns?.includes(column)) : Boolean(columns);
      };
      for (const { name, removes = [], verify } of migrationDataCases) {
        for (const item of removes)
          expect({ name, item, before: exists(before, item), after: exists(after, item) }).toEqual({
            name,
            item,
            before: true,
            after: false,
          });
        await verify?.(db);
      }
    }),
  TIMEOUT_MS,
);

test(
  "0067 se niega a borrar verificaciones sin caducar y no cambia nada",
  () =>
    withSeededBaseline(async (db) => {
      await db.query(
        `insert into autenticacion.verificaciones (identificador, valor, expira_en)
         values ('synthetic-live', 'synthetic', now() + interval '1 hour')`,
      );
      const before = await snapshot(db);
      await expect(migrate(db)).rejects.toThrow(
        "0067 refused: autenticacion.verificaciones has unexpired rows",
      );
      expect(await snapshot(db)).toEqual(before);
    }),
  TIMEOUT_MS,
);

test(
  "la reversión de 0067 recupera la tabla, sus índices y sus permisos",
  () =>
    withSeededBaseline(async (db) => {
      const original = await tableStructure(db, "autenticacion.verificaciones");
      await migrate(db, DROP_VERIFICATIONS);
      await db.query(
        readFileSync(new URL(`../rollback/${DROP_VERIFICATIONS}`, import.meta.url), "utf8"),
      );
      expect(await tableStructure(db, "autenticacion.verificaciones")).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_VERIFICATIONS)).toBe(false);
    }),
  TIMEOUT_MS,
);
