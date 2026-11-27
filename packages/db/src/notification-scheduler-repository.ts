import { currentTracePropagation, withTraceSpan } from "@notesia/observability";
import type { Pool, PoolClient } from "pg";

type Candidate = {
  userId: string;
  activityId: string | null;
  planId: string | null;
  blockId: string | null;
  referenceAt: Date | null;
};

export function isQuietAt(now: Date, timeZone: string, start: number, end: number) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  const localMinute = hour * 60 + minute;
  return start < end
    ? localMinute >= start && localMinute < end
    : localMinute >= start || localMinute < end;
}

const candidateColumns = `a.usuario_id AS "userId", a.id AS "activityId"`;

async function insertNotice(
  connection: Pool | PoolClient,
  type: "deadline_reminder" | "block_reminder" | "risk_alert",
  row: Candidate,
  now: Date,
) {
  return withTraceSpan(
    { name: "db.push.enqueue", component: "database", target: "postgresql" },
    async () => {
      const trace = currentTracePropagation();
      const eligibleSource =
        type === "deadline_reminder"
          ? `SELECT a.usuario_id FROM dominio.actividades a
         JOIN dominio.preferencias_avisos notice ON notice.usuario_id = a.usuario_id
         WHERE a.usuario_id = $2 AND a.id = $5 AND a.fecha_limite = $7
           AND a.fecha_limite > $8::timestamptz
           AND a.fecha_limite <= $8::timestamptz +
             notice.anticipacion_plazo_minutos * interval '1 minute'
           AND a.estado NOT IN ('completed','cancelled')
           AND a.eliminado_en IS NULL AND a.archivado_en IS NULL
         FOR SHARE OF a`
          : type === "block_reminder"
            ? `SELECT b.usuario_id FROM dominio.bloques_plan b
           JOIN dominio.planes p ON p.usuario_id = b.usuario_id AND p.id = b.plan_id
           JOIN dominio.actividades a ON a.usuario_id = b.usuario_id AND a.id = b.actividad_id
           JOIN dominio.preferencias_avisos notice ON notice.usuario_id = b.usuario_id
           WHERE b.usuario_id = $2 AND b.id = $6 AND p.id = $4
             AND a.id = $5 AND b.inicia_en = $7 AND p.estado = 'active'
             AND b.inicia_en > $8::timestamptz
             AND b.inicia_en <= $8::timestamptz +
               notice.anticipacion_bloque_minutos * interval '1 minute'
             AND a.estado NOT IN ('completed','cancelled')
             AND a.eliminado_en IS NULL AND a.archivado_en IS NULL
           FOR SHARE OF a, b, p`
            : "SELECT $2::uuid AS usuario_id";
      const inserted = await connection.query<{ created: number }>(
        `WITH enabled AS (
       SELECT prefs.usuario_id FROM dominio.preferencias_usuario prefs
       JOIN dominio.perfiles_usuario profile ON profile.usuario_id = prefs.usuario_id
       WHERE prefs.usuario_id = $2 AND prefs.notificaciones_habilitadas
       FOR SHARE OF prefs, profile
     ), eligible AS (
       ${eligibleSource}
     ), created AS (
       INSERT INTO dominio.notificaciones
         (id, usuario_id, tipo, plan_id, actividad_id, bloque_id, referencia_en, creada_en)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8 FROM enabled JOIN eligible USING (usuario_id)
       ON CONFLICT DO NOTHING
       RETURNING id, usuario_id
     ), queued AS (
       INSERT INTO dominio.envios_push
         (id, usuario_id, dispositivo_id, notificacion_id, traza_id, span_origen_id)
       SELECT gen_random_uuid(), d.usuario_id, d.id, created.id, $9, $10
       FROM created JOIN dominio.dispositivos_push d
         ON d.usuario_id = created.usuario_id
       JOIN dominio.preferencias_usuario prefs ON prefs.usuario_id = d.usuario_id
       WHERE prefs.push_habilitado AND d.actualizado_en >= now() - interval '30 days'
       ON CONFLICT (notificacion_id, dispositivo_id) DO NOTHING
       RETURNING id
     ) SELECT (SELECT count(*)::integer FROM created) AS created,
       (SELECT count(*)::integer FROM queued) AS queued`,
        [
          crypto.randomUUID(),
          row.userId,
          type,
          row.planId,
          row.activityId,
          row.blockId,
          row.referenceAt,
          now,
          trace?.traceId ?? null,
          trace?.spanId ?? null,
        ],
      );
      return inserted.rows[0]?.created ?? 0;
    },
  );
}

/**
 * Avisos de riesgo de un plan recién evaluado, dentro de la transacción de quien lo evaluó.
 * Crea uno por cada tarea abierta de `activityIds` (las de riesgo alto) que no tenga otro
 * dentro del enfriamiento, sea del plan que sea. Devuelve cuántos creó y cuándo vence el primer
 * enfriamiento que retuvo uno, para volver a evaluar justo entonces.
 *
 * Quien llama ya bloqueó, en este orden, las preferencias, el perfil, la revisión de
 * planificación y el plan activo: así dos evaluaciones del mismo estudiante no avisan dos veces
 * ni quedan en bloqueo mutuo con quien guarda.
 */
export async function insertRiskAlerts(
  client: PoolClient,
  input: { userId: string; planId: string; activityIds: string[] },
  now: Date,
) {
  const open = await client.query<{ activityId: string; cooldownEndsAt: Date | null }>(
    `SELECT a.id AS "activityId",
       (SELECT max(n.creada_en) FROM dominio.notificaciones n
        WHERE n.usuario_id = a.usuario_id AND n.actividad_id = a.id AND n.tipo = 'risk_alert')
         + notice.enfriamiento_riesgo_minutos * interval '1 minute' AS "cooldownEndsAt"
     FROM dominio.actividades a
     JOIN dominio.preferencias_avisos notice ON notice.usuario_id = a.usuario_id
     WHERE a.usuario_id = $1 AND a.id = ANY($2::uuid[])
       AND a.estado NOT IN ('completed','cancelled')
       AND a.eliminado_en IS NULL AND a.archivado_en IS NULL
     ORDER BY a.id`,
    [input.userId, input.activityIds],
  );
  let created = 0;
  let nextCooldownEndsAt: Date | null = null;
  for (const { activityId, cooldownEndsAt } of open.rows) {
    if (cooldownEndsAt && cooldownEndsAt > now) {
      if (!nextCooldownEndsAt || cooldownEndsAt < nextCooldownEndsAt)
        nextCooldownEndsAt = cooldownEndsAt;
      continue;
    }
    created += await insertNotice(
      client,
      "risk_alert",
      {
        userId: input.userId,
        activityId,
        planId: input.planId,
        blockId: null,
        referenceAt: null,
      },
      now,
    );
  }
  return { created, nextCooldownEndsAt };
}

export function createNotificationSchedulerRepository(pool: Pool) {
  return {
    async processDue(now: Date = new Date(), limit = 50) {
      const deadline = await pool.query<Candidate>(
        `SELECT ${candidateColumns}, NULL::uuid AS "planId", NULL::uuid AS "blockId",
           a.fecha_limite AS "referenceAt"
         FROM dominio.actividades a
         JOIN dominio.perfiles_usuario profile ON profile.usuario_id = a.usuario_id
         JOIN dominio.preferencias_usuario prefs ON prefs.usuario_id = a.usuario_id
         JOIN dominio.preferencias_avisos notice ON notice.usuario_id = a.usuario_id
         WHERE prefs.notificaciones_habilitadas
           AND a.estado NOT IN ('completed','cancelled')
           AND a.eliminado_en IS NULL AND a.archivado_en IS NULL
           AND a.fecha_limite > $1 AND a.fecha_limite <=
             $1::timestamptz + notice.anticipacion_plazo_minutos * interval '1 minute'
           AND NOT EXISTS (SELECT 1 FROM dominio.notificaciones n
             WHERE n.usuario_id = a.usuario_id AND n.tipo = 'deadline_reminder'
               AND n.actividad_id = a.id AND n.referencia_en = a.fecha_limite)
         ORDER BY a.fecha_limite, a.id LIMIT $2`,
        [now, limit],
      );
      const block = await pool.query<Candidate>(
        `SELECT ${candidateColumns}, p.id AS "planId", b.id AS "blockId",
           b.inicia_en AS "referenceAt"
         FROM dominio.bloques_plan b
         JOIN dominio.planes p ON p.id = b.plan_id AND p.usuario_id = b.usuario_id
         JOIN dominio.actividades a ON a.id = b.actividad_id AND a.usuario_id = b.usuario_id
         JOIN dominio.perfiles_usuario profile ON profile.usuario_id = b.usuario_id
         JOIN dominio.preferencias_usuario prefs ON prefs.usuario_id = b.usuario_id
         JOIN dominio.preferencias_avisos notice ON notice.usuario_id = b.usuario_id
         WHERE p.estado = 'active' AND prefs.notificaciones_habilitadas
          
           AND a.estado NOT IN ('completed','cancelled') AND a.eliminado_en IS NULL
           AND a.archivado_en IS NULL
           AND b.inicia_en > $1 AND b.inicia_en <=
             $1::timestamptz + notice.anticipacion_bloque_minutos * interval '1 minute'
           AND NOT EXISTS (SELECT 1 FROM dominio.notificaciones n
             WHERE n.usuario_id = b.usuario_id AND n.tipo = 'block_reminder'
               AND n.bloque_id = b.id AND n.referencia_en = b.inicia_en)
         ORDER BY b.inicia_en, b.id LIMIT $2`,
        [now, limit],
      );
      let created = 0;
      for (const [type, rows] of [
        ["deadline_reminder", deadline.rows],
        ["block_reminder", block.rows],
      ] as const) {
        for (const row of rows) created += await insertNotice(pool, type, row, now);
      }
      return created;
    },
  };
}
export type NotificationSchedulerRepository = ReturnType<
  typeof createNotificationSchedulerRepository
>;
