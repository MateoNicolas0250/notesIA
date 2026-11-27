import { afterAll, expect, test } from "bun:test";
import {
  createNotificationPreferenceRepository,
  createNotificationSchedulerRepository,
  createPreferenceRepository,
} from "@notesia/db";
import { shiftLocalDate } from "@notesia/domain";
import { Pool, type PoolClient } from "pg";
import { createRiskReassessment } from "./risk-reassessment";

const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) throw new Error("DATABASE_URL is required for risk integration tests");
const target = new URL(sourceUrl);
if (
  !["127.0.0.1", "localhost", "::1"].includes(target.hostname) ||
  target.pathname !== "/notesia_dev"
)
  throw new Error("Risk integration tests only run against local notesia_dev");

const pool = new Pool({ connectionString: sourceUrl });
const assessor = createRiskReassessment(pool);
const scheduler = createNotificationSchedulerRepository(pool);
const preferences = createPreferenceRepository(pool);
const noticePreferences = createNotificationPreferenceRepository(pool);
const users: string[] = [];

/** Un lunes al menos dos semanas por delante: ninguna fecha de la prueba caduca. */
const monday = (() => {
  let day = shiftLocalDate(new Date().toISOString().slice(0, 10), 14);
  while (new Date(`${day}T00:00:00Z`).getUTCDay() !== 1) day = shiftLocalDate(day, 1);
  return day;
})();
const at = (time: string, days = 0) => new Date(`${shiftLocalDate(monday, days)}T${time}Z`);

afterAll(async () => {
  await pool.query("DELETE FROM autenticacion.usuarios WHERE id = ANY($1::uuid[])", [users]);
  await pool.end();
});

/**
 * Estudiante en UTC con una hora de estudio el lunes (09:00–10:00), un informe de 120 min que
 * vence el lunes a las 12:00 (riesgo alto) y un plan activo de lunes a martes sin comprobar.
 */
async function createStudent() {
  const userId = crypto.randomUUID();
  const activityId = crypto.randomUUID();
  const planId = crypto.randomUUID();
  users.push(userId);
  await pool.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Prueba de riesgo', $2, false)`,
    [userId, `risk-worker-${userId}@example.test`],
  );
  await pool.query("UPDATE autenticacion.usuarios SET zona_horaria = 'Etc/UTC' WHERE id = $1", [
    userId,
  ]);
  await pool.query(
    `INSERT INTO dominio.reglas_disponibilidad
     (id, usuario_id, dia_semana, minuto_inicio, minuto_fin)
     VALUES ($1,$2,1,540,600)`,
    [crypto.randomUUID(), userId],
  );
  await pool.query(
    `INSERT INTO dominio.actividades
     (id, usuario_id, tipo, titulo, prioridad, fecha_limite, minutos_estimados)
     VALUES ($1,$2,'academic_task','Informe','high',$3,120)`,
    [activityId, userId, at("12:00:00")],
  );
  const revision = await pool.query<{ revision: string }>(
    "SELECT revision_planificacion::text AS revision FROM autenticacion.usuarios WHERE id = $1",
    [userId],
  );
  await pool.query(
    `INSERT INTO dominio.planes
     (id, usuario_id, estado, version_algoritmo, revision_origen,
      fecha_desde, fecha_hasta, sesion_minima, sesion_maxima, maximo_diario)
     VALUES ($1,$2,'active','deterministic-v3',$3,$4,$5,25,90,240)`,
    [planId, userId, revision.rows[0]?.revision, monday, shiftLocalDate(monday, 1)],
  );
  return { userId, activityId, planId };
}

async function riskAlerts(userId: string) {
  const result = await pool.query<{ activityId: string; planId: string; createdAt: Date }>(
    `SELECT actividad_id AS "activityId", plan_id AS "planId", creada_en AS "createdAt"
     FROM dominio.notificaciones WHERE usuario_id = $1 AND tipo = 'risk_alert'
     ORDER BY creada_en, id`,
    [userId],
  );
  return result.rows;
}

async function nextCheckAt(planId: string) {
  const result = await pool.query<{ checkAt: Date | null }>(
    `SELECT riesgo_comprobar_en AS "checkAt" FROM dominio.planes WHERE id = $1`,
    [planId],
  );
  return result.rows[0]?.checkAt?.toISOString() ?? null;
}

/** Todo lo que el plan guarda aparte de su última comprobación de riesgo. */
async function planHistory(userId: string) {
  const plans = await pool.query(
    `SELECT to_jsonb(p) - array['riesgo_revision_comprobada', 'riesgo_comprobar_en'] AS row
     FROM dominio.planes p WHERE usuario_id = $1 ORDER BY id`,
    [userId],
  );
  const blocks = await pool.query(
    "SELECT to_jsonb(b) AS row FROM dominio.bloques_plan b WHERE usuario_id = $1 ORDER BY id",
    [userId],
  );
  return { plans: plans.rows, blocks: blocks.rows };
}

const setProgress = (userId: string, activityId: string, percent: number, state: string) =>
  pool.query(
    `UPDATE dominio.actividades SET porcentaje_progreso = $3, estado = $4
     WHERE usuario_id = $1 AND id = $2`,
    [userId, activityId, percent, state],
  );

async function currentPreferences(userId: string) {
  const row = await preferences.get(userId);
  if (!row) throw new Error("Missing preferences");
  const {
    minSessionMinutes,
    maxSessionMinutes,
    maxDailyMinutes,
    notificationsEnabled,
    quietStartMinute,
    quietEndMinute,
    version,
  } = row;
  return {
    minSessionMinutes,
    maxSessionMinutes,
    maxDailyMinutes,
    notificationsEnabled,
    quietStartMinute,
    quietEndMinute,
    version,
  };
}

const changePreferences = async (
  userId: string,
  changes: { notificationsEnabled?: boolean; quietStartMinute?: number },
) => {
  const saved = await preferences.update(userId, {
    ...(await currentPreferences(userId)),
    ...changes,
  });
  if (!saved) throw new Error("Preferences were not saved");
};

const changeCooldown = async (userId: string, riskCooldownMinutes: number) => {
  const row = await noticePreferences.get(userId);
  if (!row) throw new Error("Missing notification preferences");
  const saved = await noticePreferences.update(userId, {
    deadlineLeadMinutes: row.deadlineLeadMinutes,
    blockLeadMinutes: row.blockLeadMinutes,
    riskCooldownMinutes,
    version: row.version,
  });
  if (!saved) throw new Error("Notification preferences were not saved");
};

test("worker recalculates risk after source changes without rewriting plan history", async () => {
  const { userId, activityId, planId } = await createStudent();
  await pool.query(
    `INSERT INTO dominio.dispositivos_push (id, usuario_id, plataforma, token_cifrado)
     VALUES ($1,$2,'android',$3)`,
    [crypto.randomUUID(), userId, Buffer.from(userId)],
  );
  const history = await planHistory(userId);

  const firstAt = at("08:00:00");
  // El planificador de avisos ya no evalúa el riesgo: solo lo hace quien lo calcula.
  await scheduler.processDue(firstAt);
  expect(await riskAlerts(userId)).toEqual([]);
  expect(await assessor.processOne(firstAt, userId)).toMatchObject({
    kind: "assessed",
    alerts: 1,
    risk: [{ activityId, level: "high", remainingMinutes: 120 }],
  });
  expect(await riskAlerts(userId)).toEqual([{ activityId, planId, createdAt: firstAt }]);
  const pushes = await pool.query(
    `SELECT envio_estado AS state FROM dominio.notificaciones
     WHERE usuario_id = $1 AND tipo = 'risk_alert'`,
    [userId],
  );
  expect(pushes.rows).toEqual([{ state: "pending" }]);
  expect(await assessor.processOne(firstAt, userId)).toEqual({ kind: "empty" });
  await scheduler.processDue(firstAt);
  expect(await riskAlerts(userId)).toHaveLength(1);

  await setProgress(userId, activityId, 50, "in_progress");
  const secondAt = at("08:01:00");
  expect(await assessor.processOne(secondAt, userId)).toMatchObject({
    kind: "assessed",
    alerts: 0,
    risk: [{ activityId, level: "medium", remainingMinutes: 60 }],
  });
  expect(await riskAlerts(userId)).toHaveLength(1);

  await setProgress(userId, activityId, 0, "backlog");
  const thirdAt = at("08:02:00");
  // Vuelve a subir dentro del enfriamiento: no se adelanta un segundo aviso.
  expect(await assessor.processOne(thirdAt, userId)).toMatchObject({
    kind: "assessed",
    alerts: 0,
    risk: [{ activityId, level: "high", remainingMinutes: 120 }],
  });
  expect(await nextCheckAt(planId)).toBe(at("08:17:00").toISOString());
  expect(await riskAlerts(userId)).toHaveLength(1);

  // Con un enfriamiento más corto, la próxima comprobación es justo cuando vence.
  await changeCooldown(userId, 60);
  expect(await assessor.processOne(thirdAt, userId)).toMatchObject({ alerts: 0 });
  expect(await assessor.processOne(at("08:50:00"), userId)).toMatchObject({ alerts: 0 });
  expect(await nextCheckAt(planId)).toBe(at("09:00:00").toISOString());
  expect(await assessor.processOne(at("08:59:59.999"), userId)).toEqual({ kind: "empty" });
  expect(await assessor.processOne(at("09:00:00"), userId)).toMatchObject({ alerts: 1 });
  expect((await riskAlerts(userId)).map((alert) => alert.createdAt)).toEqual([
    firstAt,
    at("09:00:00"),
  ]);
  expect(await nextCheckAt(planId)).toBe(at("09:15:00").toISOString());
  expect(await planHistory(userId)).toEqual(history);

  const completedAt = at("09:01:00");
  await pool.query(
    `UPDATE dominio.actividades SET porcentaje_progreso = 100, estado = 'completed',
       completado_en = $3 WHERE usuario_id = $1 AND id = $2`,
    [userId, activityId, completedAt],
  );
  expect(await assessor.processOne(completedAt, userId)).toEqual({
    kind: "assessed",
    alerts: 0,
    risk: [],
  });
  await scheduler.processDue(completedAt);
  expect(await riskAlerts(userId)).toHaveLength(2);
  expect(await planHistory(userId)).toEqual(history);
});

test("un plan nuevo dentro del enfriamiento no repite el aviso de riesgo", async () => {
  const { userId, activityId, planId } = await createStudent();
  const firstAt = at("08:00:00");
  expect(await assessor.processOne(firstAt, userId)).toMatchObject({ alerts: 1 });
  await changeCooldown(userId, 60);
  // Replanificar sustituye el plan activo: el enfriamiento es de la tarea, no del plan.
  const nextPlanId = crypto.randomUUID();
  await pool.query("UPDATE dominio.planes SET estado = 'superseded' WHERE id = $1", [planId]);
  await pool.query(
    `INSERT INTO dominio.planes
       (id, usuario_id, estado, version_algoritmo, revision_origen, fecha_desde, fecha_hasta,
        sesion_minima, sesion_maxima, maximo_diario)
     SELECT $1, usuario_id, 'active', version_algoritmo, revision_origen, fecha_desde,
       fecha_hasta, sesion_minima, sesion_maxima, maximo_diario
     FROM dominio.planes WHERE id = $2`,
    [nextPlanId, planId],
  );
  expect(await assessor.processOne(at("08:01:00"), userId)).toMatchObject({
    kind: "assessed",
    alerts: 0,
    risk: [{ activityId, level: "high" }],
  });
  expect(await nextCheckAt(nextPlanId)).toBe(at("08:16:00").toISOString());
  expect(await riskAlerts(userId)).toEqual([{ activityId, planId, createdAt: firstAt }]);
  expect(await assessor.processOne(at("09:00:00"), userId)).toMatchObject({ alerts: 1 });
  expect((await riskAlerts(userId)).map((alert) => alert.planId)).toEqual([planId, nextPlanId]);
});

/** Espera a que `count` consultas de esta base queden detenidas por un bloqueo. */
async function waitForBlocked(observer: PoolClient, count: number) {
  for (let attempt = 0; attempt < 500; attempt++) {
    const waiting = await observer.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((waiting.rows[0]?.count ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The reassessment never waited for a lock");
}

test("dos comprobaciones a la vez del mismo plan avisan una sola vez", async () => {
  const { userId, planId } = await createStudent();
  const blocker = await pool.connect();
  let results: Array<Promise<unknown>> = [];
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT 1 FROM dominio.planes WHERE id = $1 FOR UPDATE", [planId]);
    const now = at("08:00:00");
    results = [assessor.processOne(now, userId), assessor.processOne(now, userId)];
    // Las dos eligieron el mismo plan y esperan su fila.
    await waitForBlocked(blocker, 2);
    await blocker.query("COMMIT");
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  const outcomes = (await Promise.all(results)) as Array<{ kind: string }>;
  expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(["assessed", "skipped"]);
  expect(await riskAlerts(userId)).toHaveLength(1);
});

test("la comprobación bloquea las preferencias antes que la revisión, como quien las guarda", async () => {
  const { userId } = await createStudent();
  const writer = await pool.connect();
  let result: Promise<unknown> | undefined;
  try {
    await writer.query("BEGIN");
    await writer.query("SET LOCAL lock_timeout = '3s'");
    // Guardar preferencias toma primero su fila y, desde el disparador, la revisión del plan.
    await writer.query(
      "SELECT 1 FROM dominio.preferencias_usuario WHERE usuario_id = $1 FOR UPDATE",
      [userId],
    );
    result = assessor.processOne(at("08:00:00"), userId).catch((error: Error) => error.message);
    await waitForBlocked(writer, 1);
    await writer.query(
      "UPDATE autenticacion.usuarios SET revision_planificacion = revision_planificacion + 1 WHERE id = $1",
      [userId],
    );
    await writer.query("COMMIT");
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
  }
  expect(await result).toMatchObject({ kind: "assessed", alerts: 1 });
  expect(await riskAlerts(userId)).toHaveLength(1);
});

test("activar los avisos avisa el riesgo en la siguiente vuelta, sin esperar 15 minutos", async () => {
  const { userId, activityId, planId } = await createStudent();
  await changePreferences(userId, { notificationsEnabled: false });
  const now = at("08:00:00");
  expect(await assessor.processOne(now, userId)).toMatchObject({ kind: "assessed", alerts: 0 });
  expect(await riskAlerts(userId)).toEqual([]);
  expect(await assessor.processOne(now, userId)).toEqual({ kind: "empty" });

  await changePreferences(userId, { quietStartMinute: 60 });
  expect(await assessor.processOne(now, userId)).toEqual({ kind: "empty" });

  await changePreferences(userId, { notificationsEnabled: true });
  // Las horas de silencio solo frenan el envío push: el aviso se crea igual.
  expect(await assessor.processOne(now, userId)).toMatchObject({ kind: "assessed", alerts: 1 });
  expect(await riskAlerts(userId)).toEqual([{ activityId, planId, createdAt: now }]);

  // Apagarlos o alargar el enfriamiento no adelanta nada.
  await changeCooldown(userId, 2880);
  await changePreferences(userId, { notificationsEnabled: false });
  expect(await assessor.processOne(now, userId)).toEqual({ kind: "empty" });
});

test("sin una evaluación válida no hay aviso", async () => {
  const { userId, planId } = await createStudent();
  const afterHorizon = at("08:00:00", 1);
  expect(await assessor.processOne(afterHorizon, userId)).toEqual({ kind: "skipped" });
  expect(await assessor.processOne(afterHorizon, userId)).toEqual({ kind: "empty" });
  expect(await nextCheckAt(planId)).toBe(at("08:15:00", 1).toISOString());
  await scheduler.processDue(afterHorizon);
  expect(await riskAlerts(userId)).toEqual([]);
});
