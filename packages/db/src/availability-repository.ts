import type { Pool } from "pg";

type RuleFields = { weekday: number; startMinute: number; endMinute: number };
type RuleRow = {
  id: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
  version: number;
  archivedAt: Date | null;
  updatedAt: Date;
};

const ruleColumns = `id, dia_semana AS "weekday", minuto_inicio AS "startMinute",
  minuto_fin AS "endMinute", version, archivado_en AS "archivedAt",
  actualizado_en AS "updatedAt"`;

export function createAvailabilityRepository(pool: Pool) {
  return {
    async listRules(userId: string) {
      const result = await pool.query<RuleRow>(
        `select ${ruleColumns} from dominio.reglas_disponibilidad
         where usuario_id = $1 order by dia_semana, minuto_inicio, id`,
        [userId],
      );
      return result.rows;
    },
    async getRule(userId: string, id: string) {
      const result = await pool.query<RuleRow>(
        `select ${ruleColumns} from dominio.reglas_disponibilidad where usuario_id = $1 and id = $2`,
        [userId, id],
      );
      return result.rows[0] ?? null;
    },
    async createRule(userId: string, id: string, fields: RuleFields) {
      const result = await pool.query<RuleRow>(
        `insert into dominio.reglas_disponibilidad
         (id, usuario_id, dia_semana, minuto_inicio, minuto_fin) values ($1,$2,$3,$4,$5)
         on conflict do nothing returning ${ruleColumns}`,
        [id, userId, fields.weekday, fields.startMinute, fields.endMinute],
      );
      if (result.rows[0]) return { kind: "created" as const, row: result.rows[0] };
      const existing = await this.getRule(userId, id);
      if (
        existing &&
        !existing.archivedAt &&
        existing.weekday === fields.weekday &&
        existing.startMinute === fields.startMinute &&
        existing.endMinute === fields.endMinute
      ) {
        return { kind: "replayed" as const, row: existing };
      }
      return { kind: "conflict" as const };
    },
    async updateRule(userId: string, id: string, fields: RuleFields & { version: number }) {
      const result = await pool.query<RuleRow>(
        `update dominio.reglas_disponibilidad set dia_semana = $4, minuto_inicio = $5,
         minuto_fin = $6, version = version + 1, actualizado_en = now()
         where usuario_id = $1 and id = $2 and version = $3 and archivado_en is null
         returning ${ruleColumns}`,
        [userId, id, fields.version, fields.weekday, fields.startMinute, fields.endMinute],
      );
      return result.rows[0] ?? null;
    },
    async archiveRule(userId: string, id: string, version: number, archived: boolean) {
      const result = await pool.query<RuleRow>(
        `update dominio.reglas_disponibilidad set archivado_en = case when $4 then now() else null end,
         version = version + 1, actualizado_en = now()
         where usuario_id = $1 and id = $2 and version = $3
           and (($4 and archivado_en is null) or (not $4 and archivado_en is not null))
         returning ${ruleColumns}`,
        [userId, id, version, archived],
      );
      return result.rows[0] ?? null;
    },
  };
}

export type AvailabilityRepository = ReturnType<typeof createAvailabilityRepository>;
