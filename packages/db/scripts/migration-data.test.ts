// Prueba de migración con datos: lleva una base temporal hasta 0066, la llena con filas
// sintéticas, aplica todo lo pendiente y comprueba que lo que se queda no cambia.
//   bun run db:test:migration-data:local
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { type MigrationDataCase, migrationDataCases, type Snapshot } from "./migration-data-cases";
import { applyPendingMigrations, readAppliedMigrations, withTemporaryDatabase } from "./migrations";

const BASELINE = "0066_cursor_descanso_racha.sql";
const DROP_VERIFICATIONS = "0067_quitar_verificaciones.sql";
const UNIFY_AUDIT = "0068_unir_auditoria.sql";
const OLD_AUDIT_TABLES = ["dominio.auditoria_admin", "dominio.auditoria_eliminaciones"];
const TIMEOUT_MS = 60_000;
const REFUSAL_0067 = "0067 refused: autenticacion.verificaciones has unexpired rows";
/**
 * Columnas que nunca tienen un valor distinto del que dejaría reiniciarlas (NULL o su
 * predeterminado). Para el resto, la semilla debe tener al menos uno.
 */
const WITHOUT_DISTINCT_VALUE: Record<string, string> = {
  "autenticacion.usuarios.avatar":
    "al insertar, el trigger de 0052 copia el avatar al perfil y lo deja en NULL",
  "dominio.eventos_calendario.origen":
    "eventos_calendario_origen_ck solo admite 'manual', el predeterminado",
  "dominio.latido_procesos.id": "latido_procesos_id_check solo admite true, el predeterminado",
};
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

/** Posición de cada secuencia que alimenta una columna de la foto ("esquema.tabla.columna"). */
async function sequencePositions(db: Client, like: Snapshot) {
  const existing = await columnsByTable(db);
  const result: Record<string, unknown> = {};
  for (const [table, { columns }] of Object.entries(like)) {
    for (const column of columns.filter((name) => existing.get(table)?.includes(name))) {
      const owned = await db.query<{ sequence: string | null }>(
        "select pg_get_serial_sequence($1, $2) as sequence",
        [quote(table), column],
      );
      const sequence = owned.rows[0]?.sequence;
      if (!sequence) continue;
      const position = await db.query(`select last_value, is_called from ${sequence}`);
      result[`${table}.${column}`] = position.rows[0];
    }
  }
  return result;
}

/** Columnas donde anular la columna o recrearla dejaría los mismos datos. */
async function columnsWithoutDistinctValue(db: Client, tables: Snapshot) {
  const result: string[] = [];
  for (const [table, { columns }] of Object.entries(tables)) {
    const info = await db.query<{
      column: string;
      type: string;
      fallback: string | null;
      sequence: string | null;
    }>(
      `select a.attname as column, format_type(a.atttypid, a.atttypmod) as type,
         case when a.attgenerated = '' then pg_get_expr(d.adbin, d.adrelid) end as fallback,
         pg_get_serial_sequence($1, a.attname) as sequence
       from pg_attribute a
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = to_regclass($1) and a.attname = any($2)`,
      [quote(table), columns],
    );
    for (const { column, type, fallback, sequence } of info.rows) {
      const name = quote(column);
      // Al recrear una columna con secuencia se numera desde 1: hace falta un número mayor
      // que la cantidad de filas. Un predeterminado volátil (now, uuid) nunca se repite.
      const distinct = sequence
        ? `${name} > (select count(*) from ${quote(table)})`
        : fallback
          ? `to_jsonb(${name}) <> to_jsonb((${fallback})::${type})`
          : `${name} is not null`;
      const found = await db.query(`select 1 from ${quote(table)} where ${distinct} limit 1`);
      if (!found.rowCount) result.push(`${table}.${column}`);
    }
  }
  return result.sort();
}

/** Lo que de verdad desaparece: lo retirado que no se ha trasladado a otro sitio. */
const droppedItems = () =>
  migrationDataCases.flatMap(({ removes = [], relocated = {} }) =>
    removes.filter((item) => !(item in relocated)),
  );

const rollbackSql = (migration: string) =>
  readFileSync(new URL(`../rollback/${migration}`, import.meta.url), "utf8");

/**
 * Abre una segunda sesión sobre la base temporal, deja `write` sin confirmar, lanza la
 * migración hasta `through`, espera a que se detenga y confirma. Devuelve cómo terminó.
 */
async function migrateDuringWrite(
  db: Client,
  through: string,
  write: (writer: Client) => Promise<unknown>,
) {
  const session = await db.query<{ database: string; pid: number }>(
    "select current_database() as database, pg_backend_pid() as pid",
  );
  const { database, pid } = session.rows[0] as { database: string; pid: number };
  const writer = new Client({ host: "127.0.0.1", port: 5432, user: "postgres", database });
  await writer.connect();
  let outcome: Promise<string> | undefined;
  try {
    await writer.query("BEGIN");
    await write(writer);
    outcome = migrate(db, through).then(
      () => "migrated",
      (error: Error) => error.message,
    );
    await waitUntilBlocked(writer, pid);
    await writer.query("COMMIT");
    return await outcome;
  } finally {
    await writer.end();
    await outcome;
  }
}

/** Todo lo que debe recuperar la reversión de 0068: tablas, filas y función de purga. */
async function auditState(db: Client) {
  const tables = [];
  for (const table of OLD_AUDIT_TABLES) {
    const rows = await db.query(`select to_jsonb(t) as row from ${quote(table)} t order by id`);
    tables.push({ structure: await tableStructure(db, table), rows: rows.rows });
  }
  return { tables, purge: await purgeFunction(db) };
}

async function purgeFunction(db: Client) {
  const result = await db.query(
    `select pg_get_functiondef(p.oid) as definition, pg_get_userbyid(p.proowner) as owner,
       p.proacl::text as grants
     from pg_proc p
     where p.oid = 'dominio.purgar_auditoria_eliminaciones()'::regprocedure`,
  );
  return result.rows[0];
}

function insertLiveVerification(client: Client) {
  return client.query(
    `insert into autenticacion.verificaciones (identificador, valor, expira_en)
     values ('synthetic-live', 'synthetic', now() + interval '3 minutes')`,
  );
}

/** Espera a que la conexión `pid` quede detenida esperando un bloqueo. */
async function waitUntilBlocked(observer: Client, pid: number) {
  for (let attempt = 0; attempt < 500; attempt++) {
    const waiting = await observer.query("select 1 from pg_locks where pid = $1 and not granted", [
      pid,
    ]);
    if (waiting.rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The migration never waited for a lock");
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
  "cada columna que se queda tiene un valor que anularla o recrearla no reproduciría",
  () =>
    withSeededBaseline(async (db) => {
      const surviving = await snapshot(db);
      removeDeclared(surviving, droppedItems());
      expect(await columnsWithoutDistinctValue(db, surviving)).toEqual(
        Object.keys(WITHOUT_DISTINCT_VALUE).sort(),
      );
    }),
  TIMEOUT_MS,
);

test(
  "aplicar lo pendiente conserva los datos de todo lo que se queda",
  () =>
    withSeededBaseline(async (db) => {
      const expected = await snapshot(db);
      removeDeclared(expected, droppedItems());
      await migrate(db);
      const actual = await snapshot(db, expected);
      for (const { relocated = {} } of migrationDataCases)
        for (const [table, query] of Object.entries(relocated)) {
          const moved = await db.query(`select to_jsonb(t) as row from (${query}) t`);
          actual[table] = {
            columns: expected[table]?.columns ?? [],
            rows: sortRows(moved.rows.map(({ row }) => row)),
          };
        }
      for (const { intendedChanges } of migrationDataCases) intendedChanges?.(expected, actual);
      for (const table of Object.values(expected)) sortRows(table.rows);
      expect(actual).toEqual(expected);
    }),
  TIMEOUT_MS,
);

test(
  "aplicar lo pendiente no mueve las secuencias de las columnas que se quedan",
  () =>
    withSeededBaseline(async (db) => {
      const surviving = await snapshot(db);
      removeDeclared(surviving, droppedItems());
      const before = await sequencePositions(db, surviving);
      await migrate(db);
      expect(await sequencePositions(db, surviving)).toEqual(before);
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
  "0067 se niega a borrar una verificación que caduca en unos minutos y no cambia nada",
  () =>
    withSeededBaseline(async (db) => {
      await insertLiveVerification(db);
      const before = await snapshot(db);
      await expect(migrate(db)).rejects.toThrow(REFUSAL_0067);
      expect(await snapshot(db)).toEqual(before);
    }),
  TIMEOUT_MS,
);

test(
  "0067 espera a quien esté escribiendo y no borra lo que deje sin caducar",
  () =>
    withSeededBaseline(async (db) => {
      expect(await migrateDuringWrite(db, DROP_VERIFICATIONS, insertLiveVerification)).toBe(
        REFUSAL_0067,
      );
    }),
  TIMEOUT_MS,
);

test(
  "la reversión de 0067 recupera la tabla, sus índices y sus permisos",
  () =>
    withSeededBaseline(async (db) => {
      const original = await tableStructure(db, "autenticacion.verificaciones");
      await migrate(db, DROP_VERIFICATIONS);
      await db.query(rollbackSql(DROP_VERIFICATIONS));
      expect(await tableStructure(db, "autenticacion.verificaciones")).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_VERIFICATIONS)).toBe(false);
    }),
  TIMEOUT_MS,
);

test(
  "0068 espera a quien esté auditando y no pierde su fila",
  () =>
    withSeededBaseline(async (db) => {
      const id = "d3000000-0000-4000-8000-0000000000aa";
      await migrateDuringWrite(db, UNIFY_AUDIT, (writer) =>
        writer.query(
          `insert into dominio.auditoria_admin (id, actor_id, accion, objetivo_id)
           values ($1, $1, 'role.removed', $1)`,
          [id],
        ),
      );
      const kept = await db.query("select 1 from dominio.auditoria where id = $1", [id]);
      expect(kept.rowCount).toBe(1);
    }),
  TIMEOUT_MS,
);

test(
  "0068 deja la auditoría tan protegida como cada tabla original",
  () =>
    withSeededBaseline(async (db) => {
      const originals = [];
      for (const table of OLD_AUDIT_TABLES)
        originals.push((await tableStructure(db, table))?.grants);
      await migrate(db, UNIFY_AUDIT);
      const unified = (await tableStructure(db, "dominio.auditoria"))?.grants;
      // La aplicación solo puede leer y añadir; los privilegios por defecto le darían también
      // actualizar y borrar. Cada tabla original debe tener exactamente los mismos permisos.
      expect(originals).toEqual(OLD_AUDIT_TABLES.map(() => unified));
    }),
  TIMEOUT_MS,
);

const ADMIN_ROW = {
  categoria: "admin",
  accion: "role.assigned",
  actor_id: "a0000000-0000-4000-8000-000000000002",
  objetivo_id: "a0000000-0000-4000-8000-000000000001",
};
const DELETION_ROW = {
  categoria: "deletion",
  accion: "requested",
  sujeto_hash: `\\x${"ab".repeat(32)}`,
  registrado_en: "2026-01-01T00:00:00Z",
  expira_en: "2027-01-01T00:00:00Z",
};
/** Filas que no respetan la forma de su categoría. */
const INVALID_AUDIT_ROWS: Record<string, Record<string, unknown>> = {
  "categoría desconocida": { ...ADMIN_ROW, categoria: "other" },
  "panel sin actor": { ...ADMIN_ROW, actor_id: null },
  "panel sin afectado": { ...ADMIN_ROW, objetivo_id: null },
  "panel con sujeto": { ...ADMIN_ROW, sujeto_hash: DELETION_ROW.sujeto_hash },
  "panel con retención": { ...ADMIN_ROW, expira_en: "2099-01-01T00:00:00Z" },
  "panel con acción de eliminación": { ...ADMIN_ROW, accion: "requested" },
  "panel con detalle libre": { ...ADMIN_ROW, detalle: { email: "x@example.test" } },
  "panel con detalle que no es objeto": { ...ADMIN_ROW, detalle: "[]" },
  "eliminación con actor": { ...DELETION_ROW, actor_id: ADMIN_ROW.actor_id },
  "eliminación con afectado": { ...DELETION_ROW, objetivo_id: ADMIN_ROW.objetivo_id },
  "eliminación con detalle": { ...DELETION_ROW, detalle: { kind: "suggestion", text: "x" } },
  "eliminación sin sujeto": { ...DELETION_ROW, sujeto_hash: null },
  "eliminación con sujeto corto": { ...DELETION_ROW, sujeto_hash: "\\xabcd" },
  "eliminación sin retención": { ...DELETION_ROW, expira_en: null },
  "eliminación ya vencida al registrarse": {
    ...DELETION_ROW,
    expira_en: DELETION_ROW.registrado_en,
  },
  "eliminación con acción del panel": { ...DELETION_ROW, accion: "role.assigned" },
};

/** Inserta como la aplicación y devuelve el SQLSTATE del rechazo, o "accepted". */
async function insertAuditAsApp(db: Client, values: Record<string, unknown>) {
  const row = { id: crypto.randomUUID(), ...values };
  const names = Object.keys(row);
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL ROLE notesia_app");
    await db.query(
      `insert into dominio.auditoria (${names.join(", ")})
       values (${names.map((_, index) => `$${index + 1}`).join(", ")})`,
      Object.values(row),
    );
    return "accepted";
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await db.query("ROLLBACK");
  }
}

test(
  "0068 exige a cada categoría de la auditoría su forma",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AUDIT);
      const outcomes: Record<string, string | undefined> = {};
      const rows = { panel: ADMIN_ROW, eliminación: DELETION_ROW, ...INVALID_AUDIT_ROWS };
      for (const [name, row] of Object.entries(rows))
        outcomes[name] = await insertAuditAsApp(db, row);
      expect(outcomes).toEqual({
        panel: "accepted",
        eliminación: "accepted",
        ...Object.fromEntries(Object.keys(INVALID_AUDIT_ROWS).map((name) => [name, "23514"])),
      });
    }),
  TIMEOUT_MS,
);

test(
  "la purga de la aplicación borra solo las filas de eliminación vencidas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AUDIT);
      // Todo lo demás es antiguo: la purga no debe confundir antigüedad con vencimiento.
      const ids = async () =>
        (await db.query<{ id: string }>("select id from dominio.auditoria order by id")).rows.map(
          (row) => row.id,
        );
      const before = await ids();
      await db.query("SET ROLE notesia_app");
      const purged = await db.query("select dominio.purgar_auditoria_eliminaciones() as count");
      await db.query("RESET ROLE");
      expect({ count: purged.rows[0]?.count, remaining: await ids() }).toEqual({
        count: 1,
        remaining: before.filter((id) => id !== "d2000000-0000-4000-8000-000000000002"),
      });
    }),
  TIMEOUT_MS,
);

test(
  "la reversión de 0068 recupera las dos tablas, sus filas, sus permisos y la purga",
  () =>
    withSeededBaseline(async (db) => {
      const original = await auditState(db);
      await migrate(db, UNIFY_AUDIT);
      await db.query(rollbackSql(UNIFY_AUDIT));
      expect(await auditState(db)).toEqual(original);
      const unified = await db.query("select to_regclass('dominio.auditoria') as table");
      expect(unified.rows[0]?.table).toBeNull();
      expect((await readAppliedMigrations(db)).has(UNIFY_AUDIT)).toBe(false);
    }),
  TIMEOUT_MS,
);
