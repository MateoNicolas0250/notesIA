// Prueba de migración con datos: lleva una base temporal hasta 0066, la llena con filas
// sintéticas, aplica todo lo pendiente y comprueba que lo que se queda no cambia.
//   bun run db:test:migration-data:local
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Client, Pool } from "pg";
import { createApp } from "../../../apps/api/src/app";
import { createRiskReassessment } from "../../../apps/worker/src/risk-reassessment";
import { calendarEventUpdateSchema } from "../../contracts/src/index";
import { legalDocuments } from "../../contracts/src/legal-documents";
import { calculateAvailability } from "../../domain/src/availability";
import { remainingWorkMinutes } from "../../domain/src/planning";
import { localDayBounds, shiftLocalDate } from "../../domain/src/time";
import { createActivityRepository } from "../src/activity-repository";
import { createAdminRepository } from "../src/admin-repository";
import { createAiRepository } from "../src/ai-repository";
import { createCalendarEventRepository } from "../src/calendar-event-repository";
import { createNotificationPreferenceRepository } from "../src/notification-preference-repository";
import { createNotificationSchedulerRepository } from "../src/notification-scheduler-repository";
import { createPreferenceRepository } from "../src/preference-repository";
import { createPrivacyRepository } from "../src/privacy-repository";
import { createProfileRepository } from "../src/profile-repository";
import { createPushDeliveryRepository } from "../src/push-delivery-repository";
import { createRecoveryMailRepository } from "../src/recovery-mail-repository";
import { createVerificationMailRepository } from "../src/verification-mail-repository";
import { legalDocumentsStagingSql } from "./legal-documents-sql";
import {
  AI_API_KEYS,
  AI_CIPHER,
  AUTH_MAIL_SECRET,
  BUSY_DAY_TITLE,
  consentColumnsByAccount,
  consentUser,
  EXPECTED_CONSENTS,
  HISTORY_ACTOR,
  LAST_MUTATIONS,
  legalDocument,
  type MigrationDataCase,
  migrationDataCases,
  PROGRESS_FROM_TIME,
  PROGRESS_VERSION_JUMP,
  PUSH_CIPHER,
  PUSH_TOKENS,
  PUSH_USER,
  pushNotice,
  pushPlan,
  pushState,
  type Snapshot,
} from "./migration-data-cases";
import {
  applyPendingMigrations,
  beginMigrationTransaction,
  readAppliedMigrations,
  withTemporaryDatabase,
} from "./migrations";

const BASELINE = "0066_cursor_descanso_racha.sql";
const DROP_VERIFICATIONS = "0067_quitar_verificaciones.sql";
const UNIFY_AUDIT = "0068_unir_auditoria.sql";
const DROP_STREAK = "0069_quitar_racha.sql";
const DROP_EXTRAS = "0070_quitar_dias_diferentes_y_series.sql";
const DROP_HISTORY = "0071_quitar_historial_y_tiempo.sql";
const UNIFY_AI = "0072_unir_configuracion_ia.sql";
const DROP_RISK = "0073_quitar_tablas_de_riesgo.sql";
const DROP_PUSH_QUEUE = "0074_quitar_cola_push_y_bandeja.sql";
const PUSH_QUEUE_TABLES = ["dominio.bandeja_salida", "dominio.envios_push"];
const RISK_TABLES = [
  "dominio.riesgos_actuales",
  "dominio.riesgos_plan",
  "dominio.trabajo_no_asignado",
];
const OLD_AI_TABLES = [
  "dominio.proveedores_ia",
  "dominio.rutas_ia",
  "dominio.transiciones_ia",
  "dominio.sin_respuesta_ia",
  "dominio.sugerencias_asistente",
];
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
};
const baselineSeed = readFileSync(new URL("./migration-data-seed.sql", import.meta.url), "utf8");

/** Igual que los ejecutores: todo lo pendiente en una sola transacción. */
async function migrate(db: Client, through?: string) {
  try {
    await beginMigrationTransaction(db);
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

/** Condición que deja fuera las filas de `table` que alguna tarea borra a propósito. */
const keptRows = (table: string) =>
  ["true", ...migrationDataCases.flatMap(({ deletedRows = {} }) => deletedRows[table] ?? [])]
    .map((condition) => (condition === "true" ? condition : `(${condition}) is not true`))
    .join(" and ");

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
 * para que las columnas nuevas no cuenten y las que falten se noten al comparar. `filter`
 * limita las filas; la foto posterior a migrar nunca lo usa, para que lo que sobre se note.
 */
async function snapshot(db: Client, like?: Snapshot, filter?: (table: string) => string) {
  const existing = await columnsByTable(db);
  const result: Snapshot = {};
  for (const table of like ? Object.keys(like) : existing.keys()) {
    const current = existing.get(table);
    if (!current) continue;
    const columns = like?.[table]?.columns.filter((column) => current.includes(column)) ?? current;
    const rows = await db.query<{ row: Snapshot[string]["rows"][number] }>(
      `select to_jsonb(t) as row
       from (select ${columns.map(quote).join(", ")} from ${quote(table)}
         where ${filter?.(table) ?? "true"}) t`,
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
      // Una fila que se va a borrar a propósito no demuestra que la columna se conserve.
      const found = await db.query(
        `select 1 from ${quote(table)} where (${distinct}) and ${keptRows(table)} limit 1`,
      );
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
 * migración hasta `through`, espera a que se detenga, ejecuta `whileWaiting` en esa misma
 * transacción y confirma. Devuelve cómo terminó la migración.
 */
async function migrateDuringWrite(
  db: Client,
  through: string,
  write: (writer: Client) => Promise<unknown>,
  whileWaiting?: (writer: Client) => Promise<unknown>,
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
    await whileWaiting?.(writer);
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
      const expected = await snapshot(db, undefined, keptRows);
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
      const expected = await sequencePositions(db, surviving);
      await migrate(db);
      for (const { sequenceAdvances = {} } of migrationDataCases)
        for (const [column, rows] of Object.entries(sequenceAdvances)) {
          const position = expected[column] as { last_value: string };
          expected[column] = {
            ...position,
            last_value: String(Number(position.last_value) + rows),
          };
        }
      expect(await sequencePositions(db, surviving)).toEqual(expected);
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

/** Triggers y funciones propios del esquema (sin los de extensiones ni los internos). */
async function databaseRoutines(db: Client) {
  const result = await db.query<{ name: string }>(
    `select 'trigger ' || t.tgname || ' on ' || t.tgrelid::regclass as name
     from pg_trigger t where not t.tgisinternal
     union all
     select 'function ' || p.oid::regprocedure from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('autenticacion', 'dominio', 'public')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     order by 1`,
  );
  return result.rows.map((row) => row.name);
}

test(
  "0069 quita el trigger y la función de la racha y ningún otro",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AUDIT);
      const before = await databaseRoutines(db);
      await migrate(db, DROP_STREAK);
      const after = await databaseRoutines(db);
      expect({
        removed: before.filter((name) => !after.includes(name)),
        added: after.filter((name) => !before.includes(name)),
      }).toEqual({
        removed: [
          "function dominio.registrar_dia_racha()",
          "trigger actividades_dia_racha on dominio.actividades",
        ],
        added: [],
      });
    }),
  TIMEOUT_MS,
);

const SEEDED_USER = "a0000000-0000-4000-8000-000000000001";
const SEEDED_ACTIVITY = "b1000000-0000-4000-8000-000000000001";
const SEEDED_PLAN = "b7000000-0000-4000-8000-000000000002";
/** Un valor válido por cada columna de referencia de un aviso. */
const NOTICE_REFERENCES: Record<string, unknown> = {
  evento_salida_id: null,
  plan_id: SEEDED_PLAN,
  actividad_id: SEEDED_ACTIVITY,
  bloque_id: "b8000000-0000-4000-8000-000000000001",
  referencia_en: "2030-01-01T00:00:00Z",
  reporte_id: "c0000000-0000-4000-8000-000000000002",
  anuncio_id: "c2000000-0000-4000-8000-0000000000c1",
};
/** Columnas que lleva cada tipo de aviso válido. */
const NOTICE_SHAPES: Record<string, string[]> = {
  plan_applied: ["evento_salida_id", "plan_id"],
  deadline_reminder: ["actividad_id", "referencia_en"],
  block_reminder: ["plan_id", "actividad_id", "bloque_id", "referencia_en"],
  risk_alert: ["plan_id", "actividad_id"],
  report_updated: ["reporte_id"],
  announcement: ["anuncio_id"],
  streak_at_risk: ["referencia_en"],
  unknown_type: [],
};

/**
 * Cada tipo con su forma y con cada columna de más o de menos, insertado como la aplicación.
 * Devuelve el SQLSTATE de cada intento, o "accepted"; no deja ninguna fila.
 */
async function noticeShapeOutcomes(db: Client) {
  const outcomes: Record<string, string | undefined> = {};
  for (const [type, shape] of Object.entries(NOTICE_SHAPES))
    for (const toggled of [null, ...Object.keys(NOTICE_REFERENCES)]) {
      const columns = Object.keys(NOTICE_REFERENCES).filter(
        (column) => shape.includes(column) !== (column === toggled),
      );
      const values = [
        crypto.randomUUID(),
        SEEDED_USER,
        type,
        ...columns.map((column) => NOTICE_REFERENCES[column]),
      ];
      const names = ["id", "usuario_id", "tipo", ...columns];
      await db.query("BEGIN");
      try {
        await db.query("SET LOCAL ROLE notesia_app");
        await db.query(
          `insert into dominio.notificaciones (${names.join(", ")})
           values (${names.map((_, index) => `$${index + 1}`).join(", ")})`,
          values,
        );
        outcomes[`${type} ${toggled ?? ""}`.trim()] = "accepted";
      } catch (error) {
        outcomes[`${type} ${toggled ?? ""}`.trim()] = (error as { code?: string }).code;
      } finally {
        await db.query("ROLLBACK");
      }
    }
  return outcomes;
}

test(
  "0069 deja de admitir avisos de racha y exige a los demás la misma forma que antes",
  () =>
    withSeededBaseline(async (db) => {
      // Un anuncio sin avisos y el evento de la bandeja, para que las formas válidas entren.
      await db.query(
        `insert into dominio.anuncios (id, titulo, cuerpo)
         values ($1, 'Anuncio sin avisos', 'Sintético')`,
        [NOTICE_REFERENCES.anuncio_id],
      );
      const event = await db.query<{ id: string }>("select id from dominio.bandeja_salida");
      NOTICE_REFERENCES.evento_salida_id = event.rows[0]?.id;
      await db.query("delete from dominio.notificaciones where tipo = 'plan_applied'");
      await migrate(db, UNIFY_AUDIT);
      const before = await noticeShapeOutcomes(db);
      for (const type of Object.keys(NOTICE_SHAPES).filter((name) => name !== "unknown_type"))
        expect({ type, outcome: before[type] }).toEqual({ type, outcome: "accepted" });
      await migrate(db, DROP_STREAK);
      const rejected = Object.keys(before)
        .filter((name) => name.startsWith("streak_at_risk"))
        .map((name) => [name, "23514"]);
      expect(await noticeShapeOutcomes(db)).toEqual({
        ...before,
        ...Object.fromEntries(rejected),
      });
    }),
  TIMEOUT_MS,
);

test(
  "0069 espera a quien esté creando un aviso de racha y también lo borra",
  () =>
    withSeededBaseline(async (db) => {
      const outcome = await migrateDuringWrite(db, DROP_STREAK, (writer) =>
        writer.query(
          `insert into dominio.notificaciones (id, usuario_id, tipo, referencia_en)
           values ($1, $2, 'streak_at_risk', '2030-01-02T00:00:00Z')`,
          ["c3000000-0000-4000-8000-0000000000c2", SEEDED_USER],
        ),
      );
      const left = await db.query(
        "select 1 from dominio.notificaciones where tipo = 'streak_at_risk'",
      );
      expect({ outcome, left: left.rowCount }).toEqual({ outcome: "migrated", left: 0 });
    }),
  TIMEOUT_MS,
);

const STREAK_TABLES = ["dominio.dias_racha", "dominio.progreso_descanso_racha"];

/** Todo lo que debe recuperar la reversión de 0069: estructura, permisos, función y trigger. */
async function streakSchemaState(db: Client) {
  const tables = [];
  for (const table of [...STREAK_TABLES, "dominio.notificaciones"])
    tables.push(await tableStructure(db, table));
  const routine = await db.query(
    `select pg_get_functiondef(p.oid) as definition, pg_get_userbyid(p.proowner) as owner,
       p.proacl::text as grants
     from pg_proc p where p.oid = to_regprocedure('dominio.registrar_dia_racha()')`,
  );
  const trigger = await db.query(
    `select pg_get_triggerdef(oid) as definition from pg_trigger
     where tgname = 'actividades_dia_racha'`,
  );
  return { tables, routine: routine.rows[0], trigger: trigger.rows[0] };
}

test(
  "la reversión de 0069 recupera las tablas de racha, sus restricciones, permisos y trigger",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AUDIT);
      const original = await streakSchemaState(db);
      await migrate(db, DROP_STREAK);
      await db.query(rollbackSql(DROP_STREAK));
      expect(await streakSchemaState(db)).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_STREAK)).toBe(false);
    }),
  TIMEOUT_MS,
);

const REFUSAL_0070 =
  "0070 refused: future days with their own hours would be discarded (see docs/LOCAL_DEVELOPMENT.md):";

/** Un día con horas propias, como lo guardaba la app antes de 0070. */
async function insertDayWithHours(
  client: Client,
  day: string,
  windows: Array<[number, number]>,
  userId = SEEDED_USER,
) {
  await client.query(
    "insert into dominio.excepciones_disponibilidad (usuario_id, fecha) values ($1, $2)",
    [userId, day],
  );
  for (const [position, [start, end]] of windows.entries())
    await client.query(
      `insert into dominio.ventanas_excepcion
         (usuario_id, fecha, posicion, minuto_inicio, minuto_fin) values ($1, $2, $3, $4, $5)`,
      [userId, day, position, start, end],
    );
}

test(
  "0070 nombra cada día futuro con horas propias, hoy incluido, y no cambia nada",
  () =>
    withSeededBaseline(async (db) => {
      const local = await db.query<{ today: string }>(
        "select (now() at time zone 'America/Bogota')::date::text as today",
      );
      const today = local.rows[0]?.today as string;
      await insertDayWithHours(db, "2099-03-02", [
        [600, 720],
        [900, 1440],
      ]);
      await insertDayWithHours(db, today, [[480, 570]]);
      const before = await snapshot(db);
      const outcome = await migrate(db).then(
        () => "migrated",
        (error: Error) => error.message,
      );
      expect(outcome).toBe(
        `${REFUSAL_0070} user ${SEEDED_USER} on ${today} (08:00-09:30); ` +
          `user ${SEEDED_USER} on 2099-03-02 (10:00-12:00, 15:00-24:00)`,
      );
      expect(await snapshot(db)).toEqual(before);
    }),
  TIMEOUT_MS,
);

test(
  "0070 espera a quien esté guardando un día con horas y no lo descarta",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_STREAK);
      const outcome = await migrateDuringWrite(db, DROP_EXTRAS, (writer) =>
        insertDayWithHours(writer, "2099-03-02", [[600, 720]]),
      );
      expect(outcome).toBe(`${REFUSAL_0070} user ${SEEDED_USER} on 2099-03-02 (10:00-12:00)`);
    }),
  TIMEOUT_MS,
);

/** Conexión como la aplicación a la base temporal, para usar sus repositorios. */
async function withApplicationPool(db: Client, run: (pool: Pool) => Promise<void>) {
  const current = await db.query<{ database: string }>("select current_database() as database");
  const pool = new Pool({
    host: "127.0.0.1",
    port: 5432,
    user: "postgres",
    database: current.rows[0]?.database,
    options: "-c role=notesia_app",
  });
  try {
    await run(pool);
  } finally {
    await pool.end();
  }
}

async function busyDayOf(db: Client, userId: string) {
  const found = await db.query<{ id: string }>(
    "select id from dominio.eventos_calendario where usuario_id = $1 and titulo = $2",
    [userId, BUSY_DAY_TITLE],
  );
  return found.rows[0]?.id ?? "missing";
}

test(
  "una hora ocupada creada por 0070 es igual a la que crea la aplicación",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const events = createCalendarEventRepository(pool);
        const migrated = await events.get(SEEDED_USER, await busyDayOf(db, SEEDED_USER));
        if (!migrated) throw new Error("0070 did not create the busy day");
        const created = await events.create(SEEDED_USER, crypto.randomUUID(), {
          kind: migrated.kind,
          title: migrated.title,
          description: migrated.description,
          startsAt: migrated.startsAt,
          endsAt: migrated.endsAt,
          timeZone: migrated.timeZone,
        });
        if (created.kind !== "created") throw new Error("The application did not create it");
        const generated = { id: null, sortOrder: null, createdAt: null, updatedAt: null };
        expect({ ...migrated, ...generated }).toEqual({ ...created.row, ...generated });
      });
    }),
  TIMEOUT_MS,
);

test(
  "una hora ocupada creada por 0070 se ve en su día, se edita y se borra por la API",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      const id = await busyDayOf(db, SEEDED_USER);
      await withApplicationPool(db, async (pool) => {
        const app = createApp(async () => {}, undefined, undefined, undefined, undefined, {
          getSession: async () => ({ user: { id: SEEDED_USER, email: "estudiante@example.test" } }),
          events: createCalendarEventRepository(pool),
          profiles: createProfileRepository(pool),
        });
        const json = { "content-type": "application/json" };
        const listed = await app.request("/v1/calendar-events?on=2099-03-03");
        const { items } = (await listed.json()) as { items: Array<Record<string, unknown>> };
        const event = items[0] ?? {};
        const changes = calendarEventUpdateSchema.parse({
          kind: event.kind,
          title: "Día libre",
          description: event.description,
          startsAt: event.startsAt,
          endsAt: event.endsAt,
          timeZone: event.timeZone,
          version: event.version,
          mutationId: crypto.randomUUID(),
        });
        const edited = await app.request(`/v1/calendar-events/${id}`, {
          method: "PATCH",
          headers: json,
          body: JSON.stringify(changes),
        });
        const removed = await app.request(`/v1/calendar-events/${id}`, {
          method: "DELETE",
          headers: json,
          body: JSON.stringify({ version: 2, mutationId: crypto.randomUUID() }),
        });
        expect({
          listed: items.map((item) => item.id),
          edited: edited.status,
          removed: removed.status,
        }).toEqual({ listed: [id], edited: 200, removed: 204 });
      });
    }),
  TIMEOUT_MS,
);

test(
  "la planificación sigue sin programar estudio en un día que 0070 pasó a hora ocupada",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const blocked = await createCalendarEventRepository(pool).listInRange(SEEDED_USER, {
          startsAt: new Date("2099-03-02T00:00:00Z"),
          endsAt: new Date("2099-03-06T00:00:00Z"),
        });
        const capacity = calculateAvailability({
          from: "2099-03-02",
          through: "2099-03-05",
          timeZone: "America/Bogota",
          rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
            weekday,
            startMinute: 0,
            endMinute: 1440,
          })),
          blocked: blocked.map((event) => ({
            startsAt: event.startsAt.toISOString(),
            endsAt: event.endsAt.toISOString(),
          })),
        });
        expect(capacity.daily.map((day) => day.availableMinutes)).toEqual([1440, 0, 1440]);
      });
    }),
  TIMEOUT_MS,
);

/** Cambios de hora en medianoche y durante el día, y una zona con minutos. */
const ZONE_DAYS: Array<{ zone: string; days: string[] }> = [
  // Medianoche inexistente, final en una medianoche repetida y comienzo en ella.
  { zone: "America/Havana", days: ["2099-03-08", "2099-10-31", "2099-11-01"] },
  // Días de 23 y 25 horas.
  { zone: "America/New_York", days: ["2099-03-08", "2099-11-01"] },
  { zone: "Asia/Kathmandu", days: ["2099-05-05"] },
];

test(
  "0070 cubre el día local completo, igual que la agenda, aunque cambie la hora",
  () =>
    withSeededBaseline(async (db) => {
      const users = ZONE_DAYS.map(() => crypto.randomUUID());
      for (const [index, { zone, days }] of ZONE_DAYS.entries()) {
        await db.query(
          `insert into autenticacion.usuarios (id, nombre, correo, correo_verificado)
           values ($1, 'Zona Sintética', $2, true)`,
          [users[index], `zone-${index}@example.test`],
        );
        await db.query(
          "update dominio.perfiles_usuario set zona_horaria = $2 where usuario_id = $1",
          [users[index], zone],
        );
        for (const day of days) await insertDayWithHours(db, day, [], users[index]);
      }
      await migrate(db);
      for (const [index, { zone, days }] of ZONE_DAYS.entries()) {
        const rows = await db.query<{ starts: Date; ends: Date }>(
          `select inicia_en as starts, termina_en as ends from dominio.eventos_calendario
           where usuario_id = $1 order by inicia_en`,
          [users[index]],
        );
        expect({
          zone,
          busy: rows.rows.map((row) => [row.starts.toISOString(), row.ends.toISOString()]),
        }).toEqual({
          zone,
          busy: days.map((day) => {
            const { startsAt } = localDayBounds(day, zone);
            const { startsAt: endsAt } = localDayBounds(shiftLocalDate(day, 1), zone);
            return [startsAt, endsAt];
          }),
        });
      }
    }),
  TIMEOUT_MS,
);

test(
  "0070 quita solo los disparadores de las tablas que retira y deja 44 tablas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_STREAK);
      const before = await databaseRoutines(db);
      await migrate(db, DROP_EXTRAS);
      const after = await databaseRoutines(db);
      expect({
        removed: before.filter((name) => !after.includes(name)),
        added: after.filter((name) => !before.includes(name)),
      }).toEqual({
        removed: [
          "trigger excepciones_revision_planificacion on dominio.excepciones_disponibilidad",
          "trigger ventanas_revision_planificacion on dominio.ventanas_excepcion",
        ],
        added: [],
      });
      expect((await columnsByTable(db)).size).toBe(44);
    }),
  TIMEOUT_MS,
);

/** Todo lo que debe recuperar la reversión de 0070. */
async function extrasSchemaState(db: Client) {
  const tables = [];
  for (const table of [
    "dominio.series_actividades",
    "dominio.actividades",
    "dominio.excepciones_disponibilidad",
    "dominio.ventanas_excepcion",
  ])
    tables.push(await tableStructure(db, table));
  const identity = await db.query(
    `select a.attidentity as identity,
       pg_get_serial_sequence('dominio.series_actividades', 'orden') as sequence
     from pg_attribute a
     where a.attrelid = to_regclass('dominio.series_actividades') and a.attname = 'orden'`,
  );
  const sequence = await db.query(
    `select relacl::text as grants from pg_class
     where oid = to_regclass('dominio.series_actividades_orden_seq')`,
  );
  return {
    tables,
    identity: identity.rows[0],
    sequence: sequence.rows[0],
    routines: await databaseRoutines(db),
  };
}

test(
  "la reversión de 0070 recupera tablas, columnas, restricciones, índices, permisos y disparadores",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_STREAK);
      const original = await extrasSchemaState(db);
      await migrate(db, DROP_EXTRAS);
      await db.query(rollbackSql(DROP_EXTRAS));
      expect(await extrasSchemaState(db)).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_EXTRAS)).toBe(false);
      // Las horas ocupadas creadas se quedan: borrarlas devolvería estudio a esos días.
      expect(await busyDayOf(db, SEEDED_USER)).not.toBe("missing");
    }),
  TIMEOUT_MS,
);

const activityId = (suffix: string) => `b1000000-0000-4000-8000-0000000000${suffix}`;
const mutationId = (suffix: string) => `b3000000-0000-4000-8000-0000000000${suffix}`;
const OTHER_USER = "a0000000-0000-4000-8000-000000000003";

type ActivityState = { id: string; status: string; progress: number; version: number };

async function activityStates(db: Client) {
  const result = await db.query<ActivityState>(
    `select id, estado as status, porcentaje_progreso as progress, version
     from dominio.actividades order by id`,
  );
  return new Map(result.rows.map((row) => [row.id, row]));
}

test(
  "0071 pasa al avance solo el tiempo cerrado de las tareas abiertas con estimación",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      const states = await activityStates(db);
      // Completada, con cronómetro abierto, cancelada, eliminada, con más avance que tiempo y
      // sin estimación: conservan su avance.
      const unchanged = {
        [activityId("02")]: 100,
        [activityId("03")]: 25,
        [activityId("d1")]: 20,
        [activityId("d3")]: 0,
        [activityId("d6")]: 80,
        [activityId("d8")]: 0,
      };
      const expected = { ...PROGRESS_FROM_TIME, ...unchanged };
      expect(
        Object.fromEntries(Object.keys(expected).map((id) => [id, states.get(id)?.progress])),
      ).toEqual(expected);
    }),
  TIMEOUT_MS,
);

test(
  "0071 nunca baja el avance, no completa ninguna tarea y no cambia su estado",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_EXTRAS);
      const before = await activityStates(db);
      await migrate(db, DROP_HISTORY);
      const broken = [...(await activityStates(db)).values()].filter((row) => {
        const previous = before.get(row.id) as ActivityState;
        return (
          row.status !== previous.status ||
          row.progress < previous.progress ||
          (row.progress === 100 && previous.progress !== 100)
        );
      });
      expect(broken).toEqual([]);
    }),
  TIMEOUT_MS,
);

test(
  "0071 sube la versión y rehace el plan solo por las tareas cuyo avance cambia",
  () =>
    withSeededBaseline(async (db) => {
      const revisions = async () =>
        Object.fromEntries(
          (
            await db.query<{ user: string; revision: string }>(
              `select usuario_id as user, revision::text from dominio.revisiones_planificacion`,
            )
          ).rows.map((row) => [row.user, Number(row.revision)]),
        );
      await migrate(db, DROP_EXTRAS);
      const before = await activityStates(db);
      const revisionsBefore = await revisions();
      await migrate(db, DROP_HISTORY);
      const bumped = [...(await activityStates(db)).values()]
        .filter((row) => row.version !== before.get(row.id)?.version)
        .map((row) => [row.id, row.version - (before.get(row.id)?.version ?? 0)]);
      expect(bumped).toEqual(
        Object.keys(PROGRESS_FROM_TIME)
          .sort()
          .map((id) => [id, PROGRESS_VERSION_JUMP]),
      );
      // Copiar el último cambio a cada actividad no es un cambio de planificación.
      expect(await revisions()).toEqual({
        ...revisionsBefore,
        [SEEDED_USER]: (revisionsBefore[SEEDED_USER] ?? 0) + 5,
        [OTHER_USER]: (revisionsBefore[OTHER_USER] ?? 0) + 1,
      });
    }),
  TIMEOUT_MS,
);

/** Trabajo restante que calculaba el planificador `deterministic-v2` con el tiempo registrado. */
function remainingWithLoggedTime(estimate: number, progress: number, loggedSeconds: number) {
  const byProgress = Math.ceil((estimate * (100 - progress)) / 100);
  return Math.min(byProgress, Math.max(0, estimate - Math.floor(loggedSeconds / 60)));
}

const GRID_ESTIMATES = [
  1, 2, 3, 7, 10, 15, 25, 30, 45, 60, 90, 99, 100, 101, 120, 150, 180, 240, 333, 480, 1000, 1440,
  525600,
];

test(
  "0071 deja al planificador el trabajo restante que calculaba con el tiempo, sin planificar menos",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_EXTRAS);
      const rows = GRID_ESTIMATES.flatMap((estimate) =>
        [0, 1, 25, 50, 75, 99].flatMap((progress) =>
          [
            59,
            60,
            119,
            Math.floor(estimate / 4) * 60,
            Math.floor(estimate / 2) * 60 + 30,
            // Entre dos puntos de avance: aquí redondear al más cercano planificaría menos.
            Math.floor((estimate * 9) / 1000) * 60,
            (Math.floor((estimate * 7) / 10) + 1) * 60,
            (estimate - 1) * 60,
            estimate * 60,
            (estimate + 30) * 60,
          ]
            .filter((seconds) => seconds > 0)
            .map((seconds) => ({ id: crypto.randomUUID(), estimate, progress, seconds })),
        ),
      );
      await db.query(
        `insert into dominio.actividades
           (id, usuario_id, tipo, titulo, minutos_estimados, porcentaje_progreso)
         select id, $1, 'academic_task', 'Rejilla', estimate, progress
         from jsonb_to_recordset($2) as grid (id uuid, estimate integer, progress integer)`,
        [OTHER_USER, JSON.stringify(rows)],
      );
      // Un registro por actividad, separados 400 días para que ninguno se solape.
      await db.query(
        `insert into dominio.registros_tiempo
           (id, usuario_id, actividad_id, origen, inicia_en, termina_en)
         select gen_random_uuid(), $1, id, 'manual', start, start + seconds * interval '1 second'
         from (select (entry ->> 'id')::uuid as id, (entry ->> 'seconds')::integer as seconds,
             timestamptz '2100-01-01T00:00:00Z' + position::integer * interval '400 days' as start
           from jsonb_array_elements($2::jsonb) with ordinality as grid (entry, position)) entries`,
        [OTHER_USER, JSON.stringify(rows.map(({ id, seconds }) => ({ id, seconds })))],
      );
      await migrate(db, DROP_HISTORY);
      const states = await activityStates(db);
      const wrong = rows.flatMap((row) => {
        const migrated = states.get(row.id)?.progress ?? -1;
        const previous = remainingWithLoggedTime(row.estimate, row.progress, row.seconds);
        const after = (progress: number) =>
          remainingWorkMinutes({ estimatedMinutes: row.estimate, progressPercent: progress });
        // El menor trabajo restante alcanzable con un avance abierto que no quede por debajo
        // del anterior; si el avance ya bastaba, no cambia.
        const reachable = Array.from({ length: 100 - row.progress }, (_, step) =>
          after(row.progress + step),
        ).filter((minutes) => minutes >= previous);
        const closest = Math.min(...reachable);
        const kept = after(row.progress) === previous ? migrated === row.progress : true;
        // Con estimaciones de hasta 100 min cada punto vale un minuto o menos: es exacto.
        const exact = row.estimate > 100 || previous === 0 || after(migrated) === previous;
        const step = Math.ceil(row.estimate / 100);
        const bounded = after(migrated) - previous <= (previous === 0 ? step : step - 1);
        return migrated >= row.progress &&
          migrated <= 99 &&
          after(migrated) === closest &&
          kept &&
          exact &&
          bounded
          ? []
          : [{ ...row, migrated, previous, now: after(migrated), closest }];
      });
      expect(wrong).toEqual([]);
    }),
  TIMEOUT_MS,
);

test(
  "0071 reconoce las repeticiones que quedaron pendientes antes de migrar y no cambia nada",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      const before = await snapshot(db);
      await withApplicationPool(db, async (pool) => {
        const activities = createActivityRepository(pool);
        const transition = (
          id: string,
          version: number,
          mutation: string,
          eventType: "completed" | "cancelled" | "started",
        ) =>
          activities.transition(SEEDED_USER, activityId(id), {
            version,
            mutationId: mutationId(mutation),
            eventType,
          });
        const outcomes = {
          // El último cambio de cada una se aplicó y su respuesta se perdió.
          completed: (await transition("02", 1, "01", "completed")).kind,
          cancelled: (await transition("d1", 2, "d2", "cancelled")).kind,
          deleted: (
            await activities.softDelete(SEEDED_USER, activityId("d3"), {
              version: 1,
              mutationId: mutationId("d3"),
            })
          ).kind,
          // Uno anterior, reenviado después de otro más reciente.
          older: (
            await activities.setProgress(SEEDED_USER, activityId("d1"), {
              version: 1,
              mutationId: mutationId("d1"),
              progressPercent: 20,
            })
          ).kind,
          // Su avance subió con el tiempo registrado: se avisa del conflicto, no se repite.
          raised: (await transition("d4", 2, "a5", "started")).kind,
        };
        expect(outcomes).toEqual({
          completed: "replayed",
          cancelled: "replayed",
          deleted: "replayed",
          older: "conflict",
          raised: "conflict",
        });
      });
      expect(await snapshot(db)).toEqual(before);
      expect(LAST_MUTATIONS).toHaveLength(4);
    }),
  TIMEOUT_MS,
);

test(
  "0071: ningún cambio en la cola anterior a migrar se aplica sobre una tarea que cambió",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_EXTRAS);
      const queuedOn = (await activityStates(db)).get(activityId("d4")) as ActivityState;
      await migrate(db, DROP_HISTORY);
      const migrated = (await activityStates(db)).get(activityId("d4"));
      await withApplicationPool(db, async (pool) => {
        const activities = createActivityRepository(pool);
        // La cola encadena versiones sin conexión (base, base + 1, …) y admite 100 cambios:
        // ninguno puede coincidir con la versión que deja la migración.
        const outcomes = [];
        for (let queued = 0; queued < 100; queued++) {
          const result = await activities.setProgress(SEEDED_USER, activityId("d4"), {
            version: queuedOn.version + queued,
            mutationId: crypto.randomUUID(),
            progressPercent: 10,
          });
          outcomes.push(result.kind);
        }
        expect(outcomes).toEqual(Array.from({ length: 100 }, () => "conflict"));
      });
      expect((await activityStates(db)).get(activityId("d4"))).toEqual(migrated);
    }),
  TIMEOUT_MS,
);

test(
  "0071 espera a quien esté cerrando un registro de tiempo y también lo cuenta",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_EXTRAS);
      const outcome = await migrateDuringWrite(db, DROP_HISTORY, (writer) =>
        writer.query(
          `insert into dominio.registros_tiempo
             (id, usuario_id, actividad_id, origen, inicia_en, termina_en)
           values (gen_random_uuid(), $1, $2, 'manual',
             '2026-01-04T00:00:00Z', '2026-01-04T00:55:00Z')`,
          [SEEDED_USER, activityId("d6")],
        ),
      );
      const progress = (await activityStates(db)).get(activityId("d6"))?.progress;
      expect({ outcome, progress }).toEqual({ outcome: "migrated", progress: 99 });
    }),
  TIMEOUT_MS,
);

test(
  "0071 espera a quien esté guardando un cambio y recuerda esa mutación",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_EXTRAS);
      const outcome = await migrateDuringWrite(db, DROP_HISTORY, async (writer) => {
        await writer.query(
          `update dominio.actividades set porcentaje_progreso = 85, version = version + 1
           where id = $1`,
          [activityId("d6")],
        );
        await writer.query(
          `insert into dominio.historial_actividades
             (usuario_id, actividad_id, mutacion_id, tipo_evento, estado_anterior,
              estado_posterior, progreso_anterior, progreso_posterior)
           values ($1, $2, $3, 'progress_updated', 'in_progress', 'in_progress', 80, 85)`,
          [SEEDED_USER, activityId("d6"), mutationId("b1")],
        );
      });
      const remembered = await db.query(
        `select porcentaje_progreso as progress, ultima_mutacion_id as mutation,
           ultima_mutacion_tipo as type from dominio.actividades where id = $1`,
        [activityId("d6")],
      );
      expect({ outcome, ...remembered.rows[0] }).toEqual({
        outcome: "migrated",
        progress: 85,
        mutation: mutationId("b1"),
        type: "progress_updated",
      });
    }),
  TIMEOUT_MS,
);

test(
  "0071 exige que la última mutación y su tipo vayan juntos y sean de los admitidos",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      const write = async (mutation: string | null, type: string | null) => {
        await db.query("BEGIN");
        try {
          await db.query("SET LOCAL ROLE notesia_app");
          await db.query(
            `update dominio.actividades set ultima_mutacion_id = $2, ultima_mutacion_tipo = $3
             where id = $1`,
            [activityId("d6"), mutation, type],
          );
          return "accepted";
        } catch (error) {
          return (error as { code?: string }).code;
        } finally {
          await db.query("ROLLBACK");
        }
      };
      const types = [
        "completed",
        "reopened",
        "cancelled",
        "started",
        "paused",
        "progress_updated",
        "deleted",
      ];
      const outcomes = [];
      for (const type of types) outcomes.push(await write(mutationId("b2"), type));
      expect({
        valid: outcomes,
        empty: await write(null, null),
        unknown: await write(mutationId("b2"), "archived"),
        withoutType: await write(mutationId("b2"), null),
        withoutMutation: await write(null, "completed"),
      }).toEqual({
        valid: types.map(() => "accepted"),
        empty: "accepted",
        unknown: "23514",
        withoutType: "23514",
        withoutMutation: "23514",
      });
    }),
  TIMEOUT_MS,
);

test(
  "0071 quita solo el disparador del tiempo, deja activo el de actividades y quedan 42 tablas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_EXTRAS);
      const before = await databaseRoutines(db);
      await migrate(db, DROP_HISTORY);
      const after = await databaseRoutines(db);
      expect({
        removed: before.filter((name) => !after.includes(name)),
        added: after.filter((name) => !before.includes(name)),
      }).toEqual({
        removed: ["trigger tiempo_revision_planificacion on dominio.registros_tiempo"],
        added: [],
      });
      const disabled = await db.query(
        "select tgname from pg_trigger where not tgisinternal and tgenabled <> 'O'",
      );
      expect(disabled.rows).toEqual([]);
      expect((await columnsByTable(db)).size).toBe(42);
    }),
  TIMEOUT_MS,
);

/** Todo lo que debe recuperar la reversión de 0071. */
async function historySchemaState(db: Client) {
  const tables = [];
  for (const table of [
    "dominio.actividades",
    "dominio.historial_actividades",
    "dominio.registros_tiempo",
  ])
    tables.push(await tableStructure(db, table));
  const columns = await db.query(
    `select attrelid::regclass::text as table, attname as column, attidentity as identity,
       attgenerated as generated, pg_get_serial_sequence(attrelid::regclass::text, attname)
         as sequence
     from pg_attribute
     where attrelid in (to_regclass('dominio.historial_actividades'),
         to_regclass('dominio.registros_tiempo')) and attnum > 0 and not attisdropped
     order by 1, attnum`,
  );
  const sequences = await db.query(
    `select oid::regclass::text as name, relacl::text as grants from pg_class
     where relkind = 'S' and relnamespace = 'dominio'::regnamespace order by 1`,
  );
  const triggers = await db.query(
    `select pg_get_triggerdef(oid) as definition from pg_trigger
     where not tgisinternal order by 1`,
  );
  return {
    tables,
    columns: columns.rows,
    sequences: sequences.rows,
    triggers: triggers.rows,
    routines: await databaseRoutines(db),
  };
}

test(
  "la reversión de 0071 recupera las dos tablas vacías con todo lo suyo y quita las columnas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_EXTRAS);
      const original = await historySchemaState(db);
      await migrate(db, DROP_HISTORY);
      await db.query(rollbackSql(DROP_HISTORY));
      expect(await historySchemaState(db)).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_HISTORY)).toBe(false);
      const rows = await db.query(
        `select (select count(*)::int from dominio.historial_actividades) as history,
           (select count(*)::int from dominio.registros_tiempo) as entries,
           (select porcentaje_progreso from dominio.actividades where id = $1) as progress`,
        [activityId("d2")],
      );
      // El avance que sumó la migración se queda: el tiempo solo vuelve desde el respaldo.
      expect(rows.rows[0]).toEqual({ history: 0, entries: 0, progress: 50 });
    }),
  TIMEOUT_MS,
);

const SEEDED_PROVIDER_ID = "e0000000-0000-4000-8000-000000000001";

test(
  "0072 espera a quien esté guardando una conexión o un uso de IA y copia lo que deje",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HISTORY);
      const replaced = AI_CIPHER.encrypt("openai", "synthetic-replaced-key");
      // El mismo orden de escritura que la API: primero el proveedor y después la ruta.
      const outcome = await migrateDuringWrite(db, UNIFY_AI, async (writer) => {
        await writer.query(
          `update dominio.proveedores_ia set clave_cifrada = $1, habilitado = false
           where proveedor = 'openai'`,
          [replaced],
        );
        await writer.query(
          `update dominio.rutas_ia set modelo_id = 'synthetic-late-model'
           where caso = 'assistant_chat'`,
        );
      });
      expect(outcome).toBe("migrated");
      const kept = await db.query(
        `select provider.clave_cifrada as key, provider.habilitado as enabled,
           usage.modelo_id as model
         from dominio.configuracion_ia usage
         join dominio.configuracion_ia provider on provider.clave = usage.proveedor_clave
         where usage.clave = 'assistant_chat'`,
      );
      expect(kept.rows).toEqual([{ key: replaced, enabled: false, model: "synthetic-late-model" }]);
    }),
  TIMEOUT_MS,
);

test(
  "0072 deja a la aplicación en configuracion_ia lo mismo que tenía en cada tabla original",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HISTORY);
      const originals = [];
      for (const table of ["dominio.proveedores_ia", "dominio.rutas_ia"])
        originals.push((await tableStructure(db, table))?.grants);
      await migrate(db, UNIFY_AI);
      const unified = (await tableStructure(db, "dominio.configuracion_ia"))?.grants;
      expect(originals).toEqual([unified, unified]);
      const privileges = await db.query(
        `select privilege, has_table_privilege('notesia_app', 'dominio.configuracion_ia',
           privilege) as granted
         from unnest(array['select', 'insert', 'update', 'delete', 'truncate']) as privilege`,
      );
      expect(privileges.rows.filter((row) => row.granted).map((row) => row.privilege)).toEqual([
        "select",
        "insert",
        "update",
      ]);
    }),
  TIMEOUT_MS,
);

/** Cambios que rompen la forma de una fila de proveedor o de uso, con su SQLSTATE. */
function invalidAiConfiguration() {
  const provider = (change: string) =>
    `update dominio.configuracion_ia set ${change} where clave = 'openai'`;
  const usage = (change: string) =>
    `update dominio.configuracion_ia set ${change} where clave = 'assistant_chat'`;
  const statements: Record<string, [string, string]> = {};
  const add = (code: string, entries: Record<string, string>) => {
    for (const [name, statement] of Object.entries(entries)) statements[name] = [statement, code];
  };
  add("23514", {
    "proveedor sin id": provider("id = null"),
    "proveedor sin clave": provider("clave_cifrada = null"),
    "proveedor que usa otro proveedor": provider("proveedor_clave = 'anthropic'"),
    "proveedor con modelo": provider("modelo_id = 'synthetic-model'"),
    "proveedor con tiempo límite": provider("tiempo_limite_ms = 3000"),
    "proveedor con salida máxima": provider("maximo_salida_tokens = 256"),
    "proveedor con presupuesto": provider("presupuesto_diario_tokens = 1000"),
    "proveedor con precio de entrada": provider("precio_entrada_usd_millon = 1"),
    "proveedor con precio de salida": provider("precio_salida_usd_millon = 1"),
    "proveedor con nombre de uso": provider("clave = 'extract_activity'"),
    "tipo desconocido": provider("tipo = 'other'"),
    "uso con id": usage("id = gen_random_uuid()"),
    "uso con clave cifrada": usage("clave_cifrada = '\\x00'"),
    "uso sin proveedor": usage("proveedor_clave = null"),
    "uso que usa otro uso": usage("proveedor_clave = 'onboarding_setup'"),
    "uso que se usa a sí mismo": usage("proveedor_clave = 'assistant_chat'"),
    "uso sin modelo": usage("modelo_id = null"),
    "uso con modelo corto": usage("modelo_id = 'ab '"),
    "uso con modelo largo": usage("modelo_id = repeat('a', 121)"),
    "uso sin tiempo límite": usage("tiempo_limite_ms = null"),
    "uso con tiempo límite bajo": usage("tiempo_limite_ms = 999"),
    "uso con tiempo límite alto": usage("tiempo_limite_ms = 30001"),
    "uso sin salida máxima": usage("maximo_salida_tokens = null"),
    "uso con salida baja": usage("maximo_salida_tokens = 63"),
    "uso con salida alta": usage("maximo_salida_tokens = 2049"),
    "uso sin presupuesto": usage("presupuesto_diario_tokens = null"),
    "uso con presupuesto bajo": usage("presupuesto_diario_tokens = 99"),
    "uso con presupuesto alto": usage("presupuesto_diario_tokens = 10000001"),
    "uso con precio de entrada negativo": usage("precio_entrada_usd_millon = -1"),
    "uso con precio de salida negativo": usage("precio_salida_usd_millon = -1"),
    "uso retirado": usage("clave = 'extract_activity'"),
    "uso con nombre de proveedor ausente": `
      insert into dominio.configuracion_ia
        (clave, tipo, proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
         presupuesto_diario_tokens)
      values ('mistral', 'use', 'openai', 'synthetic-model', 3000, 256, 1000)`,
  });
  add("23505", {
    "proveedor con el id de otro": provider("id = 'e0000000-0000-4000-8000-000000000002'"),
  });
  add("42501", { "la aplicación no borra": "delete from dominio.configuracion_ia" });
  return statements;
}

test(
  "0072 solo admite filas completas de proveedor o de uso, cada uso con un proveedor que existe",
  () =>
    withSeededBaseline(async (db) => {
      // Hasta 0072: desde 0079 la aplicación ni siquiera puede cambiar clave, tipo o id.
      await migrate(db, UNIFY_AI);
      /** Ejecuta como la aplicación, deshace todo y devuelve el SQLSTATE o "accepted". */
      const attempt = async (statement: string, prepare?: string) => {
        await db.query("BEGIN");
        try {
          if (prepare) await db.query(prepare);
          await db.query("SET LOCAL ROLE notesia_app");
          await db.query(statement);
          return "accepted";
        } catch (error) {
          return (error as { code?: string }).code;
        } finally {
          await db.query("ROLLBACK");
        }
      };
      const statements = invalidAiConfiguration();
      const outcomes: Record<string, string | undefined> = {};
      for (const [name, [statement]] of Object.entries(statements))
        outcomes[name] = await attempt(statement);
      expect(outcomes).toEqual(
        Object.fromEntries(Object.entries(statements).map(([name, [, code]]) => [name, code])),
      );
      const withoutDeepseek = `
        update dominio.configuracion_ia set proveedor_clave = 'openai'
        where proveedor_clave = 'deepseek';
        delete from dominio.configuracion_ia where clave = 'deepseek'`;
      expect({
        missingProvider: await attempt(
          `update dominio.configuracion_ia set proveedor_clave = 'deepseek'
           where clave = 'assistant_chat'`,
          withoutDeepseek,
        ),
        newProvider: await attempt(
          `insert into dominio.configuracion_ia (clave, tipo, id, clave_cifrada)
           values ('deepseek', 'provider', gen_random_uuid(), '\\x00')`,
          withoutDeepseek,
        ),
        withoutPrices: await attempt(
          `update dominio.configuracion_ia
           set precio_entrada_usd_millon = null, precio_salida_usd_millon = null
           where clave = 'assistant_chat'`,
        ),
      }).toEqual({ missingProvider: "23503", newProvider: "accepted", withoutPrices: "accepted" });
    }),
  TIMEOUT_MS,
);

test(
  "tras 0072 la aplicación usa las claves migradas, conserva los ids y escribe con sus permisos",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const ai = createAiRepository(pool);
        const chat = await ai.route("assistant_chat");
        const onboarding = await ai.route("onboarding_setup");
        expect({
          chat: chat && [chat.provider, AI_CIPHER.decrypt(chat.provider, chat.encryptedKey)],
          onboarding: onboarding && [
            onboarding.provider,
            AI_CIPHER.decrypt(onboarding.provider, onboarding.encryptedKey),
          ],
        }).toEqual({
          chat: ["openai", AI_API_KEYS.openai],
          onboarding: ["deepseek", AI_API_KEYS.deepseek],
        });
        expect(chat).toMatchObject({
          modelId: "synthetic-model",
          timeoutMs: 15000,
          maxOutputTokens: 512,
          dailyBudgetTokens: 20000,
          inputPriceUsdPerMillion: "1.250000",
          outputPriceUsdPerMillion: "5.500000",
        });
        expect((await ai.listProviders()).map((row) => [row.provider, row.id])).toEqual([
          ["anthropic", "e0000000-0000-4000-8000-000000000002"],
          ["deepseek", "e0000000-0000-4000-8000-000000000003"],
          ["openai", SEEDED_PROVIDER_ID],
        ]);
        const actor = "a0000000-0000-4000-8000-000000000002";
        expect(await ai.upsertProvider(actor, "openai", null, true)).toMatchObject({
          id: SEEDED_PROVIDER_ID,
        });
        await ai.recordTest(actor, "openai");
        const audited = await pool.query(
          `select accion as action from dominio.auditoria
           where objetivo_id = $1 and actor_id = $2 and registrado_en > now() - interval '1 hour'
           order by accion`,
          [SEEDED_PROVIDER_ID, actor],
        );
        expect(audited.rows.map((row) => row.action)).toEqual([
          "ai_provider.updated",
          "ai_route.tested",
        ]);
      });
    }),
  TIMEOUT_MS,
);

test(
  "tras 0072 la auditoría muestra el texto guardado de cada sugerencia y nada si no lo tiene",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HISTORY);
      // La sugerencia existe con otro texto: la pantalla debe mostrar el que guardó cada fila.
      await db.query(
        `insert into dominio.auditoria
           (id, categoria, actor_id, accion, objetivo_id, detalle, registrado_en) values
         ('d1000000-0000-4000-8000-0000000000b1', 'admin',
          'a0000000-0000-4000-8000-000000000002', 'assistant_suggestion.created',
          'e1000000-0000-4000-8000-000000000001',
          '{"kind": "suggestion", "text": "Texto que tenía al crearse"}', '2026-01-08T10:00:00Z'),
         ('d1000000-0000-4000-8000-0000000000b2', 'admin',
          'a0000000-0000-4000-8000-000000000002', 'assistant_suggestion.updated',
          'e1000000-0000-4000-8000-000000000001', null, '2026-01-08T11:00:00Z')`,
      );
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const rows = await createAdminRepository(pool, "synthetic-secret").listAudit(null);
        const shown = Object.fromEntries(rows.map((row) => [row.id.slice(-2), row]));
        const suggestion = (id: string) => shown[id]?.suggestion;
        expect({
          stored: suggestion("b1"),
          withoutDetail: suggestion("b2"),
          copiedBy0068: suggestion("07"),
          goneBefore0068: suggestion("08"),
          provider: shown["04"]?.provider,
        }).toEqual({
          stored: "Texto que tenía al crearse",
          withoutDetail: null,
          copiedBy0068: "Sugerencia sintética del panel",
          goneBefore0068: null,
          provider: "openai",
        });
      });
    }),
  TIMEOUT_MS,
);

test(
  "0072 retira cinco tablas, no cambia triggers ni funciones y quedan 38 tablas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HISTORY);
      const routines = await databaseRoutines(db);
      await migrate(db, UNIFY_AI);
      expect(await databaseRoutines(db)).toEqual(routines);
      expect((await columnsByTable(db)).size).toBe(38);
    }),
  TIMEOUT_MS,
);

/** Todo lo que debe recuperar la reversión de 0072. */
async function aiSchemaState(db: Client) {
  const tables = [];
  for (const table of OLD_AI_TABLES) tables.push(await tableStructure(db, table));
  const configuration = [];
  for (const query of [
    "select to_jsonb(t) as row from dominio.proveedores_ia t order by proveedor",
    `select to_jsonb(t) - array['proveedor_alterno_id', 'modelo_alterno_id',
       'tiempo_limite_alterno_ms', 'maximo_salida_alterno_tokens',
       'precio_entrada_alterno_usd_millon', 'precio_salida_alterno_usd_millon'] as row
     from dominio.rutas_ia t where caso in ('assistant_chat', 'onboarding_setup') order by caso`,
  ])
    configuration.push((await db.query(query)).rows);
  return { tables, configuration, routines: await databaseRoutines(db) };
}

test(
  "la reversión de 0072 recupera las tablas con sus permisos, la configuración y 0061",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HISTORY);
      const original = await aiSchemaState(db);
      await migrate(db, UNIFY_AI);
      await db.query(rollbackSql(UNIFY_AI));
      expect(await aiSchemaState(db)).toEqual(original);
      expect((await readAppliedMigrations(db)).has(UNIFY_AI)).toBe(false);
      const rest = await db.query(
        `select to_regclass('dominio.configuracion_ia')::text as unified,
           (select count(*)::int from dominio.rutas_ia) as routes,
           (select count(*)::int from dominio.rutas_ia where proveedor_alterno_id is not null)
             as alternates,
           (select count(*)::int from dominio.transiciones_ia) as transitions,
           (select count(*)::int from dominio.sin_respuesta_ia) as unanswered`,
      );
      expect(rest.rows[0]).toEqual({
        unified: null,
        routes: 2,
        alternates: 0,
        transitions: 0,
        unanswered: 0,
      });
      const suggestions = await db.query<{ text: string; active: boolean; position: number }>(
        `select texto as text, activa as active, orden as position
         from dominio.sugerencias_asistente order by orden`,
      );
      expect(suggestions.rows).toEqual(
        seededSuggestions().map((text, index) => ({ text, active: true, position: index + 1 })),
      );
    }),
  TIMEOUT_MS,
);

/** Los textos que sembró 0061, en su orden. */
function seededSuggestions() {
  const sql = readFileSync(
    new URL("../migrations/0061_sugerencias_asistente.sql", import.meta.url),
    "utf8",
  );
  const texts = [...sql.matchAll(/^\s*\('([^']+)', \d+\)[,;]$/gm)].map((match) => match[1]);
  expect(texts).toHaveLength(50);
  return texts as string[];
}

const DRAFT_PLAN = "b7000000-0000-4000-8000-0000000000f1";

test(
  "0073 espera a quien esté guardando un borrador y ninguno queda en bloqueo mutuo",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AI);
      const values = [SEEDED_USER, DRAFT_PLAN, SEEDED_ACTIVITY];
      // El orden en que guardaba el código anterior: el plan, sus bloques y después lo retirado.
      const outcome = await migrateDuringWrite(
        db,
        DROP_RISK,
        async (writer) => {
          await writer.query(
            `insert into dominio.planes
               (id, usuario_id, estado, version_algoritmo, revision_origen, fecha_desde,
                fecha_hasta, sesion_minima, sesion_maxima, maximo_diario)
             values ($2, $1, 'draft', 'synthetic-2', 9, '2026-01-12', '2026-01-19', 25, 90, 240)`,
            values.slice(0, 2),
          );
          await writer.query(
            `insert into dominio.bloques_plan
               (id, usuario_id, plan_id, actividad_id, inicia_en, termina_en)
             values (gen_random_uuid(), $1, $2, $3, '2026-01-13T10:00:00Z',
               '2026-01-13T11:00:00Z')`,
            values,
          );
        },
        async (writer) => {
          await writer.query(
            `insert into dominio.trabajo_no_asignado
               (usuario_id, plan_id, actividad_id, minutos, razon)
             values ($1, $2, $3, 30, 'insufficient_capacity')`,
            values,
          );
          await writer.query(
            `insert into dominio.riesgos_plan
               (usuario_id, plan_id, actividad_id, minutos_restantes, minutos_capacidad,
                minutos_margen, nivel, razones)
             values ($1, $2, $3, 30, 0, -30, 'high', '{capacity_deficit}')`,
            values,
          );
        },
      );
      expect(outcome).toBe("migrated");
      const kept = await db.query(
        `select count(*)::int as blocks from dominio.bloques_plan where plan_id = $1`,
        [DRAFT_PLAN],
      );
      expect(kept.rows[0]).toEqual({ blocks: 1 });
    }),
  TIMEOUT_MS,
);

test(
  "0073 espera al worker anterior que esté guardando el riesgo de un plan",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AI);
      const outcome = await migrateDuringWrite(
        db,
        DROP_RISK,
        (writer) =>
          writer.query("select 1 from dominio.planes where id = $1 for update", [SEEDED_PLAN]),
        async (writer) => {
          await writer.query(
            `insert into dominio.riesgos_actuales
               (usuario_id, actividad_id, plan_id, revision_origen, version_algoritmo,
                minutos_restantes, minutos_capacidad, minutos_margen, nivel, razones,
                nivel_cambio_en, calculado_en)
             values ($1, $2, $3, 2, 'synthetic-2', 30, 0, -30, 'high', '{capacity_deficit}',
               now(), now())`,
            [SEEDED_USER, SEEDED_ACTIVITY, SEEDED_PLAN],
          );
          await writer.query(
            "update dominio.planes set riesgo_comprobar_en = now() where id = $1",
            [SEEDED_PLAN],
          );
        },
      );
      expect(outcome).toBe("migrated");
    }),
  TIMEOUT_MS,
);

/** Un lunes dentro de al menos dos semanas, para planes cuyo horizonte no ha terminado. */
function upcomingMonday() {
  let day = shiftLocalDate(new Date().toISOString().slice(0, 10), 14);
  while (new Date(`${day}T00:00:00Z`).getUTCDay() !== 1) day = shiftLocalDate(day, 1);
  return day;
}

/**
 * Estudiante tal como lo dejaba el código de 0072: tareas con una hora de estudio el lunes, un
 * plan activo comprobado y el riesgo actual de cada tarea abierta con plazo, todas en alto.
 */
async function seedStudentAtRisk(db: Client, monday: string, tasks: Record<string, string>) {
  const userId = crypto.randomUUID();
  const planId = crypto.randomUUID();
  await db.query(
    `insert into autenticacion.usuarios (id, nombre, correo, correo_verificado)
     values ($1, 'Riesgo sintético', $2, true)`,
    [userId, `risk-${userId}@example.test`],
  );
  await db.query(
    "update dominio.perfiles_usuario set zona_horaria = 'Etc/UTC' where usuario_id = $1",
    [userId],
  );
  await db.query(
    `insert into dominio.reglas_disponibilidad
       (id, usuario_id, dia_semana, minuto_inicio, minuto_fin)
     values (gen_random_uuid(), $1, 1, 540, 600)`,
    [userId],
  );
  const ids: Record<string, string> = {};
  for (const [name, state] of Object.entries(tasks)) {
    ids[name] = crypto.randomUUID();
    await db.query(
      `insert into dominio.actividades
         (id, usuario_id, tipo, titulo, estado, prioridad, fecha_limite, minutos_estimados,
          porcentaje_progreso, completado_en)
       values ($1, $2, 'academic_task', $3, $4, 'high', $5, 120, $6, $7)`,
      [
        ids[name],
        userId,
        name,
        state,
        `${monday}T12:00:00Z`,
        state === "completed" ? 100 : 0,
        state === "completed" ? `${monday}T07:00:00Z` : null,
      ],
    );
  }
  await db.query(
    `insert into dominio.planes
       (id, usuario_id, estado, version_algoritmo, revision_origen, fecha_desde, fecha_hasta,
        sesion_minima, sesion_maxima, maximo_diario, riesgo_revision_comprobada,
        riesgo_comprobar_en)
     select $1, $2, 'active', 'deterministic-v3', revision, $3, $4, 25, 90, 240, revision, $5
     from dominio.revisiones_planificacion where usuario_id = $2`,
    [planId, userId, monday, shiftLocalDate(monday, 1), `${monday}T07:59:00Z`],
  );
  await db.query(
    `insert into dominio.riesgos_actuales
       (usuario_id, actividad_id, plan_id, revision_origen, version_algoritmo,
        minutos_restantes, minutos_capacidad, minutos_margen, nivel, razones, nivel_cambio_en,
        calculado_en)
     select p.usuario_id, a.id, p.id, p.revision_origen, 'deterministic-v3', 120, 60, -60,
       'high', '{capacity_deficit}', $2, $2
     from dominio.planes p
     join dominio.actividades a on a.usuario_id = p.usuario_id and a.estado <> 'completed'
     where p.id = $1`,
    [planId, `${monday}T01:00:00Z`],
  );
  const notify = (name: string, createdAt: string) =>
    db.query(
      `insert into dominio.notificaciones
         (id, usuario_id, tipo, plan_id, actividad_id, creada_en)
       values (gen_random_uuid(), $1, 'risk_alert', $2, $3, $4)`,
      [userId, planId, ids[name], createdAt],
    );
  return { userId, ids, notify };
}

test(
  "tras 0073 el worker no repite los avisos recientes y no pierde los riesgos pendientes",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AI);
      const monday = upcomingMonday();
      const now = new Date(`${monday}T08:00:00Z`);
      const student = await seedStudentAtRisk(db, monday, {
        recienAvisada: "backlog",
        sinAvisar: "backlog",
        enfriamientoVencido: "backlog",
        completada: "completed",
      });
      await student.notify("recienAvisada", `${monday}T07:00:00Z`);
      await student.notify("enfriamientoVencido", `${shiftLocalDate(monday, -1)}T08:00:00Z`);
      await student.notify("completada", `${shiftLocalDate(monday, -3)}T08:00:00Z`);
      const muted = await seedStudentAtRisk(db, monday, { silenciada: "backlog" });
      await db.query(
        `update dominio.preferencias_usuario set notificaciones_habilitadas = false
         where usuario_id = $1`,
        [muted.userId],
      );
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const assessor = createRiskReassessment(pool);
        const scheduler = createNotificationSchedulerRepository(pool);
        const run = async (userId: string) => [
          (await assessor.processOne(now, userId)).kind,
          (await assessor.processOne(now, userId)).kind,
        ];
        expect(await run(student.userId)).toEqual(["assessed", "empty"]);
        expect(await run(muted.userId)).toEqual(["assessed", "empty"]);
        await scheduler.processDue(now);
        const created = await pool.query<{ title: string; alerts: number }>(
          `select a.titulo as title, count(*)::int as alerts
           from dominio.notificaciones n
           join dominio.actividades a on a.usuario_id = n.usuario_id and a.id = n.actividad_id
           where n.tipo = 'risk_alert' and n.creada_en = $1 and n.usuario_id = any($2)
           group by 1 order by 1`,
          [now, [student.userId, muted.userId]],
        );
        expect(created.rows).toEqual([
          { title: "enfriamientoVencido", alerts: 1 },
          { title: "sinAvisar", alerts: 1 },
        ]);
      });
    }),
  TIMEOUT_MS,
);

/** Cuándo toca volver a comprobar el riesgo de cada plan. */
async function riskChecks(db: Client) {
  const result = await db.query<{ id: string; checkAt: string | null }>(
    `select id, riesgo_comprobar_en::text as "checkAt" from dominio.planes order by id`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.id, row.checkAt]));
}

test(
  "tras 0073 solo activar los avisos o acortar su enfriamiento adelanta la comprobación",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      const original = await riskChecks(db);
      const pending = { ...original, [SEEDED_PLAN]: null };
      const restore = () =>
        db.query("update dominio.planes set riesgo_comprobar_en = $2 where id = $1", [
          SEEDED_PLAN,
          original[SEEDED_PLAN],
        ]);
      expect(original[SEEDED_PLAN]).not.toBeNull();
      await withApplicationPool(db, async (pool) => {
        const preferences = createPreferenceRepository(pool);
        const notices = createNotificationPreferenceRepository(pool);
        const save = async (changes: { enabled: boolean; quietStart: number }) => {
          const row = await preferences.get(SEEDED_USER);
          if (!row) throw new Error("Missing preferences");
          const saved = await preferences.update(SEEDED_USER, {
            minSessionMinutes: row.minSessionMinutes,
            maxSessionMinutes: row.maxSessionMinutes,
            maxDailyMinutes: row.maxDailyMinutes,
            notificationsEnabled: changes.enabled,
            quietStartMinute: changes.quietStart,
            quietEndMinute: row.quietEndMinute,
            version: row.version,
          });
          if (!saved) throw new Error("Preferences were not saved");
          return riskChecks(db);
        };
        const cooldown = async (minutes: number) => {
          const row = await notices.get(SEEDED_USER);
          if (!row) throw new Error("Missing notification preferences");
          const saved = await notices.update(SEEDED_USER, {
            deadlineLeadMinutes: row.deadlineLeadMinutes,
            blockLeadMinutes: row.blockLeadMinutes,
            riskCooldownMinutes: minutes,
            version: row.version,
          });
          if (!saved) throw new Error("Notification preferences were not saved");
          return riskChecks(db);
        };
        // La semilla deja los avisos apagados y 360 minutos de enfriamiento.
        expect(await save({ enabled: false, quietStart: 60 })).toEqual(original);
        expect(await cooldown(720)).toEqual(original);
        expect(await save({ enabled: true, quietStart: 60 })).toEqual(pending);
        await restore();
        expect(await save({ enabled: true, quietStart: 90 })).toEqual(original);
        expect(await save({ enabled: false, quietStart: 90 })).toEqual(original);
        expect(await cooldown(60)).toEqual(pending);
      });
    }),
  TIMEOUT_MS,
);

test(
  "guardar límites y activar avisos mientras se aplica un plan no produce un bloqueo mutuo",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const preferences = createPreferenceRepository(pool);
        const row = await preferences.get(SEEDED_USER);
        if (!row) throw new Error("Missing preferences");
        const applying = await pool.connect();
        let saving: Promise<string> | undefined;
        try {
          await applying.query("begin");
          // Aplicar un plan toma primero la revisión y después el plan activo.
          await applying.query(
            "select 1 from autenticacion.usuarios where id = $1 for no key update",
            [SEEDED_USER],
          );
          saving = preferences
            .update(SEEDED_USER, {
              minSessionMinutes: row.minSessionMinutes + 5,
              maxSessionMinutes: row.maxSessionMinutes,
              maxDailyMinutes: row.maxDailyMinutes,
              notificationsEnabled: true,
              quietStartMinute: row.quietStartMinute,
              quietEndMinute: row.quietEndMinute,
              version: row.version,
            })
            .then(
              () => "saved",
              (error: Error) => String(error.cause ?? error),
            );
          for (let attempt = 0; ; attempt++) {
            const waiting = await db.query(
              `select 1 from pg_stat_activity
               where datname = current_database() and wait_event_type = 'Lock'`,
            );
            if (waiting.rowCount) break;
            if (attempt === 500) throw new Error("The update never waited for a lock");
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          await applying.query("update dominio.planes set version = version + 1 where id = $1", [
            SEEDED_PLAN,
          ]);
          await applying.query("commit");
        } finally {
          await applying.query("rollback");
          applying.release();
        }
        expect(await saving).toBe("saved");
        expect((await riskChecks(db))[SEEDED_PLAN]).toBeNull();
      });
    }),
  TIMEOUT_MS,
);

test(
  "0073 retira tres tablas, solo añade la petición de comprobación y quedan 35 tablas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AI);
      const routines = await databaseRoutines(db);
      await migrate(db, DROP_RISK);
      const after = await databaseRoutines(db);
      expect(routines.filter((name) => !after.includes(name))).toEqual([]);
      expect(after.filter((name) => !routines.includes(name))).toEqual([
        "function dominio.pedir_comprobacion_riesgo()",
        "trigger preferencias_avisos_comprobacion_riesgo on dominio.preferencias_avisos",
        "trigger preferencias_usuario_comprobacion_riesgo on dominio.preferencias_usuario",
      ]);
      expect((await columnsByTable(db)).size).toBe(35);
    }),
  TIMEOUT_MS,
);

/** Todo lo que debe recuperar la reversión de 0073. */
async function riskSchemaState(db: Client) {
  const tables = [];
  for (const table of [...RISK_TABLES, "dominio.planes", "dominio.preferencias_usuario"])
    tables.push(await tableStructure(db, table));
  const triggers = await db.query(
    `select pg_get_triggerdef(oid) as definition from pg_trigger
     where not tgisinternal order by 1`,
  );
  return { tables, triggers: triggers.rows, routines: await databaseRoutines(db) };
}

test(
  "la reversión de 0073 recupera las tres tablas vacías con todo lo suyo y quita lo añadido",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AI);
      const original = await riskSchemaState(db);
      await migrate(db, DROP_RISK);
      const checks = await riskChecks(db);
      await db.query(rollbackSql(DROP_RISK));
      expect(await riskSchemaState(db)).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_RISK)).toBe(false);
      expect(await riskChecks(db)).toEqual(checks);
      for (const table of RISK_TABLES) {
        const rows = await db.query(`select 1 from ${quote(table)}`);
        expect(rows.rowCount).toBe(0);
      }
    }),
  TIMEOUT_MS,
);

/** Envía hasta vaciar la cola y devuelve lo que salió: aviso y teléfonos. */
async function deliverAll(db: Client) {
  const sentTo: Record<string, string[]> = {};
  const results: string[] = [];
  await withApplicationPool(db, async (pool) => {
    const deliveries = createPushDeliveryRepository(pool, PUSH_CIPHER);
    for (let attempt = 0; attempt < 50; attempt++) {
      const result = await deliveries.processOne(async (token, notification) => {
        sentTo[notification.id] = [...(sentTo[notification.id] ?? []), token].sort();
        return "sent";
      }, new Date("2026-10-05T12:00:00.000Z"));
      if (result.kind === "empty") return;
      results.push(result.kind);
    }
    throw new Error("The push queue never emptied");
  });
  return { sentTo, results };
}

async function noticeOfPlan(db: Client, plan: string) {
  const found = await db.query<{ id: string }>(
    "select id from dominio.notificaciones where plan_id = $1 and tipo = 'plan_applied'",
    [plan],
  );
  return found.rows[0]?.id ?? "";
}

test(
  "tras 0074 solo sale lo que seguía pendiente y nada enviado, agotado o antiguo se repite",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      const recent = await noticeOfPlan(db, pushPlan(2));
      const every = [...PUSH_TOKENS];
      const first = await deliverAll(db);
      expect(first.sentTo).toEqual({
        [pushNotice(1)]: every,
        [pushNotice(7)]: every,
        // Su arrendamiento ya había vencido: el código anterior también lo reintentaba.
        [pushNotice(8)]: every,
        [pushNotice(12)]: every,
        [recent]: every,
      });
      // Los otros dos que salen de la cola caducaron hace meses: se cierran sin enviarse.
      expect(first.results.sort()).toEqual([...Array(5).fill("sent"), "suppressed", "suppressed"]);
      // Aunque pase todo el tiempo programado, solo queda lo que aún no había salido.
      await db.query(
        `update dominio.notificaciones set envio_disponible_en = now(),
           envio_arrendado_hasta = case when envio_estado = 'sending'
             then now() - interval '1 second' end
         where envio_estado is not null`,
      );
      expect((await deliverAll(db)).sentTo).toEqual({
        [pushNotice(4)]: every,
        [pushNotice(13)]: every,
      });
      expect((await pushState(db, [pushNotice(5)]))[pushNotice(5)]?.state).toBe("dead");
    }),
  TIMEOUT_MS,
);

test(
  "0074 espera a quien estaba aplicando un plan y no pierde su aviso pendiente",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_RISK);
      const plan = pushPlan(40);
      await db.query(
        `insert into dominio.planes
           (id, usuario_id, estado, version_algoritmo, revision_origen, fecha_desde,
            fecha_hasta, sesion_minima, sesion_maxima, maximo_diario)
         values ($1, $2, 'draft', 'synthetic-2', 9, '2026-01-12', '2026-01-19', 25, 90, 240)`,
        [plan, PUSH_USER],
      );
      // El orden con el que aplicaba el código anterior: el plan y después su evento.
      const outcome = await migrateDuringWrite(
        db,
        DROP_PUSH_QUEUE,
        (writer) =>
          writer.query("update dominio.planes set estado = 'active' where id = $1", [plan]),
        (writer) =>
          writer.query(
            `insert into dominio.bandeja_salida (usuario_id, tipo_evento, plan_id)
             values ($1, 'plan.applied', $2)`,
            [PUSH_USER, plan],
          ),
      );
      expect(outcome).toBe("migrated");
      const notice = await noticeOfPlan(db, plan);
      expect((await pushState(db, [notice]))[notice]?.state).toBe("pending");
    }),
  TIMEOUT_MS,
);

test(
  "0074 espera al worker anterior que marcaba un envío y no lo vuelve a enviar",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_RISK);
      const outcome = await migrateDuringWrite(db, DROP_PUSH_QUEUE, (writer) =>
        writer.query(
          `update dominio.envios_push set estado = 'done', enviado_en = now()
           where notificacion_id = $1`,
          [pushNotice(12)],
        ),
      );
      expect(outcome).toBe("migrated");
      expect((await pushState(db, [pushNotice(12)]))[pushNotice(12)]).toMatchObject({
        state: "done",
        sentAt: expect.any(String),
      });
    }),
  TIMEOUT_MS,
);

test(
  "0074 retira la cola push y la bandeja de salida sin cambiar rutinas y quedan 33 tablas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_RISK);
      const routines = await databaseRoutines(db);
      await migrate(db, DROP_PUSH_QUEUE);
      expect(await databaseRoutines(db)).toEqual(routines);
      const tables = await columnsByTable(db);
      expect(PUSH_QUEUE_TABLES.filter((table) => tables.has(table))).toEqual([]);
      expect(tables.size).toBe(33);
      // Los avisos anteriores de «Plan aplicado» se quedan; la base ya no admite otra forma.
      await expect(
        db.query(
          `insert into dominio.notificaciones (id, usuario_id, tipo)
           values (gen_random_uuid(), $1, 'plan_applied')`,
          [PUSH_USER],
        ),
      ).rejects.toThrow("notificaciones_forma_ck");
      await expect(
        db.query("update dominio.notificaciones set envio_disponible_en = null where id = $1", [
          pushNotice(1),
        ]),
      ).rejects.toThrow("notificaciones_envio_ck");
    }),
  TIMEOUT_MS,
);

/** Todo lo que debe recuperar la reversión de 0074. */
async function pushSchemaState(db: Client) {
  const tables = [];
  for (const table of [...PUSH_QUEUE_TABLES, "dominio.notificaciones"]) {
    const structure = (await tableStructure(db, table)) as { columns: unknown[] };
    // La columna recuperada queda al final: aquí no importa el orden.
    tables.push({
      ...structure,
      columns: structure.columns.map((column) => JSON.stringify(column)).sort(),
    });
  }
  return { tables, routines: await databaseRoutines(db) };
}

/** Envíos pendientes tal como los lee el código anterior, sin sus identificadores. */
async function pendingJobs(db: Client) {
  const result = await db.query(
    `select notificacion_id as notice, dispositivo_id as device, estado as state,
       intentos as attempts, disponible_en::text as available,
       arrendado_hasta::text as lease, left(traza_id, 1) as trace
     from dominio.envios_push where estado in ('pending', 'sending')
       and notificacion_id::text like 'c6000000-%'
     order by 1, 2`,
  );
  return result.rows;
}

test(
  "la reversión de 0074 recupera las dos tablas y solo repone los envíos pendientes",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_RISK);
      const original = await pushSchemaState(db);
      await migrate(db, DROP_PUSH_QUEUE);
      const notices = Array.from({ length: 13 }, (_, index) => pushNotice(index + 1));
      const states = await pushState(db, notices);
      const total = await db.query("select count(*)::int as total from dominio.notificaciones");
      await db.query(rollbackSql(DROP_PUSH_QUEUE));
      expect(await pushSchemaState(db)).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_PUSH_QUEUE)).toBe(false);
      expect(
        (await db.query("select count(*)::int as total from dominio.notificaciones")).rows,
      ).toEqual(total.rows);
      const restored = await pendingJobs(db);
      const open = notices.filter((id) => ["pending", "sending"].includes(states[id]?.state ?? ""));
      // Uno por teléfono, con los intentos y la programación que tenía el aviso.
      expect(restored).toEqual(
        open.flatMap((id) =>
          [1, 2, 3].map((phone) => ({
            notice: id,
            device: `c4000000-0000-4000-8000-00000000007${phone}`,
            state: states[id]?.state,
            attempts: states[id]?.attempts,
            available: states[id]?.available,
            lease: states[id]?.lease,
            trace: states[id]?.trace,
          })),
        ),
      );
      const finished = await db.query(
        `select 1 from dominio.envios_push where estado not in ('pending', 'sending')`,
      );
      expect(finished.rowCount).toBe(0);
      // El código anterior exige que cada «Plan aplicado» venga de un evento ya procesado.
      const orphans = await db.query(
        `select 1 from dominio.notificaciones n
         left join dominio.bandeja_salida o on o.id = n.evento_salida_id
           and o.usuario_id = n.usuario_id and o.plan_id = n.plan_id and o.estado = 'done'
         where n.tipo = 'plan_applied' and o.id is null`,
      );
      expect(orphans.rowCount).toBe(0);
      // Volver a aplicar conserva lo pendiente.
      await migrate(db, DROP_PUSH_QUEUE);
      expect(await pushState(db, open)).toEqual(
        Object.fromEntries(open.map((id) => [id, states[id]])),
      );
    }),
  TIMEOUT_MS,
);

const HISTORY_JSONB = "0075_historial_reportes_en_jsonb.sql";
const UNIFY_AUTH_MAIL = "0076_unir_correos_autenticacion.sql";
const ACCOUNT_STATE = "0077_rol_y_eliminacion_en_usuarios.sql";
const UNIFY_PROFILE = "0078_perfil_y_preferencias_unificados.sql";
const DROP_HEARTBEAT = "0079_quitar_latido_y_proteger_configuracion_ia.sql";
const PROFILE_TABLES = [
  "dominio.perfiles_usuario",
  "dominio.revisiones_planificacion",
  "dominio.planificacion_automatica",
  "dominio.preferencias_avisos",
];
const ACCOUNT_BLOCK = [
  {
    migration: HISTORY_JSONB,
    previous: DROP_PUSH_QUEUE,
    before: ["dominio.historial_reportes"],
    structure: ["dominio.historial_reportes", "dominio.reportes", "autenticacion.usuarios"],
    tables: 32,
  },
  {
    migration: UNIFY_AUTH_MAIL,
    previous: HISTORY_JSONB,
    before: ["autenticacion.correos_recuperacion", "autenticacion.correos_verificacion"],
    structure: ["autenticacion.correos_recuperacion", "autenticacion.correos_verificacion"],
    tables: 31,
  },
  {
    migration: ACCOUNT_STATE,
    previous: UNIFY_AUTH_MAIL,
    before: ["autenticacion.roles_usuario", "dominio.solicitudes_eliminacion"],
    structure: [
      "autenticacion.roles_usuario",
      "dominio.solicitudes_eliminacion",
      "autenticacion.usuarios",
    ],
    tables: 29,
  },
  {
    migration: UNIFY_PROFILE,
    previous: ACCOUNT_STATE,
    before: [...PROFILE_TABLES, "dominio.preferencias_usuario"],
    structure: [...PROFILE_TABLES, "dominio.preferencias_usuario", "autenticacion.usuarios"],
    tables: 25,
  },
];

for (const { migration, previous, before, structure, tables } of ACCOUNT_BLOCK) {
  const number = migration.slice(0, 4);

  test(
    `la reversión de ${number} recupera estructura, permisos y datos, y quedan ${tables} tablas`,
    () =>
      withSeededBaseline(async (db) => {
        await migrate(db, previous);
        const state = async () => {
          const shapes = [];
          for (const table of structure) shapes.push(await tableStructure(db, table));
          const all = await snapshot(db);
          return {
            shapes,
            routines: await databaseRoutines(db),
            rows: before.map((table) => sortRows(all[table]?.rows ?? [])),
          };
        };
        const original = await state();
        await migrate(db, migration);
        expect((await columnsByTable(db)).size).toBe(tables);
        await db.query(rollbackSql(migration));
        expect(await state()).toEqual(original);
        expect((await readAppliedMigrations(db)).has(migration)).toBe(false);
        await migrate(db, migration);
        expect((await columnsByTable(db)).size).toBe(tables);
      }),
    TIMEOUT_MS,
  );

  test(
    `${number} espera a quien está borrando una cuenta sin interbloquearse`,
    () =>
      withSeededBaseline(async (db) => {
        await migrate(db, previous);
        // El orden de la aplicación: primero la cuenta y después lo que cae con ella.
        const outcome = await migrateDuringWrite(
          db,
          migration,
          (writer) =>
            writer.query("update autenticacion.usuarios set nombre = nombre where id = $1", [
              HISTORY_ACTOR,
            ]),
          (writer) =>
            writer.query("delete from autenticacion.usuarios where id = $1", [HISTORY_ACTOR]),
        );
        expect(outcome).toBe("migrated");
        const left = await db.query(`select 1 from autenticacion.usuarios where id = $1`, [
          HISTORY_ACTOR,
        ]);
        expect(left.rowCount).toBe(0);
      }),
    TIMEOUT_MS,
  );
}

test(
  "0075 espera a quien respondía un reporte y conserva su entrada",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_PUSH_QUEUE);
      const report = "c0000000-0000-4000-8000-000000000001";
      const entry = "c1000000-0000-4000-8000-0000000000ee";
      // El orden del código anterior: bloquea el reporte y después escribe su historial.
      const outcome = await migrateDuringWrite(
        db,
        HISTORY_JSONB,
        (writer) =>
          writer.query("select 1 from dominio.reportes where id = $1 for update", [report]),
        (writer) =>
          writer.query(
            `insert into dominio.historial_reportes (id, reporte_id, accion, registrado_en)
             values ($1, $2, 'replied', clock_timestamp())`,
            [entry, report],
          ),
      );
      expect(outcome).toBe("migrated");
      const kept = await db.query(
        `select 1 from dominio.reportes where id = $1 and historial -> -1 ->> 'id' = $2`,
        [report, entry],
      );
      expect(kept.rowCount).toBe(1);
    }),
  TIMEOUT_MS,
);

test(
  "0076 espera al worker que marcaba un correo como enviado y no lo vuelve a enviar",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, HISTORY_JSONB);
      const id = "a2000000-0000-4000-8000-0000000000f1";
      const outcome = await migrateDuringWrite(db, UNIFY_AUTH_MAIL, (writer) =>
        writer.query(
          `update autenticacion.correos_recuperacion
           set estado = 'done', contenido_cifrado = null, procesado_en = now() where id = $1`,
          [id],
        ),
      );
      expect(outcome).toBe("migrated");
      const mail = await db.query(
        `select estado as state, contenido_cifrado as payload
         from autenticacion.correos_autenticacion where id = $1`,
        [id],
      );
      expect(mail.rows).toEqual([{ state: "done", payload: null }]);
    }),
  TIMEOUT_MS,
);

test(
  "tras 0076 el worker entrega cada correo migrado con la clave de su tipo",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      // Quedan listos solo los pendientes cifrados de verdad.
      await db.query(
        `update autenticacion.correos_autenticacion set disponible_en =
           case when id::text like '%0000f1' then now() - interval '1 second'
             else '2099-01-01' end`,
      );
      await withApplicationPool(db, async (pool) => {
        for (const [type, repository] of [
          ["recovery", createRecoveryMailRepository(pool, AUTH_MAIL_SECRET)],
          ["verification", createVerificationMailRepository(pool, AUTH_MAIL_SECRET)],
        ] as const) {
          const sent: string[] = [];
          const deliver = async (_: string, link: string) => {
            sent.push(link);
          };
          expect((await repository.processOne(deliver)).kind).toBe("delivered");
          expect((await repository.processOne(deliver)).kind).toBe("empty");
          expect(sent).toEqual([`https://example.test/${type}/pending`]);
        }
      });
    }),
  TIMEOUT_MS,
);

test(
  "0077 espera a un cambio de rol y a una cancelación sin confirmar y no los pierde",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_AUTH_MAIL);
      const outcome = await migrateDuringWrite(db, ACCOUNT_STATE, async (writer) => {
        await writer.query(
          "update autenticacion.roles_usuario set rol = 'admin', version = 8 where usuario_id = $1",
          [HISTORY_ACTOR],
        );
        await writer.query("delete from dominio.solicitudes_eliminacion where usuario_id = $1", [
          HISTORY_ACTOR,
        ]);
      });
      expect(outcome).toBe("migrated");
      const account = await db.query(
        `select rol, rol_version as version, eliminacion_estado as deletion
         from autenticacion.usuarios where id = $1`,
        [HISTORY_ACTOR],
      );
      expect(account.rows).toEqual([{ rol: "admin", version: 8, deletion: null }]);
    }),
  TIMEOUT_MS,
);

/**
 * Un cambio sin confirmar en una sola de las tablas que 0078 copia y borra. Sin los triggers,
 * la escritura no toca ninguna otra: si falta el bloqueo de esa tabla, la copia no lo ve.
 */
const UNCOMMITTED_BEFORE_0078 = [
  {
    table: "el perfil",
    write: "update dominio.perfiles_usuario set idioma = 'es', version = 70 where usuario_id = $1",
    read: "select idioma = 'es' and perfil_version = 70 as kept from autenticacion.usuarios where id = $1",
  },
  {
    table: "la revisión de planificación",
    write: "update dominio.revisiones_planificacion set revision = 777 where usuario_id = $1",
    read: "select revision_planificacion = 777 as kept from autenticacion.usuarios where id = $1",
  },
  {
    table: "el estado del planificador",
    write: "update dominio.planificacion_automatica set revision = 555 where usuario_id = $1",
    read: "select plan_automatico_revision = 555 as kept from autenticacion.usuarios where id = $1",
  },
  {
    table: "las preferencias de avisos",
    write: `update dominio.preferencias_avisos set anticipacion_plazo_minutos = 200
            where usuario_id = $1`,
    read: `select anticipacion_plazo_minutos = 200 as kept from dominio.preferencias_usuario
           where usuario_id = $1`,
  },
];

for (const { table, write, read } of UNCOMMITTED_BEFORE_0078)
  test(
    `0078 espera a quien escribía ${table} y no pierde su cambio`,
    () =>
      withSeededBaseline(async (db) => {
        await migrate(db, ACCOUNT_STATE);
        const outcome = await migrateDuringWrite(db, UNIFY_PROFILE, async (writer) => {
          await writer.query("set local session_replication_role = replica");
          await writer.query(write, [SEEDED_USER]);
        });
        expect(outcome).toBe("migrated");
        expect((await db.query(read, [SEEDED_USER])).rows).toEqual([{ kept: true }]);
      }),
    TIMEOUT_MS,
  );

test(
  "0078 toma las preferencias antes que la revisión: no se interbloquea con quien las guarda",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, ACCOUNT_STATE);
      const revision = async (table: string, key: string, column: string) =>
        Number(
          (
            await db.query(`select ${column} as value from ${table} where ${key} = $1`, [
              SEEDED_USER,
            ])
          ).rows[0]?.value,
        );
      const before = await revision("dominio.revisiones_planificacion", "usuario_id", "revision");
      // Como la aplicación: primero la fila de preferencias y su trigger avanza la revisión.
      const outcome = await migrateDuringWrite(
        db,
        UNIFY_PROFILE,
        (writer) =>
          writer.query(
            "select 1 from dominio.preferencias_usuario where usuario_id = $1 for update",
            [SEEDED_USER],
          ),
        (writer) =>
          writer.query(
            "update dominio.preferencias_usuario set sesion_minima = 31 where usuario_id = $1",
            [SEEDED_USER],
          ),
      );
      expect(outcome).toBe("migrated");
      expect(await revision("autenticacion.usuarios", "id", "revision_planificacion")).toBe(
        before + 1,
      );
    }),
  TIMEOUT_MS,
);

test(
  "la reversión de 0078 devuelve los triggers de registro, de nombre y de enfriamiento",
  () =>
    withSeededBaseline(async (db) => {
      const triggers = async () =>
        (
          await db.query(
            `select pg_get_triggerdef(oid) as definition from pg_trigger
             where not tgisinternal order by 1`,
          )
        ).rows;
      await migrate(db, ACCOUNT_STATE);
      const original = await triggers();
      await migrate(db, UNIFY_PROFILE);
      await db.query(rollbackSql(UNIFY_PROFILE));
      expect(await triggers()).toEqual(original);
      const user = crypto.randomUUID();
      await db.query(
        `insert into autenticacion.usuarios (id, nombre, correo, correo_verificado, avatar)
         values ($1, 'Tras revertir', 'rollback@example.test', true, 'avatar-owl')`,
        [user],
      );
      await db.query("update autenticacion.usuarios set nombre = 'Otro' where id = $1", [user]);
      const created = await db.query(
        `select p.nombre, p.avatar, u.avatar as transport, r.revision::int,
           (select count(*)::int from dominio.preferencias_avisos n
            where n.usuario_id = u.id) as notices
         from autenticacion.usuarios u
         join dominio.perfiles_usuario p on p.usuario_id = u.id
         join dominio.revisiones_planificacion r on r.usuario_id = u.id
         where u.id = $1`,
        [user],
      );
      expect(created.rows).toEqual([
        { nombre: "Otro", avatar: "avatar-owl", transport: null, revision: 3, notices: 1 },
      ]);
    }),
  TIMEOUT_MS,
);

test(
  "las migraciones no pierden lo confirmado mientras esperan, aunque la base lea repetible",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, ACCOUNT_STATE);
      // Como un servidor con default_transaction_isolation = 'repeatable read': la primera
      // consulta fijaría la foto antes de los bloqueos y la copia no vería lo confirmado después.
      await db.query("set default_transaction_isolation = 'repeatable read'");
      const outcome = await migrateDuringWrite(db, UNIFY_PROFILE, async (writer) => {
        await writer.query("set local session_replication_role = replica");
        await writer.query(
          `update dominio.preferencias_avisos set anticipacion_plazo_minutos = 200
           where usuario_id = $1`,
          [SEEDED_USER],
        );
      });
      expect(outcome).toBe("migrated");
      const kept = await db.query(
        `select anticipacion_plazo_minutos as minutes from dominio.preferencias_usuario
         where usuario_id = $1`,
        [SEEDED_USER],
      );
      expect(kept.rows).toEqual([{ minutes: 200 }]);
    }),
  TIMEOUT_MS,
);

test(
  "la ejecución compartida rechaza una transacción que no lee lo confirmado",
  () =>
    withTemporaryDatabase(async (db) => {
      await db.query("begin isolation level repeatable read");
      try {
        await expect(applyPendingMigrations(db, new Map())).rejects.toThrow(/read committed/);
      } finally {
        await db.query("rollback");
      }
    }),
  TIMEOUT_MS,
);

test(
  "tras 0079 la aplicación no puede cambiar la clave, el tipo ni el id de la configuración de IA",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const code = (sql: string) =>
          pool.query(sql).then(
            () => "accepted",
            (error: { code?: string }) => error.code,
          );
        for (const assignment of [
          "clave = clave",
          "tipo = tipo",
          "id = id",
          "id = gen_random_uuid()",
        ])
          expect({
            assignment,
            code: await code(`update dominio.configuracion_ia set ${assignment}`),
          }).toEqual({ assignment, code: "42501" });
        expect(
          await code(
            `insert into dominio.configuracion_ia (clave, tipo, id, clave_cifrada)
             select clave, tipo, gen_random_uuid(), clave_cifrada from dominio.configuracion_ia
             where tipo = 'provider'
             on conflict (clave) do update set id = excluded.id`,
          ),
        ).toBe("42501");
        expect(await code("delete from dominio.configuracion_ia")).toBe("42501");
        // Lo que guarda la aplicación se sigue pudiendo cambiar y bloquear.
        expect(
          await code(
            `update dominio.configuracion_ia set habilitado = habilitado,
               actualizado_en = actualizado_en, clave_cifrada = clave_cifrada,
               proveedor_clave = proveedor_clave, modelo_id = modelo_id,
               tiempo_limite_ms = tiempo_limite_ms, maximo_salida_tokens = maximo_salida_tokens,
               presupuesto_diario_tokens = presupuesto_diario_tokens,
               precio_entrada_usd_millon = precio_entrada_usd_millon,
               precio_salida_usd_millon = precio_salida_usd_millon`,
          ),
        ).toBe("accepted");
        expect(
          await code("select id from dominio.configuracion_ia where tipo = 'provider' for update"),
        ).toBe("accepted");
      });
    }),
  TIMEOUT_MS,
);

test(
  "la reversión de 0079 recupera el latido y los permisos, y vuelve a aplicarse",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, UNIFY_PROFILE);
      expect((await columnsByTable(db)).size).toBe(25);
      const state = async () => ({
        heartbeat: await tableStructure(db, "dominio.latido_procesos"),
        config: await tableStructure(db, "dominio.configuracion_ia"),
        columnGrants: (
          await db.query(
            `select attname, attacl::text from pg_attribute
             where attrelid = 'dominio.configuracion_ia'::regclass and attacl is not null
             order by 1`,
          )
        ).rows,
      });
      const original = await state();
      await migrate(db, DROP_HEARTBEAT);
      expect((await columnsByTable(db)).size).toBe(24);
      await db.query(rollbackSql(DROP_HEARTBEAT));
      expect(await state()).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_HEARTBEAT)).toBe(false);
      await migrate(db, DROP_HEARTBEAT);
      expect((await columnsByTable(db)).size).toBe(24);
    }),
  TIMEOUT_MS,
);

const LEGAL_IN_CODE = "0080_textos_legales_en_codigo.sql";
const LEGAL_TABLES = ["dominio.documentos_privacidad", "dominio.consentimientos"];

/** Las 20 tablas con las que queda el sistema. */
const FINAL_TABLES = [
  "autenticacion.almacen_seguro",
  "autenticacion.correos_autenticacion",
  "autenticacion.cuentas",
  "autenticacion.usuarios",
  "dominio.actividades",
  "dominio.anuncios",
  "dominio.auditoria",
  "dominio.bloques_plan",
  "dominio.configuracion_ia",
  "dominio.dispositivos_push",
  "dominio.eventos_calendario",
  "dominio.notificaciones",
  "dominio.planes",
  "dominio.preferencias_usuario",
  "dominio.reglas_disponibilidad",
  "dominio.reportes",
  "dominio.sesiones_asistente",
  "dominio.subtareas",
  "dominio.uso_ia",
  "public.migraciones",
];

test(
  "quedan exactamente las 21 tablas acordadas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      expect([...(await columnsByTable(db)).keys()].sort()).toEqual(FINAL_TABLES);
    }),
  TIMEOUT_MS,
);

/** Acepta, en las tablas de antes, un documento nuevo con otro texto. */
async function acceptAnotherText(
  client: Client,
  user: string,
  content = `${legalDocument("privacy").content}\n`,
) {
  await client.query(
    `with document as (
       insert into dominio.documentos_privacidad (id, tipo, version, idioma, contenido, publicado_en)
       values ('e3000000-0000-4000-8000-000000000001', 'privacy', 9, 'es', $2, now())
       returning id
     )
     insert into dominio.consentimientos (id, usuario_id, documento_id, decision)
     select gen_random_uuid(), $1, id, 'accepted' from document`,
    [user, content],
  );
}

const REFUSAL_0080 =
  "0080 refused: current acceptances refer to texts that differ from the ones embedded in the app: " +
  "privacy v9 es (document e3000000-0000-4000-8000-000000000001, 1 accounts)";

test(
  "0080 se niega si alguien aceptó un texto distinto, aunque sea por un salto de línea",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HEARTBEAT);
      await acceptAnotherText(db, consentUser(5));
      const before = await snapshot(db);
      await expect(migrate(db)).rejects.toThrow(REFUSAL_0080);
      expect(await snapshot(db)).toEqual(before);
    }),
  TIMEOUT_MS,
);

test(
  "0080 migra sin decisiones y sin documentos",
  () =>
    withTemporaryDatabase(async (db) => {
      await migrate(db, DROP_HEARTBEAT);
      await db.query(
        `insert into autenticacion.usuarios (id, nombre, correo, correo_verificado)
         values (gen_random_uuid(), 'Sin textos', 'empty@example.test', true)`,
      );
      await migrate(db);
      expect(await consentColumnsByAccount(db)).toEqual({});
    }),
  TIMEOUT_MS,
);

test(
  "0080 migra si hay documentos con otros textos que nadie tiene aceptados",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HEARTBEAT);
      await db.query("delete from dominio.consentimientos");
      await migrate(db);
      expect(await consentColumnsByAccount(db)).toEqual({});
    }),
  TIMEOUT_MS,
);

test(
  "0080 espera a quien esté aceptando y se niega si lo que acepta es otro texto",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HEARTBEAT);
      const outcome = await migrateDuringWrite(db, LEGAL_IN_CODE, (writer) =>
        acceptAnotherText(writer, consentUser(5)),
      );
      expect(outcome).toBe(REFUSAL_0080);
      expect((await columnsByTable(db)).has("dominio.consentimientos")).toBe(true);
    }),
  TIMEOUT_MS,
);

test(
  "0080 espera a quien esté revocando la IA y no conserva la aceptación anterior",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HEARTBEAT);
      const outcome = await migrateDuringWrite(db, LEGAL_IN_CODE, (writer) =>
        writer.query(
          `insert into dominio.consentimientos (id, usuario_id, documento_id, decision)
           values (gen_random_uuid(), $1, $2, 'revoked')`,
          [consentUser(1), legalDocument("ai").id],
        ),
      );
      expect(outcome).toBe("migrated");
      expect((await consentColumnsByAccount(db))[consentUser(1)]?.[5]).toBe("revoked");
    }),
  TIMEOUT_MS,
);

test(
  "la pantalla de auditoría muestra igual las acciones antiguas sobre documentos",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HEARTBEAT);
      const added = [
        "e4000000-0000-4000-8000-000000000001",
        "e4000000-0000-4000-8000-000000000002",
      ];
      await db.query(
        `insert into dominio.auditoria (id, categoria, accion, actor_id, objetivo_id, detalle)
         select id, 'admin', action, 'a0000000-0000-4000-8000-000000000002',
           'd0000000-0000-4000-8000-000000000001',
           '{"kind": "document", "type": "terms", "version": 1}'
         from unnest($1::uuid[], array['privacy_document.created', 'privacy_document.published'])
           as added (id, action)`,
        [added],
      );
      await withApplicationPool(db, async (pool) => {
        const before = await createAdminRepository(pool, "synthetic-secret").listAudit(null);
        await migrate(db);
        const after = await createAdminRepository(pool, "synthetic-secret").listAudit(null);
        expect(after).toEqual(before);
        expect(
          after
            .filter((row) => added.includes(row.id))
            .map((row) => [row.documentType, row.documentVersion]),
        ).toEqual([
          ["terms", 1],
          ["terms", 1],
        ]);
      });
    }),
  TIMEOUT_MS,
);

async function legalSchemaState(db: Client) {
  const tables = [];
  for (const table of [...LEGAL_TABLES, "autenticacion.usuarios"])
    tables.push(await tableStructure(db, table));
  const functions = await db.query(
    `select pg_get_functiondef(oid) as definition, proacl::text as grants
     from pg_proc where proname in ('proteger_documento_publicado', 'validar_consentimiento')
     order by proname`,
  );
  const triggers = await db.query(
    `select pg_get_triggerdef(oid) as definition from pg_trigger
     where not tgisinternal and tgrelid = any (
       select to_regclass(name) from unnest($1::text[]) name) order by 1`,
    [LEGAL_TABLES],
  );
  const sequence = await db.query(
    `select relacl::text as grants from pg_class
     where oid = to_regclass('dominio.consentimientos_orden_seq')`,
  );
  return { tables, functions: functions.rows, triggers: triggers.rows, sequence: sequence.rows };
}

test(
  "la reversión de 0080 recupera tablas, textos y decisiones vigentes, y vuelve a aplicarse",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_HEARTBEAT);
      const original = await legalSchemaState(db);
      await migrate(db, LEGAL_IN_CODE);
      const carried = await consentColumnsByAccount(db);

      // Sin los textos, que no se repiten en el SQL, se niega y no cambia nada.
      await expect(db.query(rollbackSql(LEGAL_IN_CODE))).rejects.toThrow(
        "0080 rollback refused: load the legal texts first",
      );
      await db.query("rollback");
      await db.query(legalDocumentsStagingSql());
      await db.query(rollbackSql(LEGAL_IN_CODE));
      expect(await legalSchemaState(db)).toEqual(original);
      expect((await readAppliedMigrations(db)).has(LEGAL_IN_CODE)).toBe(false);
      // La revocación sigue siendo la última decisión: la aplicación anterior no abre la IA.
      const latest = await db.query(
        `select distinct on (d.tipo) d.tipo, c.decision from dominio.consentimientos c
         join dominio.documentos_privacidad d on d.id = c.documento_id
         where c.usuario_id = $1 order by d.tipo, c.orden desc`,
        [consentUser(2)],
      );
      expect(latest.rows.map((row) => [row.tipo, row.decision])).toEqual([
        ["ai", "revoked"],
        ["privacy", "accepted"],
        ["terms", "accepted"],
      ]);
      await withApplicationPool(db, async (pool) => {
        await pool.query(
          `insert into dominio.consentimientos (id, usuario_id, documento_id, decision)
           values (gen_random_uuid(), $1, $2, 'accepted')`,
          [consentUser(5), legalDocument("terms").id],
        );
      });
      await db.query("delete from dominio.consentimientos where usuario_id = $1", [consentUser(5)]);

      await migrate(db, LEGAL_IN_CODE);
      expect(await consentColumnsByAccount(db)).toEqual(carried);
      expect(carried).toEqual(EXPECTED_CONSENTS);
    }),
  TIMEOUT_MS,
);

test(
  "tras revertir 0080 con la versión 2 aceptada, se vuelve a aplicar con el procedimiento de la guía",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, LEGAL_IN_CODE);
      const user = consentUser(1);
      await db.query(
        `update autenticacion.usuarios set privacidad_version = 2, privacidad_aceptada_en = now(),
           consentimiento_ia_version = 2, consentimiento_ia_decision = 'accepted',
           consentimiento_ia_en = now() where id = $1`,
        [user],
      );
      await db.query(legalDocumentsStagingSql());
      await db.query(rollbackSql(LEGAL_IN_CODE));
      const reverted = await snapshot(db);
      await expect(migrate(db, LEGAL_IN_CODE)).rejects.toThrow("0080 refused");
      expect(await snapshot(db)).toEqual(reverted);
      // El borrado tal como está escrito en docs/LOCAL_DEVELOPMENT.md.
      const guide = readFileSync(
        new URL("../../../docs/LOCAL_DEVELOPMENT.md", import.meta.url),
        "utf8",
      );
      const section = guide.slice(guide.indexOf("#### Volver a aplicar 0080"));
      const removal = section.match(/```sql\n(delete from [\s\S]*?)```/)?.[1];
      await db.query(removal as string);
      await migrate(db, LEGAL_IN_CODE);
      expect(
        (
          await db.query(
            `select terminos_version as terms, privacidad_version as privacy,
               consentimiento_ia_version as ai, consentimiento_ia_decision as decision
             from autenticacion.usuarios where id = $1`,
            [user],
          )
        ).rows,
      ).toEqual([{ terms: 1, privacy: null, ai: null, decision: null }]);
    }),
  TIMEOUT_MS,
);

test(
  "quien aceptó la versión 1 conserva su constancia y debe aceptar las nuevas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      const user = consentUser(5);
      await db.query(
        `update autenticacion.usuarios set terminos_version = 1, terminos_aceptados_en = now(),
           privacidad_version = 1, privacidad_aceptada_en = now(), consentimiento_ia_version = 1,
           consentimiento_ia_decision = 'accepted', consentimiento_ia_en = now()
         where id = $1`,
        [user],
      );
      await withApplicationPool(db, async (pool) => {
        const privacy = createPrivacyRepository(pool);
        const accepted = async () =>
          (await privacy.currentConsents(user)).map((consent) => [
            consent.type,
            consent.version,
            consent.documentId,
          ]);
        const ids = (type: "terms" | "privacy" | "ai") => legalDocument(type).id;
        expect(await accepted()).toEqual([
          ["ai", 1, ids("ai")],
          ["privacy", 1, ids("privacy")],
          ["terms", 1, ids("terms")],
        ]);
        expect(await privacy.missingRequired(user, "es")).toBe(true);
        // La versión anterior ya no se puede aceptar.
        expect(await privacy.accept(user, ids("privacy"))).toBeNull();
        for (const document of legalDocuments)
          if (document.version === 2) await privacy.accept(user, document.id);
        expect(await privacy.missingRequired(user, "es")).toBe(false);
        expect((await accepted()).map(([type, version]) => [type, version])).toEqual([
          ["ai", 2],
          ["privacy", 2],
          ["terms", 1],
        ]);
      });
    }),
  TIMEOUT_MS,
);

test(
  "las decisiones que escribe la aplicación respetan la forma de las columnas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db);
      await withApplicationPool(db, async (pool) => {
        const privacy = createPrivacyRepository(pool);
        const user = consentUser(5);
        expect(await privacy.accept(user, "d0000000-0000-4000-8000-000000000001")).toBeNull();
        expect((await privacy.revokeAi(user))?.decision).toBeUndefined();
        const current = (type: string) =>
          legalDocuments.find((document) => document.type === type)?.id as string;
        const first = await privacy.accept(user, current("ai"));
        expect(first).toMatchObject({ documentId: current("ai"), decision: "accepted" });
        expect(await privacy.accept(user, current("ai"))).toEqual(first);
        for (const assignment of [
          "terminos_version = 1",
          "privacidad_aceptada_en = now()",
          "consentimiento_ia_decision = 'other'",
          "consentimiento_ia_decision = null",
          "terminos_version = 0, terminos_aceptados_en = now()",
        ])
          expect({
            assignment,
            code: await pool
              .query(`update autenticacion.usuarios set ${assignment} where id = $1`, [user])
              .then(
                () => "accepted",
                (error: { code?: string }) => error.code,
              ),
          }).toEqual({ assignment, code: "23514" });
      });
    }),
  TIMEOUT_MS,
);

const DROP_IDEMPOTENCY = "0081_quitar_claves_idempotencia.sql";
const REFUSAL_0081 =
  "0081 refused: dominio.claves_idempotencia has live or recent keys; stop the previous API and retry";

/** Una clave como la que escribía la API anterior, con la antigüedad y el estado indicados. */
function insertKey(
  client: Client,
  options: { created: string; expires: string; leasedUntil?: string },
) {
  return client.query(
    `insert into dominio.claves_idempotencia
       (usuario_id, clave, metodo, ruta, hash_peticion, estado_respuesta, cuerpo_respuesta,
        propietario_arrendamiento, arrendado_hasta, creada_en, expira_en)
     values ($1, gen_random_uuid(), 'POST', '/v1/activities', repeat('a', 64),
       case when $4::text is null then 201 end,
       case when $4::text is null then '{}'::jsonb end,
       case when $4::text is not null then gen_random_uuid() end,
       now() + $4::interval, now() + $2::interval, now() + $3::interval)`,
    [SEEDED_USER, options.created, options.expires, options.leasedUntil ?? null],
  );
}

const LIVE_KEYS = {
  "una respuesta recién guardada": { created: "-1 minute", expires: "23 hours" },
  "una petición en curso": { created: "-1 hour", expires: "23 hours", leasedUntil: "1 minute" },
};

for (const [name, key] of Object.entries(LIVE_KEYS))
  test(
    `0081 se niega ante ${name} y no cambia nada`,
    () =>
      withSeededBaseline(async (db) => {
        await migrate(db, LEGAL_IN_CODE);
        await insertKey(db, key);
        const before = await snapshot(db);
        await expect(migrate(db, DROP_IDEMPOTENCY)).rejects.toThrow(REFUSAL_0081);
        expect(await snapshot(db)).toEqual(before);
        expect((await readAppliedMigrations(db)).has(DROP_IDEMPOTENCY)).toBe(false);
      }),
    TIMEOUT_MS,
  );

test(
  "0081 retira las claves vencidas, antiguas o abandonadas",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, LEGAL_IN_CODE);
      await insertKey(db, { created: "-1 minute", expires: "-1 second" });
      await insertKey(db, { created: "-6 minutes", expires: "23 hours" });
      await insertKey(db, { created: "-1 hour", expires: "23 hours", leasedUntil: "-1 second" });
      const routines = await databaseRoutines(db);
      await migrate(db, DROP_IDEMPOTENCY);
      expect((await columnsByTable(db)).has("dominio.claves_idempotencia")).toBe(false);
      expect((await columnsByTable(db)).size).toBe(21);
      expect(await databaseRoutines(db)).toEqual(routines);
    }),
  TIMEOUT_MS,
);

test(
  "0081 espera a quien esté guardando una clave y se niega al verla",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, LEGAL_IN_CODE);
      const outcome = await migrateDuringWrite(db, DROP_IDEMPOTENCY, (writer) =>
        insertKey(writer, { created: "0 seconds", expires: "24 hours" }),
      );
      expect(outcome).toBe(REFUSAL_0081);
      expect((await columnsByTable(db)).has("dominio.claves_idempotencia")).toBe(true);
    }),
  TIMEOUT_MS,
);

test(
  "la reversión de 0081 recupera la tabla vacía con sus índices y permisos, y vuelve a aplicarse",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, LEGAL_IN_CODE);
      const state = async () => ({
        structure: await tableStructure(db, "dominio.claves_idempotencia"),
        privileges: (
          await db.query(
            `select grantee, privilege_type from information_schema.role_table_grants
             where table_schema = 'dominio' and table_name = 'claves_idempotencia'
             order by 1, 2`,
          )
        ).rows,
      });
      const original = await state();
      await migrate(db, DROP_IDEMPOTENCY);
      await db.query(rollbackSql(DROP_IDEMPOTENCY));
      expect(await state()).toEqual(original);
      expect(
        (await db.query("select count(*)::integer as count from dominio.claves_idempotencia")).rows,
      ).toEqual([{ count: 0 }]);
      expect((await readAppliedMigrations(db)).has(DROP_IDEMPOTENCY)).toBe(false);
      await migrate(db, DROP_IDEMPOTENCY);
      expect((await columnsByTable(db)).size).toBe(21);
    }),
  TIMEOUT_MS,
);

const DROP_SECOND_FACTOR = "0082_quitar_segundo_factor.sql";

test(
  "0082 retira el segundo factor y su reversión recupera tabla, columnas y disparador",
  () =>
    withSeededBaseline(async (db) => {
      await migrate(db, DROP_IDEMPOTENCY);
      const columns = async () =>
        [...((await columnsByTable(db)).get("autenticacion.usuarios") ?? [])].sort();
      const state = async () => ({
        factors: await tableStructure(db, "autenticacion.segundos_factores"),
        users: await columns(),
        routines: await databaseRoutines(db),
      });
      const original = await state();
      await migrate(db, DROP_SECOND_FACTOR);
      expect((await columnsByTable(db)).has("autenticacion.segundos_factores")).toBe(false);
      expect((await columnsByTable(db)).size).toBe(20);
      expect(await columns()).toEqual(
        original.users.filter((column) => !column.startsWith("segundo_factor_")),
      );
      expect(
        (await databaseRoutines(db)).filter((name) => name.includes("segundo_factor")),
      ).toEqual([]);
      await db.query(rollbackSql(DROP_SECOND_FACTOR));
      expect(await state()).toEqual(original);
      expect((await readAppliedMigrations(db)).has(DROP_SECOND_FACTOR)).toBe(false);
      await migrate(db, DROP_SECOND_FACTOR);
      expect((await columnsByTable(db)).size).toBe(20);
    }),
  TIMEOUT_MS,
);
