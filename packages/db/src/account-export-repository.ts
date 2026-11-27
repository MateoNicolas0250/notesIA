import type { Pool } from "pg";
import { legalDocumentIdentities } from "../../contracts/src/legal-documents";

type Section = { name: string; sql: string; params?: readonly string[] };

const sections: readonly Section[] = [
  {
    name: "account",
    sql: `SELECT id, correo AS email, suspendido_en AS "suspendedAt",
    creado_en AS "createdAt"
    FROM autenticacion.usuarios WHERE id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "roles",
    sql: `SELECT rol AS role, rol_version AS version, rol_asignado_en AS "assignedAt",
    rol_actualizado_en AS "updatedAt"
    FROM autenticacion.usuarios WHERE id = $1 AND rol IS NOT NULL
    ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "profile",
    sql: `SELECT nombre AS "displayName", idioma AS language,
    zona_horaria AS "timeZone", perfil_version AS version, perfil_creado_en AS "createdAt",
    perfil_actualizado_en AS "updatedAt"
    FROM autenticacion.usuarios WHERE id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "preferences",
    sql: `SELECT sesion_minima AS "minSessionMinutes", sesion_maxima AS "maxSessionMinutes",
    maximo_diario AS "maxDailyMinutes", notificaciones_habilitadas AS "notificationsEnabled",
    push_habilitado AS "pushNotificationsEnabled",
    minuto_silencio_inicio AS "quietStartMinute", minuto_silencio_fin AS "quietEndMinute",
    version, actualizado_en AS "updatedAt" FROM dominio.preferencias_usuario
    WHERE usuario_id = $1 ORDER BY usuario_id LIMIT $2 OFFSET $3`,
  },
  {
    name: "notificationPreferences",
    sql: `SELECT anticipacion_plazo_minutos AS "deadlineLeadMinutes",
    anticipacion_bloque_minutos AS "blockLeadMinutes",
    enfriamiento_riesgo_minutos AS "riskCooldownMinutes",
    avisos_version AS version, avisos_actualizado_en AS "updatedAt"
    FROM dominio.preferencias_usuario
    WHERE usuario_id = $1 ORDER BY usuario_id LIMIT $2 OFFSET $3`,
  },
  {
    name: "activities",
    sql: `SELECT id, tipo AS kind,
    titulo AS title, descripcion AS description, estado AS status, prioridad AS priority,
    inicio_minimo AS "startAfterAt", fecha_limite AS "deadlineAt",
    minutos_estimados AS "estimatedMinutes", porcentaje_progreso AS "progressPercent",
    completado_en AS "completedAt", archivado_en AS "archivedAt",
    eliminado_en AS "deletedAt", version, creado_en AS "createdAt",
    actualizado_en AS "updatedAt" FROM dominio.actividades
    WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "subtasks",
    sql: `SELECT id, actividad_id AS "activityId", titulo AS title,
    minutos_estimados AS "estimatedMinutes", completada AS "isCompleted",
    completado_en AS "completedAt", archivado_en AS "archivedAt", version,
    creado_en AS "createdAt", actualizado_en AS "updatedAt" FROM dominio.subtareas
    WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "calendarEvents",
    sql: `SELECT id, tipo AS kind,
    titulo AS title, descripcion AS description, inicia_en AS "startsAt",
    termina_en AS "endsAt", zona_horaria AS "timeZone", bloqueado AS "isLocked",
    archivado_en AS "archivedAt", version, creado_en AS "createdAt",
    actualizado_en AS "updatedAt" FROM dominio.eventos_calendario
    WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "assistantSessions",
    sql: `SELECT id, estado AS status, mensajes_usuario AS "userMessages",
    contenido AS messages, creado_en AS "createdAt", cerrada_en AS "closedAt"
    FROM dominio.sesiones_asistente WHERE usuario_id = $1 ORDER BY creado_en LIMIT $2 OFFSET $3`,
  },
  {
    name: "reports",
    sql: `SELECT id, tipo AS type, titulo AS title, descripcion AS description,
    estado AS status, respuesta AS reply, respondido_en AS "repliedAt",
    creado_en AS "createdAt", actualizado_en AS "updatedAt"
    FROM dominio.reportes WHERE usuario_id = $1 ORDER BY creado_en LIMIT $2 OFFSET $3`,
  },
  {
    name: "availabilityRules",
    sql: `SELECT id, dia_semana AS weekday,
    minuto_inicio AS "startMinute", minuto_fin AS "endMinute", version,
    archivado_en AS "archivedAt", actualizado_en AS "updatedAt"
    FROM dominio.reglas_disponibilidad WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "plans",
    sql: `SELECT id, estado AS status, version,
    version_algoritmo AS "algorithmVersion", revision_origen AS "sourceRevision",
    plan_base_id AS "basePlanId", fecha_desde AS "from", fecha_hasta AS "through",
    sesion_minima AS "minSessionMinutes", sesion_maxima AS "maxSessionMinutes",
    maximo_diario AS "maxDailyMinutes", creado_en AS "createdAt",
    aplicado_en AS "appliedAt" FROM dominio.planes
    WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "planBlocks",
    sql: `SELECT id, plan_id AS "planId", actividad_id AS "activityId",
    inicia_en AS "startsAt", termina_en AS "endsAt", bloqueado AS "isLocked"
    FROM dominio.bloques_plan WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "notifications",
    sql: `SELECT id, tipo AS type, plan_id AS "planId",
    actividad_id AS "activityId", bloque_id AS "blockId",
    referencia_en AS "referenceAt", leida_en AS "readAt",
    version, creada_en AS "createdAt"
    FROM dominio.notificaciones WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "pushDevices",
    sql: `SELECT id, plataforma AS platform, actualizado_en AS "updatedAt"
    FROM dominio.dispositivos_push WHERE usuario_id = $1
    ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    name: "deletionRequest",
    sql: `SELECT eliminacion_estado AS status, eliminacion_motivo_bloqueo AS "blockedReason",
    eliminacion_solicitada_en AS "requestedAt", eliminacion_ejecutar_en AS "executeAt"
    FROM autenticacion.usuarios WHERE id = $1 AND eliminacion_estado IS NOT NULL
    ORDER BY id LIMIT $2 OFFSET $3`,
  },
  {
    // La última decisión sobre cada documento. El texto que es cada versión está en el código.
    name: "consents",
    sql: `SELECT d.id, d.id AS "documentId", d.type, d.version, d.language, current.decision,
    current."recordedAt" FROM autenticacion.usuarios u
    CROSS JOIN LATERAL (VALUES
      ('terms', u.terminos_version, 'accepted', u.terminos_aceptados_en),
      ('privacy', u.privacidad_version, 'accepted', u.privacidad_aceptada_en),
      ('ai', u.consentimiento_ia_version, u.consentimiento_ia_decision, u.consentimiento_ia_en)
    ) current (type, version, decision, "recordedAt")
    JOIN jsonb_to_recordset($4::jsonb) d(id uuid, type text, version integer, language text)
      ON d.type = current.type AND d.version = current.version
    WHERE u.id = $1 ORDER BY current."recordedAt", d.type LIMIT $2 OFFSET $3`,
    params: [JSON.stringify(legalDocumentIdentities)],
  },
  {
    name: "aiUsage",
    sql: `SELECT id, caso AS "useCase", proveedor AS provider,
    modelo_id AS "modelId", version_instrucciones AS "promptVersion", estado AS status,
    tokens_reservados AS "reservedTokens",
    tokens_entrada AS "inputTokens", tokens_salida AS "outputTokens",
    duracion_ms AS "durationMs", uso_reportado AS "usageReported",
    costo_usd AS "costUsd",
    registrado_en AS "recordedAt" FROM dominio.uso_ia
    WHERE usuario_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
  },
];

export function createAccountExportRepository(pool: Pool) {
  return {
    /** Todas las secciones en memoria, en una sola lectura consistente (para el Excel). */
    async collect(userId: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const result: Array<{ name: string; rows: Record<string, unknown>[] }> = [];
        for (const section of sections) {
          const rows: Record<string, unknown>[] = [];
          for (let offset = 0; ; offset += 500) {
            const page = await client.query<Record<string, unknown>>(section.sql, [
              userId,
              500,
              offset,
              ...(section.params ?? []),
            ]);
            rows.push(...page.rows);
            if (page.rows.length < 500) break;
          }
          result.push({ name: section.name, rows });
        }
        return result;
      } finally {
        await client.query("ROLLBACK").catch(() => {});
        client.release();
      }
    },
    async stream(userId: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      } catch (error) {
        client.release();
        throw error;
      }
      const encoder = new TextEncoder();
      let started = false;
      let closed = false;
      let section = 0;
      let sectionOpen = false;
      let offset = 0;
      let firstRow = true;
      const release = async () => {
        if (closed) return;
        closed = true;
        await client.query("ROLLBACK").catch(() => {});
        client.release();
      };
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            if (!started) {
              started = true;
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({
                    format: "notesia-export-v1",
                    generatedAt: new Date().toISOString(),
                  }).slice(0, -1)},"data":{`,
                ),
              );
              return;
            }
            if (section >= sections.length) {
              controller.enqueue(encoder.encode("}}"));
              controller.close();
              await release();
              return;
            }
            const current = sections[section];
            if (!sectionOpen) {
              controller.enqueue(
                encoder.encode(`${section ? "," : ""}${JSON.stringify(current.name)}:[`),
              );
              sectionOpen = true;
              return;
            }
            const rows = await client.query<Record<string, unknown>>(current.sql, [
              userId,
              50,
              offset,
              ...(current.params ?? []),
            ]);
            if (rows.rows.length === 0) {
              controller.enqueue(encoder.encode("]"));
              section++;
              sectionOpen = false;
              offset = 0;
              firstRow = true;
              return;
            }
            const serialized = rows.rows.map((row) => JSON.stringify(row)).join(",");
            controller.enqueue(encoder.encode(`${firstRow ? "" : ","}${serialized}`));
            offset += rows.rows.length;
            firstRow = false;
          } catch (error) {
            await release();
            controller.error(error);
          }
        },
        async cancel() {
          await release();
        },
      });
    },
  };
}

export type AccountExportRepository = ReturnType<typeof createAccountExportRepository>;
