import { tracePropagation, withTraceSpan } from "@notesia/observability";
import type { Pool } from "pg";
import { isQuietAt } from "./notification-scheduler-repository";
import type { PushTokenCipher } from "./push-crypto";

type DeliveryClaim = {
  id: string;
  userId: string;
  notificationType: string;
  activityId: string | null;
  planId: string | null;
  reportId: string | null;
  activityTitle: string | null;
  referenceAt: Date | null;
  announcementTitle: string | null;
  announcementBody: string | null;
  stale: boolean;
  attempts: number;
  traceId: string | null;
  sourceSpanId: string | null;
};
type DeliveryState = {
  timeZone: string;
  quietStartMinute: number;
  quietEndMinute: number;
  notificationsEnabled: boolean;
  pushNotificationsEnabled: boolean;
};
type Device = { id: string; encryptedToken: Buffer };
/** `removed`: el teléfono ya no existe. `refreshed`: cambió de token mientras respondía. */
type DeviceOutcome = "sent" | "removed" | "refreshed" | "failed";
/** Lo que necesita el envío para escribir el aviso con su contenido real. */
export type PushNotification = {
  id: string;
  type: string;
  activityId: string | null;
  planId: string | null;
  reportId: string | null;
  activityTitle: string | null;
  referenceAt: Date | null;
  timeZone: string;
  announcement: { title: string; body: string } | null;
};
export type PushSender = (
  token: string,
  notification: PushNotification,
) => Promise<"sent" | "unregistered">;

/**
 * Cada aviso pendiente se envía una vez a todos los teléfonos del estudiante y basta un éxito
 * para terminarlo. Si ninguno lo recibe y alguno falla, se reintenta con espera creciente hasta
 * diez veces. El estado del envío vive en la notificación y no toca su versión.
 */
export function createPushDeliveryRepository(pool: Pool, cipher: PushTokenCipher) {
  /** Guarda el resultado solo si el aviso sigue reservado por este mismo intento. */
  const save = (row: DeliveryClaim, changes: string) =>
    pool.query(
      `UPDATE dominio.notificaciones SET envio_arrendado_hasta = NULL, ${changes}
       WHERE id = $1 AND envio_estado = 'sending' AND envio_intentos = $2`,
      [row.id, row.attempts],
    );
  /** Vuelve a la cola sin gastar el intento: no llegó a fallar ningún envío. */
  const postpone = (row: DeliveryClaim, wait: "0 seconds" | "15 minutes") =>
    save(
      row,
      `envio_estado = 'pending', envio_intentos = greatest(0, envio_intentos - 1),
       envio_disponible_en = now() + interval '${wait}'`,
    );
  return {
    async processOne(sender: PushSender, now: Date = new Date()) {
      const claimed = await pool.query<DeliveryClaim>(
        `WITH picked AS (
           SELECT id FROM dominio.notificaciones
           WHERE (envio_estado = 'pending' AND envio_disponible_en <= now())
              OR (envio_estado = 'sending' AND envio_arrendado_hasta < now())
           ORDER BY envio_disponible_en, id FOR UPDATE SKIP LOCKED LIMIT 1
         ), claimed AS (
           UPDATE dominio.notificaciones n SET envio_estado = 'sending',
             envio_intentos = envio_intentos + 1,
             envio_arrendado_hasta = now() + interval '5 minutes'
           FROM picked WHERE n.id = picked.id RETURNING n.*
         )
         SELECT n.id, n.usuario_id AS "userId", n.tipo AS "notificationType",
           n.actividad_id AS "activityId", n.plan_id AS "planId",
           -- El aviso de un reporte muestra el título del reporte.
           coalesce(a.titulo, report.titulo) AS "activityTitle",
           n.reporte_id AS "reportId", n.referencia_en AS "referenceAt",
           announcement.titulo AS "announcementTitle", announcement.cuerpo AS "announcementBody",
           -- Ya no sirve avisar: pasó lo que anunciaba o el aviso es de otro día.
           (n.creada_en < now() - interval '1 day'
             OR (n.tipo IN ('deadline_reminder', 'block_reminder') AND n.referencia_en <= now()))
             AS stale,
           n.envio_intentos AS attempts, n.traza_id AS "traceId",
           n.span_origen_id AS "sourceSpanId"
         FROM claimed n
         LEFT JOIN dominio.actividades a ON a.usuario_id = n.usuario_id AND a.id = n.actividad_id
         LEFT JOIN dominio.reportes report ON report.id = n.reporte_id
         LEFT JOIN dominio.anuncios announcement ON announcement.id = n.anuncio_id`,
      );
      const row = claimed.rows[0];
      if (!row) return { kind: "empty" as const };
      return withTraceSpan(
        {
          name: "worker.push-delivery",
          component: "worker",
          parent: tracePropagation(row.traceId, row.sourceSpanId),
        },
        async () => {
          const current = await pool.query<DeliveryState>(
            `SELECT profile.zona_horaria AS "timeZone",
           prefs.minuto_silencio_inicio AS "quietStartMinute",
           prefs.minuto_silencio_fin AS "quietEndMinute",
           prefs.notificaciones_habilitadas AS "notificationsEnabled",
           prefs.push_habilitado AS "pushNotificationsEnabled"
         FROM dominio.notificaciones n
         JOIN dominio.perfiles_usuario profile ON profile.usuario_id = n.usuario_id
         JOIN dominio.preferencias_usuario prefs ON prefs.usuario_id = n.usuario_id
         WHERE n.id = $1 AND n.usuario_id = $2 AND n.envio_intentos = $3
           AND n.envio_estado = 'sending'`,
            [row.id, row.userId, row.attempts],
          );
          const state = current.rows[0];
          if (!state) return { kind: "empty" as const };
          if (!state.notificationsEnabled || !state.pushNotificationsEnabled || row.stale) {
            await save(row, "envio_estado = 'done'");
            return { kind: "suppressed" as const };
          }
          try {
            if (isQuietAt(now, state.timeZone, state.quietStartMinute, state.quietEndMinute)) {
              await postpone(row, "15 minutes");
              return { kind: "deferred" as const };
            }
            // Los teléfonos de ahora, menos los que ya estaban sin usar al crearse el aviso.
            const devices = await pool.query<Device>(
              `SELECT device.id, device.token_cifrado AS "encryptedToken"
               FROM dominio.dispositivos_push device
               JOIN dominio.notificaciones n ON n.usuario_id = device.usuario_id AND n.id = $2
               WHERE device.usuario_id = $1
                 AND device.actualizado_en >= n.creada_en - interval '30 days'
               ORDER BY device.actualizado_en DESC, device.id`,
              [row.userId, row.id],
            );
            if (!devices.rows.length) {
              await save(row, "envio_estado = 'done'");
              return { kind: "suppressed" as const };
            }
            const message: PushNotification = {
              id: row.id,
              type: row.notificationType,
              activityId: row.activityId,
              planId: row.planId,
              reportId: row.reportId,
              activityTitle: row.activityTitle,
              referenceAt: row.referenceAt,
              timeZone: state.timeZone,
              announcement:
                row.announcementTitle !== null && row.announcementBody !== null
                  ? { title: row.announcementTitle, body: row.announcementBody }
                  : null,
            };
            const outcomes = await Promise.all(
              devices.rows.map(async (device): Promise<DeviceOutcome> => {
                try {
                  const token = cipher.decrypt(row.userId, device.id, device.encryptedToken);
                  if ((await sender(token, message)) === "sent") return "sent";
                  const removed = await pool.query(
                    `DELETE FROM dominio.dispositivos_push
                     WHERE usuario_id = $1 AND id = $2 AND token_cifrado = $3`,
                    [row.userId, device.id, device.encryptedToken],
                  );
                  return removed.rowCount === 1 ? "removed" : "refreshed";
                } catch {
                  return "failed";
                }
              }),
            );
            if (outcomes.includes("sent")) {
              await save(row, "envio_estado = 'done', enviado_en = now()");
              return { kind: "sent" as const };
            }
            if (!outcomes.includes("failed")) {
              if (outcomes.includes("refreshed")) {
                await postpone(row, "0 seconds");
                return { kind: "retry_scheduled" as const };
              }
              await save(row, "envio_estado = 'done'");
              return { kind: "invalidated" as const };
            }
          } catch {
            // Se programa el reintento abajo, como cuando fallan los envíos.
          }
          await save(
            row,
            `envio_estado = CASE WHEN envio_intentos >= 10 THEN 'dead' ELSE 'pending' END,
             envio_disponible_en = now() + least(interval '1 hour',
               power(2, least(envio_intentos, 10)) * interval '5 seconds')`,
          );
          return { kind: "retry_scheduled" as const };
        },
      );
    },
  };
}
export type PushDeliveryRepository = ReturnType<typeof createPushDeliveryRepository>;
