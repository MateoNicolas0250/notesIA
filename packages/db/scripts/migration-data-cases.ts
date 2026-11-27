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
  /**
   * Cuántos valores avanza una secuencia ("esquema.tabla.columna") porque la tarea añade filas.
   */
  sequenceAdvances?: Record<string, number>;
  /** Comprobaciones sobre la base ya migrada, por ejemplo los traspasos. */
  verify?: (db: Client) => Promise<void>;
};

/** Salto de versión de una tarea cuyo avance cambia 0071: supera los 100 cambios de la cola. */
export const PROGRESS_VERSION_JUMP = 1000;
/** Avance que deja 0071 en las tareas abiertas cuyo tiempo registrado iba por delante. */
export const PROGRESS_FROM_TIME: Record<string, number> = {
  "b1000000-0000-4000-8000-0000000000d2": 50, // de una serie y archivada: 30 de 60 min
  "b1000000-0000-4000-8000-0000000000d4": 50, // examen de una serie: 45 de 90 min, avance previo 20 %
  "b1000000-0000-4000-8000-0000000000d5": 99, // más tiempo que lo estimado: nunca se completa
  "b1000000-0000-4000-8000-0000000000d9": 10, // dos registros de 90 s suman 3 min de 30
  "b1000000-0000-4000-8000-0000000000da": 30, // 100 de 333 min: quedan 234, no menos de 233
  "b1000000-0000-4000-8000-0000000000e1": 40, // otra cuenta: 40 de 100 min
};
/** Último cambio de cada actividad según su historial, que 0071 copia a la propia actividad. */
export const LAST_MUTATIONS = [
  ["b1000000-0000-4000-8000-000000000002", "b3000000-0000-4000-8000-000000000001", "completed"],
  ["b1000000-0000-4000-8000-0000000000d1", "b3000000-0000-4000-8000-0000000000d2", "cancelled"],
  ["b1000000-0000-4000-8000-0000000000d3", "b3000000-0000-4000-8000-0000000000d3", "deleted"],
  // Su cambio más reciente es el de mayor id, aunque su fecha y su identificador sean menores.
  ["b1000000-0000-4000-8000-0000000000d4", "b3000000-0000-4000-8000-0000000000a5", "started"],
] as const;

/** Título de la hora ocupada que reemplaza a un día futuro sin horas de estudio (0070). */
export const BUSY_DAY_TITLE = "Día sin estudio";
/** Zona de cada estudiante con un día futuro sin horas; cada uno recibe una hora ocupada. */
const BUSY_DAY_ZONES: Record<string, string> = {
  "a0000000-0000-4000-8000-000000000001": "America/Bogota",
  "a0000000-0000-4000-8000-000000000002": "Pacific/Kiritimati",
  "a0000000-0000-4000-8000-000000000003": "Pacific/Pago_Pago",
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
  {
    name: "T3: se retiran «Un día diferente» y las tareas repetidas",
    // Dos zonas que siempre están en fechas distintas (25 horas de diferencia): «hoy» se decide
    // con la de cada estudiante. Administración (Kiritimati): hoy y ayer sin horas. Baja (Pago
    // Pago): hoy sin horas y ayer con horas, que ya pasó y no detiene la migración. Además, otra
    // tarea de la serie, completada, editada aparte y con una subtarea.
    seed: `
      update dominio.perfiles_usuario set zona_horaria = 'Pacific/Kiritimati'
        where usuario_id = 'a0000000-0000-4000-8000-000000000002';
      update dominio.perfiles_usuario set zona_horaria = 'Pacific/Pago_Pago'
        where usuario_id = 'a0000000-0000-4000-8000-000000000003';
      insert into dominio.excepciones_disponibilidad (usuario_id, fecha)
      select p.usuario_id, (now() at time zone p.zona_horaria)::date - dias.atras
      from dominio.perfiles_usuario p cross join (values (0), (1)) as dias (atras)
      where p.usuario_id = 'a0000000-0000-4000-8000-000000000002'
        or (p.usuario_id = 'a0000000-0000-4000-8000-000000000003' and dias.atras = 0);
      with ayer as (
        insert into dominio.excepciones_disponibilidad (usuario_id, fecha)
        select usuario_id, (now() at time zone zona_horaria)::date - 1
        from dominio.perfiles_usuario
        where usuario_id = 'a0000000-0000-4000-8000-000000000003'
        returning usuario_id, fecha
      )
      insert into dominio.ventanas_excepcion
        (usuario_id, fecha, posicion, minuto_inicio, minuto_fin)
      select usuario_id, fecha, 0, 600, 720 from ayer;
      insert into dominio.actividades
        (id, usuario_id, tipo, titulo, descripcion, estado, prioridad, inicio_minimo,
         fecha_limite, minutos_estimados, porcentaje_progreso, completado_en, version, serie_id,
         ocurre_el) values
        ('b1000000-0000-4000-8000-0000000000c3', 'a0000000-0000-4000-8000-000000000001',
         'routine', 'Repaso editado aparte', 'Instancia sintética', 'completed', 'high',
         '2026-01-12T05:00:00Z', '2026-01-13T04:59:59.999Z', 50, 100, '2026-01-12T18:00:00Z', 4,
         'b0000000-0000-4000-8000-000000000001', '2026-01-12');
      insert into dominio.subtareas (id, usuario_id, actividad_id, titulo) values
        ('b2000000-0000-4000-8000-0000000000c3', 'a0000000-0000-4000-8000-000000000001',
         'b1000000-0000-4000-8000-0000000000c3', 'Paso de la serie');
    `,
    // Las excepciones y sus ventanas se descartan con sus tablas (los días futuros sin horas
    // quedan como horas ocupadas). Las tareas de una serie solo pierden el vínculo: todo lo
    // demás se compara fila a fila.
    removes: [
      "dominio.series_actividades",
      "dominio.actividades.serie_id",
      "dominio.actividades.ocurre_el",
      "dominio.excepciones_disponibilidad",
      "dominio.ventanas_excepcion",
    ],
    intendedChanges: (expected, actual) => {
      // Las horas ocupadas nuevas se comprueban en `verify`.
      const events = actual["dominio.eventos_calendario"];
      if (events) events.rows = events.rows.filter((row) => row.titulo !== BUSY_DAY_TITLE);
      // Cada una avanza la revisión de planificación: el worker rehace el plan.
      for (const row of expected["dominio.revisiones_planificacion"]?.rows ?? [])
        if (String(row.usuario_id) in BUSY_DAY_ZONES) row.revision = Number(row.revision) + 1;
    },
    sequenceAdvances: { "dominio.eventos_calendario.orden": Object.keys(BUSY_DAY_ZONES).length },
    verify: async (db) => {
      const busy = await db.query(
        `select usuario_id, zona_horaria,
           (inicia_en at time zone zona_horaria)::text as desde,
           (termina_en at time zone zona_horaria)::text as hasta,
           tipo, descripcion, bloqueado, origen, archivado_en, ultima_mutacion_id, version
         from dominio.eventos_calendario where titulo = $1 order by usuario_id, inicia_en`,
        [BUSY_DAY_TITLE],
      );
      // Solo hoy y los días posteriores; ayer se descarta.
      const days = await db.query<{ user: string; day: string; next: string }>(
        `select zones.key as user, dias.dia::text as day, (dias.dia + 1)::text as next
         from jsonb_each_text($1::jsonb) zones
         cross join lateral (select case zones.key
             when 'a0000000-0000-4000-8000-000000000001' then date '2099-03-03'
             else (now() at time zone zones.value)::date end as dia) dias
         order by zones.key`,
        [JSON.stringify(BUSY_DAY_ZONES)],
      );
      expect(busy.rows).toEqual(
        days.rows.map(({ user, day, next }) => ({
          usuario_id: user,
          zona_horaria: BUSY_DAY_ZONES[user],
          desde: `${day} 00:00:00`,
          hasta: `${next} 00:00:00`,
          tipo: "unavailable",
          descripcion: null,
          bloqueado: true,
          origen: "manual",
          archivado_en: null,
          ultima_mutacion_id: null,
          version: 1,
        })),
      );
    },
  },
  {
    name: "T4: se retiran el historial de actividades y el control de tiempo",
    // Tareas que vinieron de una serie en cada estado que pidió la verificación de T3 (cancelada,
    // archivada, eliminada y examen) y casos del traspaso del tiempo al avance. El cronómetro
    // abierto de la semilla ocupa desde el 2026-01-08: los registros nuevos van antes.
    seed: `
      insert into dominio.actividades
        (id, usuario_id, tipo, titulo, estado, prioridad, minutos_estimados, porcentaje_progreso,
         archivado_en, eliminado_en, version, serie_id, ocurre_el) values
        ('b1000000-0000-4000-8000-0000000000d1', 'a0000000-0000-4000-8000-000000000001',
         'routine', 'Serie cancelada', 'cancelled', 'low', 60, 20, null, null, 3,
         'b0000000-0000-4000-8000-000000000001', '2026-01-19'),
        ('b1000000-0000-4000-8000-0000000000d2', 'a0000000-0000-4000-8000-000000000001',
         'routine', 'Serie archivada', 'backlog', 'low', 60, 0, '2026-01-06T12:00:00Z', null, 2,
         'b0000000-0000-4000-8000-000000000001', '2026-02-02'),
        ('b1000000-0000-4000-8000-0000000000d3', 'a0000000-0000-4000-8000-000000000001',
         'routine', 'Serie eliminada', 'planned', 'low', 60, 0, null, '2026-01-06T13:00:00Z', 2,
         'b0000000-0000-4000-8000-000000000001', '2026-02-09'),
        ('b1000000-0000-4000-8000-0000000000d4', 'a0000000-0000-4000-8000-000000000001',
         'exam', 'Serie convertida en examen', 'in_progress', 'high', 90, 20, null, null, 3,
         'b0000000-0000-4000-8000-000000000001', '2026-01-26');
      insert into dominio.actividades
        (id, usuario_id, tipo, titulo, estado, prioridad, minutos_estimados, porcentaje_progreso)
      select ('b1000000-0000-4000-8000-0000000000' || entry.suffix)::uuid,
        'a0000000-0000-4000-8000-000000000001', 'academic_task', entry.title, entry.state,
        'medium', entry.estimate, entry.progress
      from (values
        ('d5', 'Más tiempo que lo estimado', 'in_progress', 45, 10),
        ('d6', 'Avance por delante del tiempo', 'in_progress', 60, 80),
        ('d8', 'Con tiempo y sin estimación', 'backlog', null, 0),
        ('d9', 'Segundos sueltos', 'backlog', 30, 0),
        ('da', 'Estimación larga', 'planned', 333, 0)
      ) as entry (suffix, title, state, estimate, progress);
      insert into dominio.actividades
        (id, usuario_id, tipo, titulo, minutos_estimados) values
        ('b1000000-0000-4000-8000-0000000000e1', 'a0000000-0000-4000-8000-000000000003',
         'personal', 'De otra cuenta', 100);
      insert into dominio.registros_tiempo
        (id, usuario_id, actividad_id, origen, inicia_en, termina_en)
      select ('b4000000-0000-4000-8000-0000000000' || entry.suffix)::uuid, activity.usuario_id,
        activity.id, 'manual', entry.start, entry.start + entry.length
      from (values
        ('d1', 'd1', timestamptz '2026-01-02T01:00:00Z', interval '45 minutes'),
        ('d2', 'd2', '2026-01-02T03:00:00Z', interval '30 minutes'),
        ('d3', 'd3', '2026-01-02T05:00:00Z', interval '30 minutes'),
        ('d4', 'd4', '2026-01-02T07:00:00Z', interval '45 minutes'),
        ('51', 'd5', '2026-01-02T09:00:00Z', interval '40 minutes'),
        ('52', 'd5', '2026-01-02T11:00:00Z', interval '25 minutes'),
        ('d6', 'd6', '2026-01-02T13:00:00Z', interval '20 minutes'),
        ('d8', 'd8', '2026-01-02T15:00:00Z', interval '30 minutes'),
        ('91', 'd9', '2026-01-02T17:00:00Z', interval '90 seconds'),
        ('92', 'd9', '2026-01-02T18:00:00Z', interval '90 seconds'),
        ('da', 'da', '2026-01-02T19:00:00Z', interval '100 minutes'),
        ('e1', 'e1', '2026-01-02T01:00:00Z', interval '40 minutes')
      ) as entry (suffix, activity, start, length)
      join dominio.actividades activity
        on activity.id = ('b1000000-0000-4000-8000-0000000000' || entry.activity)::uuid;
      -- Cada fila recibe un id mayor que la anterior: ese orden es el de los cambios.
      insert into dominio.historial_actividades
        (usuario_id, actividad_id, mutacion_id, tipo_evento, estado_anterior, estado_posterior,
         progreso_anterior, progreso_posterior, creado_en)
      select 'a0000000-0000-4000-8000-000000000001',
        ('b1000000-0000-4000-8000-0000000000' || entry.activity)::uuid,
        ('b3000000-0000-4000-8000-0000000000' || entry.mutation)::uuid, entry.type,
        entry.before_state, entry.after_state, entry.before_progress, entry.after_progress,
        entry.at::timestamptz
      from (values
        (1, 'd1', 'd1', 'progress_updated', 'backlog', 'in_progress', 0, 20, '2026-01-03T10:00:00Z'),
        (2, 'd1', 'd2', 'cancelled', 'in_progress', 'cancelled', 20, 20, '2026-01-03T11:00:00Z'),
        (3, 'd3', 'd3', 'deleted', 'planned', 'planned', 0, 0, '2026-01-06T13:00:00Z'),
        (4, 'd4', 'f4', 'progress_updated', 'backlog', 'in_progress', 0, 20, '2026-01-06T12:00:00Z'),
        (5, 'd4', 'a5', 'started', 'backlog', 'in_progress', 20, 20, '2026-01-06T11:00:00Z')
      ) as entry (position, activity, mutation, type, before_state, after_state, before_progress,
        after_progress, at)
      order by entry.position;
    `,
    removes: ["dominio.historial_actividades", "dominio.registros_tiempo"],
    // Solo cambian el avance (con su versión y fecha) y la revisión de planificación de quien
    // tenía tareas abiertas con más tiempo que avance.
    intendedChanges: (expected, actual) => {
      const migrated = new Map(
        (actual["dominio.actividades"]?.rows ?? []).map((row) => [row.id, row]),
      );
      const replans: Record<string, number> = {};
      for (const row of expected["dominio.actividades"]?.rows ?? []) {
        const progress = PROGRESS_FROM_TIME[String(row.id)];
        if (progress === undefined) continue;
        const updatedAt = migrated.get(row.id)?.actualizado_en;
        expect(Date.parse(String(updatedAt))).toBeGreaterThan(
          Date.parse(String(row.actualizado_en)),
        );
        row.porcentaje_progreso = progress;
        row.version = Number(row.version) + PROGRESS_VERSION_JUMP;
        row.actualizado_en = updatedAt;
        replans[String(row.usuario_id)] = (replans[String(row.usuario_id)] ?? 0) + 1;
      }
      for (const row of expected["dominio.revisiones_planificacion"]?.rows ?? [])
        row.revision = Number(row.revision) + (replans[String(row.usuario_id)] ?? 0);
    },
    verify: async (db) => {
      const remembered = await db.query<{ id: string; mutation: string; type: string }>(
        `select id, ultima_mutacion_id as mutation, ultima_mutacion_tipo as type
         from dominio.actividades
         where ultima_mutacion_id is not null or ultima_mutacion_tipo is not null order by id`,
      );
      expect(remembered.rows.map((row) => [row.id, row.mutation, row.type])).toEqual(
        LAST_MUTATIONS.map((entry) => [...entry]),
      );
    },
  },
];
