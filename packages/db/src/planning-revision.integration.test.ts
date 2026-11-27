// La revisión de planificación, el perfil y las preferencias de avisos viven en la cuenta y en
// las preferencias: qué la hace avanzar, versiones separadas y orden de los bloqueos.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { createAccountDeletionRepository } from "./account-deletion-repository";
import { createNotificationPreferenceRepository } from "./notification-preference-repository";
import { createNotificationSchedulerRepository } from "./notification-scheduler-repository";
import { createPlanRepository } from "./plan-repository";
import { createPreferenceRepository } from "./preference-repository";
import { createProfileRepository } from "./profile-repository";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for planning revision tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Planning revision tests require local notesia_dev credentials");

const name = `notesia_planning_revision_test_${crypto.randomUUID().replaceAll("-", "")}`;
const url = new URL(local);
url.pathname = `/${name}`;
const admin = new Client({
  host: "127.0.0.1",
  port: Number(local.port || 5432),
  user: "postgres",
  database: "postgres",
});
let seed: Pool;
let runtime: Pool;

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  seed = new Pool({
    host: "127.0.0.1",
    port: Number(local.port || 5432),
    user: "postgres",
    database: name,
  });
  const migrations = join(import.meta.dir, "../migrations");
  for (const file of readdirSync(migrations)
    .filter((item) => /^\d{4}_.+\.sql$/.test(item))
    .sort())
    await seed.query(readFileSync(join(migrations, file), "utf8"));
  runtime = new Pool({ connectionString: url.toString() });
});

afterAll(async () => {
  await runtime?.end();
  await seed?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

async function account() {
  const result = await seed.query<{ id: string }>(
    `INSERT INTO autenticacion.usuarios (nombre, correo, correo_verificado, actualizado_en)
     VALUES ('Sintética', gen_random_uuid() || '@example.test', true, '2026-01-01T00:00:00Z')
     RETURNING id`,
  );
  return result.rows[0]?.id as string;
}

async function activity(userId: string, deadline: Date | null = null) {
  const id = crypto.randomUUID();
  await runtime.query(
    `INSERT INTO dominio.actividades (id, usuario_id, tipo, titulo, fecha_limite)
     VALUES ($1, $2, 'academic_task', 'Tarea sintética', $3)`,
    [id, userId, deadline],
  );
  return id;
}

async function state(userId: string) {
  const result = await seed.query<{
    revision: number;
    account: string;
    profile: number;
    preferences: number;
    notices: number;
  }>(
    `SELECT u.revision_planificacion::int AS revision, u.actualizado_en::text AS account,
       u.perfil_version AS profile, p.version AS preferences, p.avisos_version AS notices
     FROM autenticacion.usuarios u
     JOIN dominio.preferencias_usuario p ON p.usuario_id = u.id WHERE u.id = $1`,
    [userId],
  );
  return result.rows[0] as NonNullable<(typeof result.rows)[0]>;
}

/** Espera a que `work` termine o a que alguna sesión de la base quede esperando un bloqueo. */
async function settledOrBlocked(work: Promise<unknown>) {
  let settled = false;
  void work.finally(() => {
    settled = true;
  });
  for (let attempt = 0; attempt < 500 && !settled; attempt++) {
    const waiting = await seed.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (waiting.rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const outcome = (work: Promise<unknown>) =>
  work.then(
    (value) => String(value),
    (error: Error) => error.message,
  );

test("only the time zone and the study limits move the revision, never the account dates", async () => {
  const userId = await account();
  const profiles = createProfileRepository(runtime);
  const preferences = createPreferenceRepository(runtime);
  const notices = createNotificationPreferenceRepository(runtime);
  const initial = await state(userId);
  const profile = async (changes: { displayName?: string; timeZone?: string; avatar?: string }) => {
    const current = await profiles.get(userId);
    if (!current) throw new Error("Missing profile");
    const saved = await profiles.update(userId, {
      displayName: current.displayName,
      language: "es",
      timeZone: current.timeZone,
      version: current.version,
      ...changes,
    });
    expect(saved?.version).toBe(current.version + 1);
    return state(userId);
  };

  // Otro idioma o avatar, terminar la configuración inicial: ni replanifica ni toca la cuenta.
  expect(await profile({ avatar: "avatar-owl" })).toEqual({ ...initial, profile: 2 });
  await profiles.completeOnboarding(userId);
  expect(await state(userId)).toEqual({ ...initial, profile: 2 });
  // El nombre es el de la cuenta, así que sí cambia su fecha, pero no replanifica.
  const renamed = await profile({ displayName: "Renombrada" });
  expect(renamed).toEqual({ ...initial, profile: 3, account: renamed.account });
  expect(renamed.account).not.toBe(initial.account);
  const moved = await profile({ timeZone: "America/Guayaquil" });
  expect(moved).toEqual({ ...renamed, profile: 4, revision: initial.revision + 1 });

  // Cada guardado tiene su versión: la 1 de las preferencias y la de los avisos siguen valiendo.
  const row = await preferences.get(userId);
  if (!row) throw new Error("Missing preferences");
  const noticeRow = await notices.get(userId);
  if (!noticeRow) throw new Error("Missing notice preferences");
  const quiet = await preferences.update(userId, {
    ...row,
    pushNotificationsEnabled: false,
    quietStartMinute: 60,
    version: 1,
  });
  expect(quiet?.version).toBe(2);
  const cooled = await notices.update(userId, {
    deadlineLeadMinutes: 60,
    blockLeadMinutes: 30,
    riskCooldownMinutes: 120,
    version: 1,
  });
  expect(cooled?.version).toBe(2);
  expect((await preferences.get(userId))?.updatedAt).toEqual(quiet?.updatedAt as Date);
  expect(await state(userId)).toEqual({ ...moved, preferences: 2, notices: 2 });
  expect((await profiles.get(userId))?.version).toBe(4);

  await preferences.update(userId, { ...row, minSessionMinutes: 30, version: 2 });
  await activity(userId);
  expect(await state(userId)).toEqual({
    ...moved,
    preferences: 3,
    notices: 2,
    revision: moved.revision + 2,
  });
});

test("every risk-check trigger on the preferences fires after the revision triggers", async () => {
  // PostgreSQL dispara en orden de nombre: la cuenta se bloquea antes que el plan.
  const triggers = await seed.query<{ name: string; fn: string }>(
    `SELECT t.tgname AS name, p.proname AS fn FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
     WHERE t.tgrelid = 'dominio.preferencias_usuario'::regclass AND NOT t.tgisinternal
     ORDER BY t.tgname COLLATE "C"`,
  );
  expect(triggers.rows.map((row) => row.fn)).toEqual([
    "avanzar_revision_planificacion",
    "avanzar_revision_planificacion",
    "pedir_comprobacion_riesgo",
    "pedir_comprobacion_riesgo",
  ]);
});

test("applying a plan does not wait for whoever only references the account", async () => {
  const userId = await account();
  const plans = createPlanRepository(runtime);
  const draft = await plans.createDraft(userId, {
    id: crypto.randomUUID(),
    algorithmVersion: "synthetic",
    sourceRevision: await plans.getRevision(userId),
    basePlanId: null,
    from: "2099-01-01",
    through: "2099-01-08",
    minSessionMinutes: 25,
    maxSessionMinutes: 90,
    maxDailyMinutes: 240,
    blocks: [],
  });
  const referencing = await runtime.connect();
  try {
    await referencing.query("BEGIN");
    // Lo que toma una clave foránea al insertar algo de la cuenta.
    await referencing.query("SELECT 1 FROM autenticacion.usuarios WHERE id = $1 FOR KEY SHARE", [
      userId,
    ]);
    const applied = await Promise.race([
      plans.apply(userId, draft?.id as string, 1).then((result) => result.kind),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 2000)),
    ]);
    expect(applied).toBe("applied");
  } finally {
    await referencing.query("ROLLBACK");
    referencing.release();
  }
});

test("creating a reminder while its task is being saved does not deadlock", async () => {
  const userId = await account();
  const now = new Date();
  const id = await activity(userId, new Date(now.getTime() + 3_600_000));
  const scheduler = createNotificationSchedulerRepository(runtime);
  const writer = await runtime.connect();
  let scheduled: Promise<string> | undefined;
  let saved = "";
  try {
    await writer.query("BEGIN");
    // Como la aplicación: bloquea la tarea y al guardarla su trigger actualiza la cuenta.
    await writer.query("SELECT 1 FROM dominio.actividades WHERE id = $1 FOR UPDATE", [id]);
    scheduled = outcome(scheduler.processDue(now));
    await settledOrBlocked(scheduled);
    saved = await outcome(
      writer.query("UPDATE dominio.actividades SET titulo = 'Cambiada' WHERE id = $1", [id]),
    );
    await writer.query("COMMIT");
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
  }
  expect(saved).not.toContain("deadlock");
  expect(await scheduled).toBe("1");
});

test("account deletion leaves an in-flight write alone and deletes the account afterwards", async () => {
  const userId = await account();
  const id = await activity(userId);
  const deletions = createAccountDeletionRepository(
    runtime,
    { graceDays: 1, auditRetentionDays: 30, auditKey: Buffer.alloc(32, 3) },
    "synthetic-auth-secret",
  );
  await deletions.request(userId, new Date(Date.now() - 2 * 86_400_000));
  const writer = await runtime.connect();
  let deletion: Promise<string> | undefined;
  let saved = "";
  try {
    await writer.query("BEGIN");
    // Una petición reintentable guarda primero su clave, que referencia la cuenta, y después
    // la tarea, que actualiza la cuenta para avanzar la revisión.
    await writer.query("SELECT 1 FROM autenticacion.usuarios WHERE id = $1 FOR KEY SHARE", [
      userId,
    ]);
    deletion = outcome(deletions.processDue());
    await settledOrBlocked(deletion);
    saved = await outcome(
      writer.query("UPDATE dominio.actividades SET titulo = 'En curso' WHERE id = $1", [id]),
    );
    await writer.query("COMMIT");
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
  }
  expect(saved).not.toContain("deadlock");
  expect(await deletion).toBe("empty");
  expect(await deletions.processDue()).toBe("completed");
  const left = await seed.query("SELECT 1 FROM autenticacion.usuarios WHERE id = $1", [userId]);
  expect(left.rowCount).toBe(0);
});
