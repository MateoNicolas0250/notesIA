import type { Pool } from "pg";
import { wantsPushSql } from "./push-device-repository";

export type ReportType = "bug" | "suggestion" | "account" | "other";
export type ReportStatus = "new" | "in_review" | "resolved" | "closed";
export type ReportContext = {
  platform: string | null;
  osVersion: string | null;
  appVersion: string | null;
};
export type ReportRow = {
  id: string;
  userId: string;
  type: ReportType;
  title: string;
  description: string;
  context: ReportContext;
  status: ReportStatus;
  assigneeId: string | null;
  reply: string | null;
  repliedAt: Date | null;
  closedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};
export type AdminReportRow = ReportRow & {
  userEmail: string;
  userName: string;
  assigneeEmail: string | null;
  cursorCreatedAt: string;
};

const columns = `r.id, r.usuario_id AS "userId", r.tipo AS type, r.titulo AS title,
  r.descripcion AS description, r.contexto AS context, r.estado AS status,
  r.asignado_a AS "assigneeId", r.respuesta AS reply, r.respondido_en AS "repliedAt",
  r.cerrado_en AS "closedAt", r.version, r.creado_en AS "createdAt",
  r.actualizado_en AS "updatedAt"`;
const adminColumns = `${columns}, u.correo AS "userEmail", u.nombre AS "userName",
  assignee.correo AS "assigneeEmail",
  to_char(r.creado_en AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorCreatedAt"`;
/** Fecha de una entrada del historial: UTC con microsegundos, como la exige la base. */
const historyTime = `to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const adminJoins = `FROM dominio.reportes r
  JOIN autenticacion.usuarios u ON u.id = r.usuario_id
  LEFT JOIN autenticacion.usuarios assignee ON assignee.id = r.asignado_a`;

export function createReportRepository(pool: Pool) {
  return {
    /** Crea el reporte; repetir la solicitud con el mismo id devuelve el mismo reporte. */
    async create(
      userId: string,
      input: {
        id: string;
        type: ReportType;
        title: string;
        description: string;
        context: ReportContext;
      },
    ) {
      await pool.query(
        `INSERT INTO dominio.reportes
           (id, usuario_id, tipo, titulo, descripcion, contexto, historial)
         VALUES ($1,$2,$3,$4,$5,$6, jsonb_build_array(jsonb_build_object(
           'id', $7::uuid, 'action', 'created', 'actorId', $2::uuid, 'detail', '{}'::jsonb,
           'recordedAt', ${historyTime})))
         ON CONFLICT (id) DO NOTHING`,
        [
          input.id,
          userId,
          input.type,
          input.title,
          input.description,
          input.context,
          crypto.randomUUID(),
        ],
      );
      const row = await pool.query<ReportRow>(
        `SELECT ${columns} FROM dominio.reportes r WHERE r.id = $1 AND r.usuario_id = $2`,
        [input.id, userId],
      );
      return row.rows[0] ?? null;
    },
    async listMine(userId: string) {
      const result = await pool.query<ReportRow>(
        `SELECT ${columns} FROM dominio.reportes r WHERE r.usuario_id = $1
         ORDER BY r.creado_en DESC LIMIT 100`,
        [userId],
      );
      return result.rows;
    },
    async adminList(status: ReportStatus | null, cursor: { createdAt: string; id: string } | null) {
      const result = await pool.query<AdminReportRow>(
        `SELECT ${adminColumns} ${adminJoins}
         WHERE ($1::text IS NULL OR r.estado = $1)
           AND ($2::timestamptz IS NULL OR (r.creado_en, r.id) < ($2, $3::uuid))
         ORDER BY r.creado_en DESC, r.id DESC LIMIT 21`,
        [status, cursor?.createdAt ?? null, cursor?.id ?? null],
      );
      return result.rows;
    },
    async adminGet(id: string) {
      const report = await pool.query<AdminReportRow>(
        `SELECT ${adminColumns} ${adminJoins} WHERE r.id = $1`,
        [id],
      );
      const row = report.rows[0];
      if (!row) return null;
      const history = await pool.query<{
        action: "created" | "assigned" | "status_changed" | "replied";
        actorEmail: string | null;
        detail: Record<string, unknown>;
        recordedAt: Date;
      }>(
        `SELECT h.entry ->> 'action' AS action, actor.correo AS "actorEmail",
           h.entry -> 'detail' AS detail,
           (h.entry ->> 'recordedAt')::timestamptz AS "recordedAt"
         FROM dominio.reportes r
         CROSS JOIN LATERAL jsonb_array_elements(r.historial) WITH ORDINALITY AS h(entry, place)
         LEFT JOIN autenticacion.usuarios actor ON actor.id = (h.entry ->> 'actorId')::uuid
         WHERE r.id = $1 ORDER BY h.place`,
        [id],
      );
      return { ...row, history: history.rows };
    },
    /**
     * Soporte asigna, cambia el estado o responde. Si responde o lo da por
     * resuelto o cerrado, el estudiante recibe un aviso (y push si lo tiene).
     */
    async adminUpdate(
      actorId: string,
      id: string,
      change: { version: number; status?: ReportStatus; assignToMe?: boolean; reply?: string },
    ) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // La cuenta de quien actúa antes que el reporte, el mismo orden que al borrarla: el
        // historial la necesita y en el orden contrario se interbloquearían.
        await client.query("SELECT 1 FROM autenticacion.usuarios WHERE id = $1 FOR KEY SHARE", [
          actorId,
        ]);
        const found = await client.query<{
          userId: string;
          status: ReportStatus;
          version: number;
          assigneeId: string | null;
        }>(
          `SELECT usuario_id AS "userId", estado AS status, version,
             asignado_a AS "assigneeId"
           FROM dominio.reportes WHERE id = $1 FOR UPDATE`,
          [id],
        );
        const current = found.rows[0];
        if (!current) {
          await client.query("ROLLBACK");
          return { kind: "not_found" as const };
        }
        if (current.version !== change.version) {
          await client.query("ROLLBACK");
          return { kind: "version_conflict" as const };
        }
        // Asignarse o responder un reporte nuevo lo pasa a "en revisión".
        const status =
          change.status ??
          (current.status === "new" && (change.assignToMe || change.reply)
            ? "in_review"
            : current.status);
        const assignee = change.assignToMe ? actorId : current.assigneeId;
        const history: Array<{ id: string; action: string; detail: Record<string, unknown> }> = [];
        const record = (action: string, detail: Record<string, unknown>) =>
          history.push({ id: crypto.randomUUID(), action, detail });
        if (assignee !== current.assigneeId) record("assigned", {});
        if (status !== current.status)
          record("status_changed", { from: current.status, to: status });
        if (change.reply) record("replied", { reply: change.reply });
        // Las entradas nuevas se agregan al final: la base no admite reescribir las anteriores.
        // La fila sigue bloqueada, así que dos personas a la vez no se pisan el historial.
        await client.query(
          `UPDATE dominio.reportes SET estado = $2, asignado_a = $3,
             respuesta = coalesce($4, respuesta),
             respondido_en = CASE WHEN $4::text IS NULL THEN respondido_en ELSE now() END,
             cerrado_en = CASE WHEN $2 IN ('resolved','closed')
               THEN coalesce(cerrado_en, now()) ELSE NULL END,
             historial = historial || coalesce((
               SELECT jsonb_agg(step.entry || jsonb_build_object(
                 'actorId', $6::uuid, 'recordedAt', ${historyTime}) ORDER BY step.place)
               FROM jsonb_array_elements($5::jsonb) WITH ORDINALITY AS step(entry, place)
             ), '[]'::jsonb),
             version = version + 1, actualizado_en = now()
           WHERE id = $1`,
          [id, status, assignee, change.reply ?? null, JSON.stringify(history), actorId],
        );
        const notify =
          Boolean(change.reply) ||
          (status !== current.status && (status === "resolved" || status === "closed"));
        if (notify)
          await client.query(
            `INSERT INTO dominio.notificaciones
               (id, usuario_id, tipo, reporte_id, creada_en, envio_estado, envio_disponible_en)
             SELECT gen_random_uuid(), $1, 'report_updated', $2, now(),
               CASE WHEN push THEN 'pending' END, CASE WHEN push THEN now() END
             FROM (
               SELECT ${wantsPushSql("prefs")} AS push FROM dominio.preferencias_usuario prefs
               WHERE prefs.usuario_id = $1 AND prefs.notificaciones_habilitadas
             ) recipient`,
            [current.userId, id],
          );
        await client.query("COMMIT");
        return { kind: "updated" as const };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

export type ReportRepository = ReturnType<typeof createReportRepository>;
