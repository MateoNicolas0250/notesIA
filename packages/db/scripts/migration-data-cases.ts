// Un caso por tarea que cambie datos o tablas. La prueba (migration-data.test.ts) parte de
// 0066 con migration-data-seed.sql, añade los `seed` y aplica todo lo pendiente.
import { expect } from "bun:test";
import type { Client } from "pg";

type Row = Record<string, unknown>;
/** Datos por tabla ("esquema.tabla"): columnas comparadas y filas. */
export type Snapshot = Record<string, { columns: string[]; rows: Row[] }>;

export type MigrationDataCase = {
  name: string;
  /** Filas adicionales, escritas con el esquema de 0066. */
  seed?: string;
  /** Tablas ("esquema.tabla") o columnas ("esquema.tabla.columna") que dejan de existir. */
  removes?: string[];
  /**
   * Tablas de `removes` cuyas filas pasan a otro sitio sin perder ninguna: cada consulta, sobre
   * la base ya migrada, las devuelve con sus columnas de antes, y deben ser idénticas.
   */
  relocated?: Record<string, string>;
  /**
   * Filas que la tarea borra a propósito: por tabla ("esquema.tabla"), la condición SQL (sobre
   * la base de 0066 con las semillas) que las identifica. No cuentan como datos conservados ni
   * como prueba de que una columna se conserva. Cada tabla afectada se declara, también las que
   * pierden filas en cascada.
   */
  deletedRows?: Record<string, string>;
  /**
   * Cambios intencionados sobre datos que se quedan: ajusta `expected` (filas previas). Si la
   * migración añade filas o renombra una tabla, refléjalo aquí; las filas nuevas se pueden
   * apartar de `actual` y comprobar en `verify`.
   */
  intendedChanges?: (expected: Snapshot, actual: Snapshot) => void;
  /** Comprobaciones sobre la base ya migrada, por ejemplo los traspasos. */
  verify?: (db: Client) => Promise<void>;
};

export const migrationDataCases: MigrationDataCase[] = [
  {
    name: "T0: se retira autenticacion.verificaciones",
    removes: ["autenticacion.verificaciones"],
  },
  {
    name: "T1: la auditoría del panel y la de eliminaciones se unen en dominio.auditoria",
    // Una acción del panel de cada clase de afectado (la sugerencia ...0ff ya no existe) y las
    // tres acciones de eliminación, una de ellas con la retención vencida.
    seed: `
      insert into dominio.auditoria_admin (id, actor_id, accion, objetivo_id, registrado_en)
      select ('d3000000-0000-4000-8000-0000000000' || entry.sufijo)::uuid,
        'a0000000-0000-4000-8000-000000000002', entry.accion, entry.objetivo::uuid,
        timestamptz '2026-01-02T00:00:00.123456Z' + entry.sufijo::integer * interval '1 minute'
      from (values
        ('02', 'privacy_document.created', 'd0000000-0000-4000-8000-000000000001'),
        ('03', 'privacy_document.published', 'd0000000-0000-4000-8000-000000000002'),
        ('04', 'ai_provider.updated', 'e0000000-0000-4000-8000-000000000001'),
        ('05', 'ai_route.updated', 'e0000000-0000-4000-8000-000000000001'),
        ('06', 'ai_route.tested', 'e0000000-0000-4000-8000-000000000002'),
        ('07', 'assistant_suggestion.updated', 'e1000000-0000-4000-8000-000000000001'),
        ('08', 'assistant_suggestion.deleted', 'e1000000-0000-4000-8000-0000000000ff'),
        ('09', 'announcement.sent', 'c2000000-0000-4000-8000-000000000001'),
        ('10', 'role.assigned', 'a0000000-0000-4000-8000-000000000002')
      ) as entry (sufijo, accion, objetivo);
      insert into dominio.auditoria_eliminaciones (id, sujeto_hash, accion, registrada_en, expira_en)
      values
        ('d2000000-0000-4000-8000-000000000002', decode(repeat('ef', 32), 'hex'), 'cancelled',
         '2020-01-01T00:00:00Z', '2021-01-01T00:00:00Z'),
        ('d2000000-0000-4000-8000-000000000003', decode(repeat('12', 32), 'hex'), 'completed',
         '2026-01-05T00:00:00.654321Z', '2099-01-01T00:00:00Z');
    `,
    removes: ["dominio.auditoria_admin", "dominio.auditoria_eliminaciones"],
    relocated: {
      "dominio.auditoria_admin": `select id, actor_id, accion, objetivo_id, registrado_en
        from dominio.auditoria where categoria = 'admin'`,
      "dominio.auditoria_eliminaciones": `select id, sujeto_hash, accion,
          registrado_en as registrada_en, expira_en
        from dominio.auditoria where categoria = 'deletion'`,
    },
    verify: async (db) => {
      // Lo que el panel derivaba de tablas que se van a retirar queda copiado en la fila.
      const copied = await db.query<{ id: string; detalle: unknown }>(
        `select right(id::text, 2) as id, detalle from dominio.auditoria
         where categoria = 'admin' and detalle is not null order by id`,
      );
      const document = (type: string) => ({ kind: "document", type, version: 1 });
      const provider = (name: string) => ({ kind: "provider", provider: name });
      expect(copied.rows).toEqual([
        { id: "02", detalle: document("terms") },
        { id: "03", detalle: document("ai") },
        { id: "04", detalle: provider("openai") },
        { id: "05", detalle: provider("openai") },
        { id: "06", detalle: provider("anthropic") },
        { id: "07", detalle: { kind: "suggestion", text: "Sugerencia sintética del panel" } },
      ]);
    },
  },
  {
    name: "T2: se retira la racha",
    // Otro aviso de racha, ya leído y de otra cuenta, y un envío push pendiente de un aviso de
    // racha: también deben desaparecer.
    seed: `
      insert into dominio.notificaciones (id, usuario_id, tipo, referencia_en, leida_en) values
        ('c3000000-0000-4000-8000-0000000000b1', 'a0000000-0000-4000-8000-000000000002',
         'streak_at_risk', '2026-01-09T05:00:00Z', '2026-01-09T06:00:00Z');
      insert into dominio.envios_push (id, usuario_id, dispositivo_id, notificacion_id) values
        ('c5000000-0000-4000-8000-0000000000b1', 'a0000000-0000-4000-8000-000000000001',
         'c4000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000005');
    `,
    removes: ["dominio.dias_racha", "dominio.progreso_descanso_racha"],
    deletedRows: {
      "dominio.notificaciones": "tipo = 'streak_at_risk'",
      "dominio.envios_push": `notificacion_id in (
        select id from dominio.notificaciones where tipo = 'streak_at_risk')`,
    },
  },
];
