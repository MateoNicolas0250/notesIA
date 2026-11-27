// Un caso por tarea que cambie datos o tablas. La prueba (migration-data.test.ts) parte de
// 0066 con migration-data-seed.sql, añade los `seed` y aplica todo lo pendiente.
import { expect } from "bun:test";
import type { Client, Pool } from "pg";
import { createAiKeyCipher } from "../../../apps/api/src/modules/ai/key-cipher";
import { legalDocuments } from "../../contracts/src/legal-documents";
import { previousLegalDocuments } from "../../contracts/src/legal-documents-previous";
import { createAiRepository } from "../src/ai-repository";
import { createAuthMailCipher } from "../src/auth-mail-crypto";
import { createPrivacyRepository } from "../src/privacy-repository";
import { createPushTokenCipher } from "../src/push-crypto";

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

/** Cifrador real con una clave sintética: lo que escribe la API antes y después de 0072. */
export const AI_CIPHER = createAiKeyCipher(Buffer.alloc(32, 7).toString("base64"));
export const AI_API_KEYS = {
  anthropic: "synthetic-anthropic-key-0002",
  deepseek: "synthetic-deepseek-key-0003",
  openai: "synthetic-openai-key-0001",
} as const;
type SeededProvider = keyof typeof AI_API_KEYS;
const ENCRYPTED_AI_KEYS = Object.fromEntries(
  (Object.keys(AI_API_KEYS) as SeededProvider[]).map((provider) => [
    provider,
    AI_CIPHER.encrypt(provider, AI_API_KEYS[provider]).toString("hex"),
  ]),
) as Record<SeededProvider, string>;
/** Casos de IA sin ninguna pantalla: sus rutas se retiran, su consumo se conserva. */
export const RETIRED_AI_USE_CASES = [
  "estimate_duration",
  "explain_replan",
  "explain_risk",
  "extract_activity",
  "propose_subtasks",
];

/** Estudiantes de 0074: con push y tres teléfonos, y con avisos en la app pero sin push. */
export const PUSH_USER = "a0000000-0000-4000-8000-000000000071";
export const NO_PUSH_USER = "a0000000-0000-4000-8000-000000000072";
export const PUSH_CIPHER = createPushTokenCipher(Buffer.alloc(32, 9).toString("base64"));
const PUSH_PHONES = ["phone-1", "phone-2", "phone-3"] as const;
const phoneId = (index: number) => `c4000000-0000-4000-8000-00000000007${index + 1}`;
export const PUSH_TOKENS: readonly string[] = PUSH_PHONES;
/** Aviso `number` del estudiante con push. */
export const pushNotice = (number: number) =>
  `c6000000-0000-4000-8000-0000000000${String(number).padStart(2, "0")}`;
/** Plan `number` de 0074; cada evento de la bandeja de salida necesita el suyo. */
export const pushPlan = (number: number) =>
  `b7000000-0000-4000-8000-0000000007${String(number).padStart(2, "0")}`;

type SeededJob = {
  phone: number;
  state: "pending" | "sending" | "done" | "dead";
  attempts: number;
  /** Expresión SQL. */
  available: string;
  lease?: string;
  sentAt?: string;
  trace?: string;
};
const at = (time: string) => `'2026-01-12T${time}Z'`;
const pending = (phone: number, attempts: number, available: string, trace?: string) =>
  ({ phone, state: "pending", attempts, available, trace }) satisfies SeededJob;
const sending = (phone: number, attempts: number, available: string, lease: string) =>
  ({ phone, state: "sending", attempts, available, lease }) satisfies SeededJob;
const sent = (phone: number, attempts: number, sentAt: string) =>
  ({ phone, state: "done", attempts, available: at("06:00:00"), sentAt }) satisfies SeededJob;
const suppressed = (phone: number, attempts: number) =>
  ({ phone, state: "done", attempts, available: at("06:10:00") }) satisfies SeededJob;
const dead = (phone: number) =>
  ({ phone, state: "dead", attempts: 10, available: at("06:20:00") }) satisfies SeededJob;

/** Envíos de cada aviso al aplicar 0074, uno por teléfono. */
const PUSH_JOBS: Record<number, SeededJob[]> = {
  1: [pending(0, 3, at("09:00:00.500001"), "a"), pending(1, 5, at("08:00:00.250002"), "b")],
  2: [sent(0, 1, at("08:30:00.000003")), pending(1, 2, at("08:00:00"))],
  3: [suppressed(0, 1), pending(1, 2, at("08:00:00"))],
  4: [dead(0), pending(1, 4, "'2099-01-01T00:00:00.123456Z'", "c")],
  5: [dead(0), dead(1)],
  6: [suppressed(0, 2), suppressed(1, 1)],
  7: [sending(0, 2, at("05:00:00"), "'2099-01-01T00:00:00Z'"), pending(1, 1, at("07:30:00"))],
  8: [
    sending(0, 4, at("07:00:00.000008"), at("10:05:00")),
    sending(1, 2, at("07:10:00"), at("10:09:00.000008")),
  ],
  9: [dead(0), sent(1, 3, at("08:45:00"))],
  10: [],
  11: [sent(0, 2, at("08:50:00")), sent(1, 1, at("08:40:00"))],
  12: [pending(2, 0, at("07:45:00"))],
  13: [sending(2, 6, at("07:20:00"), "'2099-01-02T00:00:00.000013Z'")],
};

type PushState = {
  state: string | null;
  attempts: number;
  available: string | null;
  lease: string | null;
  sentAt: string | null;
  trace: string | null;
};
const push = (
  state: string | null,
  attempts = 0,
  available: string | null = null,
  extra: Partial<PushState> = {},
): PushState => ({ state, attempts, available, lease: null, sentAt: null, trace: null, ...extra });
const utc = (time: string) => `2026-01-12 ${time}+00`;
/**
 * Lo que queda en cada aviso. Un solo éxito o un envío ya descartado termina el aviso; si no,
 * sigue pendiente con el primer envío programado y los intentos del que menos llevaba.
 */
export const EXPECTED_PUSH: Record<number, PushState> = {
  1: push("pending", 3, utc("08:00:00.250002"), { trace: "b" }),
  2: push("done", 2, utc("06:00:00"), { sentAt: utc("08:30:00.000003") }),
  3: push("done", 2, utc("06:10:00")),
  4: push("pending", 4, "2099-01-01 00:00:00.123456+00", { trace: "c" }),
  5: push("dead", 10, utc("06:20:00")),
  6: push("done", 2, utc("06:10:00")),
  7: push("pending", 1, utc("07:30:00")),
  // Dos envíos a medias: se reserva hasta que venza el último arrendamiento.
  8: push("sending", 2, utc("07:00:00.000008"), { lease: utc("10:09:00.000008") }),
  9: push("done", 10, utc("06:00:00"), { sentAt: utc("08:45:00") }),
  10: push(null),
  11: push("done", 2, utc("06:00:00"), { sentAt: utc("08:40:00") }),
  12: push("pending", 0, utc("07:45:00")),
  13: push("sending", 6, utc("07:20:00"), { lease: "2099-01-02 00:00:00.000013+00" }),
};

export async function pushState(db: Client, ids: string[]) {
  const result = await db.query<PushState & { id: string }>(
    `select id, envio_estado as state, envio_intentos as attempts,
       envio_disponible_en::text as available, envio_arrendado_hasta::text as lease,
       enviado_en::text as "sentAt", left(traza_id, 1) as trace
     from dominio.notificaciones where id = any($1::uuid[])`,
    [ids],
  );
  return Object.fromEntries(result.rows.map(({ id, ...row }) => [id, row]));
}

const sqlJob = (notice: number, job: SeededJob) =>
  `(gen_random_uuid(), '${PUSH_USER}', '${phoneId(job.phone)}', '${pushNotice(notice)}',
    '${job.state}', ${job.attempts}, ${job.available}, ${job.lease ?? "null"},
    ${job.sentAt ?? "null"}, ${job.trace ? `repeat('${job.trace}', 32)` : "null"},
    ${job.trace ? `repeat('${job.trace}', 16)` : "null"})`;

/** Evento de la bandeja de salida del plan `plan`. */
const outboxEvent = (user: string, plan: number, state: string, age: string, trace = "null") =>
  `('${user}', 'plan.applied', '${pushPlan(plan)}', '${state}',
    ${state === "dead" ? 10 : 3}, now() + interval '30 minutes', now() - interval '${age}',
    ${state === "done" ? "now()" : "null"}, ${trace === "null" ? "null" : `repeat('${trace}', 32)`},
    ${trace === "null" ? "null" : `repeat('${trace}', 16)`})`;

const PUSH_SEED = `
  insert into autenticacion.usuarios (id, nombre, correo, correo_verificado) values
    ('${PUSH_USER}', 'Push Sintético', 'push@example.test', true),
    ('${NO_PUSH_USER}', 'Sin Push Sintético', 'sin-push@example.test', true);
  update dominio.perfiles_usuario set zona_horaria = 'Etc/UTC'
  where usuario_id in ('${PUSH_USER}', '${NO_PUSH_USER}');
  update dominio.preferencias_usuario set push_habilitado = true where usuario_id = '${PUSH_USER}';
  update dominio.preferencias_usuario set push_habilitado = false
  where usuario_id = '${NO_PUSH_USER}';
  insert into dominio.dispositivos_push (usuario_id, id, plataforma, token_cifrado) values
    ${PUSH_PHONES.map(
      (token, index) =>
        `('${PUSH_USER}', '${phoneId(index)}', 'android', '\\x${PUSH_CIPHER.encrypt(
          PUSH_USER,
          phoneId(index),
          token,
        ).toString("hex")}')`,
    ).join(",\n    ")},
    ('${NO_PUSH_USER}', '${phoneId(8)}', 'android', '\\x06ff');
  insert into dominio.actividades (id, usuario_id, tipo, titulo, prioridad)
  values ('b1000000-0000-4000-8000-000000000071', '${PUSH_USER}', 'academic_task',
    'Informe push', 'medium');
  insert into dominio.planes
    (id, usuario_id, estado, version_algoritmo, revision_origen, fecha_desde, fecha_hasta,
     sesion_minima, sesion_maxima, maximo_diario)
  select v.id::uuid, v.usuario::uuid, 'superseded', 'synthetic-2', 1, '2026-01-12',
    '2026-01-19', 25, 90, 240
  from (values
    ('${pushPlan(1)}', '${PUSH_USER}'), ('${pushPlan(2)}', '${PUSH_USER}'),
    ('${pushPlan(3)}', '${PUSH_USER}'), ('${pushPlan(4)}', '${NO_PUSH_USER}'),
    ('${pushPlan(5)}', 'a0000000-0000-4000-8000-000000000001'),
    ('${pushPlan(6)}', '${PUSH_USER}')
  ) as v (id, usuario);
  -- Recordatorios recientes y todavía vigentes: que no se reenvíen no se debe a su antigüedad.
  insert into dominio.notificaciones
    (id, usuario_id, tipo, actividad_id, referencia_en, leida_en, version)
  select v.id::uuid, '${PUSH_USER}', 'deadline_reminder',
    'b1000000-0000-4000-8000-000000000071', now() + make_interval(days => 30, mins => v.number),
    case when v.number = 2 then now() end, case when v.number = 2 then 2 else 1 end
  from (values ${Object.keys(PUSH_JOBS)
    .filter((number) => number !== "12")
    .map((number) => `('${pushNotice(Number(number))}', ${number})`)
    .join(", ")}) as v (id, number);
  -- 1: pendiente, de un plan ya avisado cuyo push no ha salido (aviso 12).
  -- 2: pendiente y reciente. 3: pendiente desde hace días. 4: pendiente sin push.
  -- 5: pendiente de quien apagó los avisos. 6: agotado.
  insert into dominio.bandeja_salida
    (usuario_id, tipo_evento, plan_id, estado, intentos, disponible_en, creado_en,
     procesado_en, traza_id, span_origen_id) values
    ${outboxEvent(PUSH_USER, 1, "done", "1 hour")},
    ${outboxEvent(PUSH_USER, 2, "pending", "1 hour", "d")},
    ${outboxEvent(PUSH_USER, 3, "pending", "3 days")},
    ${outboxEvent(NO_PUSH_USER, 4, "pending", "1 hour")},
    ${outboxEvent("a0000000-0000-4000-8000-000000000001", 5, "pending", "1 hour")},
    ${outboxEvent(PUSH_USER, 6, "dead", "1 hour")};
  insert into dominio.notificaciones (id, usuario_id, tipo, evento_salida_id, plan_id)
  select '${pushNotice(12)}', usuario_id, 'plan_applied', id, plan_id
  from dominio.bandeja_salida where plan_id = '${pushPlan(1)}';
  insert into dominio.envios_push
    (id, usuario_id, dispositivo_id, notificacion_id, estado, intentos, disponible_en,
     arrendado_hasta, enviado_en, traza_id, span_origen_id) values
    ${Object.entries(PUSH_JOBS)
      .flatMap(([notice, jobs]) => jobs.map((job) => sqlJob(Number(notice), job)))
      .join(",\n    ")};
`;

/** Planes cuyo aviso seguía en la bandeja de salida y 0074 debe crear. */
const DELIVERED_BY_0074 = [pushPlan(2), pushPlan(3), pushPlan(4)];

/** Cuentas propias de T8 y T11: quien atiende reportes y quien no tiene rol ni solicitud. */
export const HISTORY_ACTOR = "a0000000-0000-4000-8000-0000000000f1";
export const PLAIN_USER = "a0000000-0000-4000-8000-0000000000f2";
const HISTORY_REPORT = "c0000000-0000-4000-8000-000000000002";
const SILENT_REPORT = "c0000000-0000-4000-8000-0000000000f8";
const historyId = (suffix: string) => `c1000000-0000-4000-8000-0000000000${suffix}`;
const historyRow = (
  suffix: string,
  actor: string | null,
  action: string,
  detail: string,
  at: string,
) =>
  `('${historyId(suffix)}', '${HISTORY_REPORT}', ${actor ? `'${actor}'` : "null"}, '${action}',
    '${detail}', '2026-01-09T${at}Z')`;

export const AUTH_MAIL_SECRET = "synthetic-auth-mail-secret-with-at-least-32-characters";
const MAIL_PURPOSES = {
  recovery: "notesia-recovery-mail-v1",
  verification: "notesia-verification-mail-v1",
} as const;
type MailType = keyof typeof MAIL_PURPOSES;
export const mailCipher = (type: MailType) =>
  createAuthMailCipher(AUTH_MAIL_SECRET, MAIL_PURPOSES[type]);
const mailLink = (type: MailType, state: string) => `https://example.test/${type}/${state}`;
const MAIL_USER = "a0000000-0000-4000-8000-000000000001";
const mailId = (type: MailType, number: number) =>
  `${type === "recovery" ? "a2" : "a3"}000000-0000-4000-8000-0000000000f${number}`;
/** Un correo de cada estado, cifrado con la clave real de su tipo. */
const MAIL_STATES = [
  { number: 1, state: "pending", attempts: 4 },
  { number: 2, state: "sending", attempts: 2 },
  { number: 3, state: "done", attempts: 1 },
  { number: 4, state: "dead", attempts: 5 },
] as const;
const isOpen = (state: string) => state === "pending" || state === "sending";
const mailSeed = (type: MailType) =>
  `insert into autenticacion.correos_${type === "recovery" ? "recuperacion" : "verificacion"}
     (id, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en, creado_en,
      procesado_en, traza_id, span_origen_id) values ${MAIL_STATES.map(
        ({ number, state, attempts }) => {
          const id = mailId(type, number);
          const payload = isOpen(state)
            ? `decode('${mailCipher(type)
                .encrypt(id, MAIL_USER, mailLink(type, state))
                .toString("hex")}', 'hex')`
            : "null";
          return `('${id}', '${MAIL_USER}', ${payload}, '${state}', ${attempts},
            '2026-01-1${number}T10:00:00.00000${number}Z', '2099-03-0${number}T00:00:00Z',
            '2026-01-0${number}T09:00:00.12345${number}Z',
            ${isOpen(state) ? "null" : `'2026-01-1${number}T11:00:00Z'`},
            repeat('${number}', 32), repeat('${number + 4}', 16))`;
        },
      )};`;

/** El texto publicado antes de 0080, por tipo: la versión 1, hoy vigente o archivada. */
export const legalDocument = (type: "terms" | "privacy" | "ai") => {
  const document = [...previousLegalDocuments, ...legalDocuments].find(
    (item) => item.type === type && item.version === 1,
  );
  if (!document) throw new Error(`Missing legal document: ${type}`);
  return document;
};
/** Cuentas sintéticas de T10, una por cada estado de consentimiento. */
export const consentUser = (number: number) => `e1000000-0000-4000-8000-00000000000${number}`;
/** Documentos de la semilla común, con otros textos: términos e IA. */
const OTHER_AI = "d0000000-0000-4000-8000-000000000002";
/** Instante sintético de una decisión: el segundo `second` del 1 de febrero de 2026. */
const decidedAt = (second: number) => `2026-02-01T00:00:0${second}Z`;

/**
 * Los textos incluidos publicados en la base, con versiones que no siempre coinciden con las del
 * código (decide el contenido), y las decisiones de cada cuenta en el orden en que se tomaron.
 */
function consentSeed() {
  const versions = { terms: 2, privacy: 1, ai: 2 } as const;
  const documents = (["terms", "privacy", "ai"] as const).map(
    (type) => `('${legalDocument(type).id}', '${type}', ${versions[type]}, 'es',
      $legal$${legalDocument(type).content}$legal$, '2026-01-02T00:00:00Z')`,
  );
  type Decision = [user: number, document: string, decision: string, second: number];
  const all = (user: number): Decision[] => [
    [user, legalDocument("terms").id, "accepted", 1],
    [user, legalDocument("privacy").id, "accepted", 2],
    [user, legalDocument("ai").id, "accepted", 3],
  ];
  const decisions: Decision[] = [
    ...all(1),
    ...all(2),
    [2, legalDocument("ai").id, "revoked", 4],
    ...all(3),
    [3, legalDocument("ai").id, "revoked", 4],
    [3, legalDocument("ai").id, "accepted", 5],
    ...all(4).slice(0, 2),
    // Manda el orden de inserción: la revocación tiene una fecha anterior a la aceptación.
    [6, legalDocument("ai").id, "accepted", 7],
    [6, legalDocument("ai").id, "revoked", 6],
    // Antes aceptó otra IA, que ya no es su última decisión.
    [4, OTHER_AI, "accepted", 1],
    [4, OTHER_AI, "revoked", 8],
  ];
  return `
    insert into autenticacion.usuarios (id, nombre, correo, correo_verificado)
    select ('e1000000-0000-4000-8000-00000000000' || n)::uuid, 'Consentimiento ' || n,
      'consent-' || n || '@example.test', true from generate_series(1, 6) n;
    insert into dominio.documentos_privacidad
      (id, tipo, version, idioma, contenido, publicado_en) values ${documents.join(",")};
    ${decisions
      .map(
        ([user, document, decision, second], index) => `
    insert into dominio.consentimientos
      (id, usuario_id, documento_id, decision, registrado_en)
    values ('e2000000-0000-4000-8000-${String(index).padStart(12, "0")}', '${consentUser(user)}',
      '${document}', '${decision}', '${decidedAt(second)}');`,
      )
      .join("")}
    -- La cuenta de la semilla común aceptó después los términos incluidos: su aceptación
    -- anterior, de otro texto, es solo historial. Su última decisión de IA es una revocación
    -- de otro texto, que no concede nada y no se puede representar.
    insert into dominio.consentimientos (id, usuario_id, documento_id, decision, registrado_en)
    values ('e2000000-0000-4000-8000-0000000000ff', 'a0000000-0000-4000-8000-000000000001',
      '${legalDocument("terms").id}', 'accepted', '${decidedAt(9)}');
  `;
}

export async function consentColumnsByAccount(db: Client) {
  const result = await db.query<{ id: string; state: unknown[] }>(
    `select id::text, jsonb_build_array(terminos_version, terminos_aceptados_en,
       privacidad_version, privacidad_aceptada_en, consentimiento_ia_version,
       consentimiento_ia_decision, consentimiento_ia_en) as state
     from autenticacion.usuarios
     where num_nonnulls(terminos_version, terminos_aceptados_en, privacidad_version,
       privacidad_aceptada_en, consentimiento_ia_version, consentimiento_ia_decision,
       consentimiento_ia_en) > 0
     order by id`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.id, row.state]));
}

/** `decidedAt` como lo devuelve PostgreSQL dentro de JSON, con la sesión en UTC. */
const stored = (second: number) => `2026-02-01T00:00:0${second}+00:00`;
const acceptedAll = [1, stored(1), 1, stored(2)] as const;

export const EXPECTED_CONSENTS: Record<string, unknown[]> = {
  "a0000000-0000-4000-8000-000000000001": [1, stored(9), null, null, null, null, null],
  [consentUser(1)]: [...acceptedAll, 1, "accepted", stored(3)],
  [consentUser(2)]: [...acceptedAll, 1, "revoked", stored(4)],
  [consentUser(3)]: [...acceptedAll, 1, "accepted", stored(5)],
  [consentUser(4)]: [...acceptedAll, null, null, null],
  [consentUser(6)]: [null, null, null, null, 1, "revoked", stored(6)],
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
  {
    name: "T5: la configuración de IA queda en una tabla y salen el respaldo y las sugerencias",
    // Claves cifradas de verdad y cada columna con un valor propio. Además, rutas de casos
    // retirados, consumo de todos esos casos y una transición y consultas sin respuesta que
    // cuelgan de él.
    seed: `
      update dominio.proveedores_ia
      set clave_cifrada = '\\x${ENCRYPTED_AI_KEYS.openai}', actualizado_en = '2026-01-06T10:00:00Z'
      where proveedor = 'openai';
      update dominio.proveedores_ia
      set clave_cifrada = '\\x${ENCRYPTED_AI_KEYS.anthropic}',
        actualizado_en = '2026-01-06T11:00:00Z'
      where proveedor = 'anthropic';
      insert into dominio.proveedores_ia (id, proveedor, clave_cifrada, habilitado, actualizado_en)
      values ('e0000000-0000-4000-8000-000000000003', 'deepseek',
        '\\x${ENCRYPTED_AI_KEYS.deepseek}', true, '2026-01-06T12:00:00Z');
      update dominio.rutas_ia set actualizado_en = '2026-01-06T13:00:00Z'
      where caso = 'assistant_chat';
      insert into dominio.rutas_ia
        (caso, proveedor_id, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
         presupuesto_diario_tokens, habilitado, precio_entrada_usd_millon,
         precio_salida_usd_millon, actualizado_en) values
        ('onboarding_setup', 'e0000000-0000-4000-8000-000000000003', 'synthetic-onboarding',
         21000, 1536, 345678, true, 0.31, 1.2, '2026-01-06T14:00:00Z'),
        ('extract_activity', 'e0000000-0000-4000-8000-000000000002', 'synthetic-retired',
         9000, 300, 5000, true, 3, 4, '2026-01-06T15:00:00Z'),
        ('explain_risk', 'e0000000-0000-4000-8000-000000000003', 'synthetic-retired',
         8000, 200, 4000, false, null, null, '2026-01-06T16:00:00Z');
      insert into dominio.uso_ia
        (id, usuario_id, caso, proveedor, modelo_id, version_instrucciones, estado,
         tokens_reservados, tokens_entrada, tokens_salida, duracion_ms, uso_reportado, costo_usd,
         precio_entrada_usd_millon, precio_salida_usd_millon, registrado_en)
      select ('e4000000-0000-4000-8000-0000000000' || entry.suffix)::uuid,
        'a0000000-0000-4000-8000-000000000001', entry.use_case, 'deepseek', 'synthetic-retired',
        2, 'success', 500, 30, 20, 400, true, 0.000170000, 3, 4, '2026-01-07T09:00:00Z'
      from (values
        ('11', 'extract_activity'), ('12', 'estimate_duration'), ('13', 'explain_risk'),
        ('14', 'explain_replan'), ('15', 'propose_subtasks'), ('16', 'onboarding_setup')
      ) as entry (suffix, use_case);
      insert into dominio.transiciones_ia
        (id, uso_origen_id, uso_destino_id, caso, proveedor_origen, proveedor_destino, motivo)
      values ('e5000000-0000-4000-8000-000000000011', 'e4000000-0000-4000-8000-000000000011',
        'e4000000-0000-4000-8000-000000000012', 'extract_activity', 'deepseek', 'openai',
        'invalid_output');
      insert into dominio.sin_respuesta_ia (id, caso, motivo) values
        ('e3000000-0000-4000-8000-000000000011', 'propose_subtasks', 'budget_exhausted');
    `,
    // Los proveedores y las rutas del asistente y de la configuración inicial pasan a
    // configuracion_ia. El respaldo de cada ruta, las transiciones, las consultas sin respuesta,
    // las sugerencias y las rutas sin pantalla salen. uso_ia se compara entera.
    removes: [
      "dominio.proveedores_ia",
      "dominio.rutas_ia",
      "dominio.rutas_ia.proveedor_alterno_id",
      "dominio.rutas_ia.modelo_alterno_id",
      "dominio.rutas_ia.tiempo_limite_alterno_ms",
      "dominio.rutas_ia.maximo_salida_alterno_tokens",
      "dominio.rutas_ia.precio_entrada_alterno_usd_millon",
      "dominio.rutas_ia.precio_salida_alterno_usd_millon",
      "dominio.transiciones_ia",
      "dominio.sin_respuesta_ia",
      "dominio.sugerencias_asistente",
    ],
    relocated: {
      "dominio.proveedores_ia": `
        select id, clave as proveedor, clave_cifrada, habilitado, actualizado_en
        from dominio.configuracion_ia where tipo = 'provider'`,
      "dominio.rutas_ia": `
        select usage.clave as caso, provider.id as proveedor_id, usage.modelo_id,
          usage.tiempo_limite_ms, usage.maximo_salida_tokens, usage.presupuesto_diario_tokens,
          usage.habilitado, usage.actualizado_en, usage.precio_entrada_usd_millon,
          usage.precio_salida_usd_millon
        from dominio.configuracion_ia usage
        join dominio.configuracion_ia provider
          on provider.clave = usage.proveedor_clave and provider.tipo = 'provider'
        where usage.tipo = 'use'`,
    },
    deletedRows: { "dominio.rutas_ia": "caso not in ('assistant_chat', 'onboarding_setup')" },
    verify: async (db) => {
      const stored = await db.query<{ provider: SeededProvider; key: Buffer }>(
        `select clave as provider, clave_cifrada as key from dominio.configuracion_ia
         where tipo = 'provider' order by clave`,
      );
      // Copiadas sin volver a cifrar y una sola vez cada una.
      expect(stored.rows.map((row) => [row.provider, row.key.toString("hex")])).toEqual(
        Object.entries(ENCRYPTED_AI_KEYS),
      );
      expect(
        stored.rows.map((row) => [row.provider, AI_CIPHER.decrypt(row.provider, row.key)]),
      ).toEqual(Object.entries(AI_API_KEYS));
      const rows = await db.query(
        "select clave, tipo from dominio.configuracion_ia order by tipo, clave",
      );
      expect(rows.rows.map((row) => `${row.tipo}:${row.clave}`)).toEqual([
        "provider:anthropic",
        "provider:deepseek",
        "provider:openai",
        "use:assistant_chat",
        "use:onboarding_setup",
      ]);
      const usage = await db.query<{ useCase: string; rows: number }>(
        `select caso as "useCase", count(*)::int as rows from dominio.uso_ia
         where caso = any($1) group by caso order by caso`,
        [RETIRED_AI_USE_CASES],
      );
      expect(usage.rows).toEqual(RETIRED_AI_USE_CASES.map((useCase) => ({ useCase, rows: 1 })));
    },
  },
  {
    name: "T6: se retiran las tablas de riesgo y de trabajo sin asignar",
    // Otra cuenta con un plan activo ya comprobado, un bloque, un aviso de riesgo leído con su
    // envío y su propio enfriamiento. Todo eso evita repetir o perder avisos y debe quedar igual,
    // aunque cuelgue de las mismas filas que lo que se retira.
    seed: `
      update dominio.preferencias_avisos
      set enfriamiento_riesgo_minutos = 600, version = 2, actualizado_en = '2026-01-04T00:00:00Z'
      where usuario_id = 'a0000000-0000-4000-8000-000000000003';
      insert into dominio.planes
        (id, usuario_id, estado, version_algoritmo, revision_origen, fecha_desde, fecha_hasta,
         sesion_minima, sesion_maxima, maximo_diario, creado_en, aplicado_en,
         riesgo_revision_comprobada, riesgo_comprobar_en, version)
      values ('b7000000-0000-4000-8000-0000000000e1', 'a0000000-0000-4000-8000-000000000003',
        'active', 'synthetic-2', 7, '2026-01-12', '2026-01-19', 20, 60, 120,
        '2026-01-12T01:00:00.654321Z', '2026-01-12T02:00:00.123456Z', 6,
        '2026-01-12T02:15:00.987654Z', 4);
      insert into dominio.bloques_plan
        (id, usuario_id, plan_id, actividad_id, inicia_en, termina_en, bloqueado)
      values ('b8000000-0000-4000-8000-0000000000e1', 'a0000000-0000-4000-8000-000000000003',
        'b7000000-0000-4000-8000-0000000000e1', 'b1000000-0000-4000-8000-0000000000e1',
        '2026-01-13T10:00:00Z', '2026-01-13T10:45:00Z', true);
      insert into dominio.notificaciones
        (id, usuario_id, tipo, plan_id, actividad_id, leida_en, version, creada_en)
      values ('c3000000-0000-4000-8000-0000000000e1', 'a0000000-0000-4000-8000-000000000003',
        'risk_alert', 'b7000000-0000-4000-8000-0000000000e1',
        'b1000000-0000-4000-8000-0000000000e1', '2026-01-12T03:00:00Z', 2,
        '2026-01-12T02:01:00.112233Z');
      insert into dominio.dispositivos_push (usuario_id, id, plataforma, token_cifrado)
      values ('a0000000-0000-4000-8000-000000000003', 'c4000000-0000-4000-8000-0000000000e1',
        'android', '\\x05ee');
      insert into dominio.envios_push
        (id, usuario_id, dispositivo_id, notificacion_id, estado, intentos, disponible_en)
      values ('c5000000-0000-4000-8000-0000000000e1', 'a0000000-0000-4000-8000-000000000003',
        'c4000000-0000-4000-8000-0000000000e1', 'c3000000-0000-4000-8000-0000000000e1',
        'pending', 1, '2026-01-12T07:00:00Z');
      insert into dominio.riesgos_plan
        (usuario_id, plan_id, actividad_id, minutos_restantes, minutos_capacidad, minutos_margen,
         nivel, razones)
      values ('a0000000-0000-4000-8000-000000000003', 'b7000000-0000-4000-8000-0000000000e1',
        'b1000000-0000-4000-8000-0000000000e1', 60, 45, -15, 'high', '{capacity_deficit}');
      insert into dominio.riesgos_actuales
        (usuario_id, actividad_id, plan_id, revision_origen, version_algoritmo,
         minutos_restantes, minutos_capacidad, minutos_margen, nivel, razones, nivel_cambio_en,
         calculado_en)
      values ('a0000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-0000000000e1',
        'b7000000-0000-4000-8000-0000000000e1', 6, 'synthetic-2', 60, 45, -15, 'high',
        '{capacity_deficit}', '2026-01-12T02:00:00Z', '2026-01-12T02:00:30Z');
      insert into dominio.trabajo_no_asignado (usuario_id, plan_id, actividad_id, minutos, razon)
      values ('a0000000-0000-4000-8000-000000000003', 'b7000000-0000-4000-8000-0000000000e1',
        'b1000000-0000-4000-8000-0000000000e1', 15, 'below_min_session');
    `,
    // Sin traspaso: el riesgo se vuelve a calcular y los planes conservan su última comprobación.
    removes: ["dominio.riesgos_plan", "dominio.riesgos_actuales", "dominio.trabajo_no_asignado"],
  },
  {
    name: "T7: el envío push pasa al aviso y salen la cola push y la bandeja de salida",
    seed: PUSH_SEED,
    removes: [
      "dominio.envios_push",
      "dominio.bandeja_salida",
      "dominio.notificaciones.evento_salida_id",
    ],
    // Los avisos que crea desde la bandeja de salida se comprueban aparte.
    intendedChanges: (_expected, actual) => {
      const notices = actual["dominio.notificaciones"];
      if (!notices) throw new Error("Missing notifications");
      notices.rows = notices.rows.filter((row) => !DELIVERED_BY_0074.includes(String(row.plan_id)));
    },
    verify: async (db) => {
      const ids = Object.keys(EXPECTED_PUSH).map(Number);
      expect(await pushState(db, ids.map(pushNotice))).toEqual(
        Object.fromEntries(ids.map((id) => [pushNotice(id), EXPECTED_PUSH[id]])),
      );
      // Los de la semilla común y el de T6: el arrendado, el ya enviado y el pendiente.
      const seeded = (suffix: string) => `c3000000-0000-4000-8000-0000000000${suffix}`;
      const earlier = await pushState(db, ["01", "02", "03", "04", "e1"].map(seeded));
      expect(earlier).toMatchObject({
        [seeded("01")]: push(null),
        [seeded("02")]: { state: "sending", attempts: 2, lease: "2026-01-09 00:05:00+00" },
        [seeded("03")]: {
          state: "done",
          attempts: 1,
          sentAt: "2026-01-09 23:00:00+00",
          trace: "7",
        },
        [seeded("04")]: push(null),
        [seeded("e1")]: push("pending", 1, utc("07:00:00")),
      });
      // Un evento pendiente no pierde su aviso; solo sale como push si es reciente.
      const created = await db.query(
        `select plan_id as plan, usuario_id as user, tipo as type, leida_en as "readAt",
           version, envio_estado as push, envio_intentos as attempts,
           envio_disponible_en <= now() as ready, left(traza_id, 1) as trace,
           length(span_origen_id) as span
         from dominio.notificaciones where plan_id = any($1::uuid[]) and tipo = 'plan_applied'
         order by plan_id`,
        [[1, 2, 3, 4, 5, 6].map(pushPlan)],
      );
      const notice = (
        plan: number,
        user: string,
        state: string | null,
        trace: string | null = null,
      ) => ({
        plan: pushPlan(plan),
        user,
        type: "plan_applied",
        readAt: null,
        version: 1,
        push: state,
        attempts: 0,
        ready: state === null ? null : true,
        trace,
        span: trace ? 16 : null,
      });
      expect(created.rows).toEqual([
        notice(1, PUSH_USER, "pending"),
        notice(2, PUSH_USER, "pending", "d"),
        notice(3, PUSH_USER, null),
        notice(4, NO_PUSH_USER, null),
      ]);
    },
  },
  {
    name: "T8: el historial de cada reporte pasa a una columna del propio reporte",
    // Las cuatro acciones, sin actor, un detalle anidado, microsegundos, un empate de fecha que
    // decide el identificador y un reporte sin historial.
    seed: `
      insert into autenticacion.usuarios (id, nombre, correo, correo_verificado) values
        ('${HISTORY_ACTOR}', 'Soporte sintético', 'history-actor@example.test', true),
        ('${PLAIN_USER}', 'Cuenta sin rol', 'plain-user@example.test', true);
      insert into dominio.reportes (id, usuario_id, tipo, titulo, descripcion)
      values ('${SILENT_REPORT}', '${PLAIN_USER}', 'account', 'Sin historial', 'Sintético');
      insert into dominio.historial_reportes
        (id, reporte_id, actor_id, accion, detalle, registrado_en) values
        ${[
          historyRow(
            "f4",
            null,
            "status_changed",
            '{"from": "in_review", "to": "closed", "extra": [1, null, "á"]}',
            "10:00:00.000002",
          ),
          historyRow("f2", HISTORY_ACTOR, "assigned", "{}", "09:00:00.123456"),
          historyRow("f9", MAIL_USER, "replied", '{"reply": "Texto"}', "10:00:00.000001"),
          historyRow("f3", MAIL_USER, "created", "{}", "08:00:00"),
          historyRow("f1", HISTORY_ACTOR, "status_changed", "{}", "10:00:00.000001"),
        ]};
    `,
    removes: ["dominio.historial_reportes"],
    relocated: {
      "dominio.historial_reportes": `
        select (entry ->> 'id')::uuid as id, r.id as reporte_id,
          (entry ->> 'actorId')::uuid as actor_id, entry ->> 'action' as accion,
          entry -> 'detail' as detalle, (entry ->> 'recordedAt')::timestamptz as registrado_en
        from dominio.reportes r cross join lateral jsonb_array_elements(r.historial) as entry`,
    },
    verify: async (db) => {
      const result = await db.query<{ id: string; ids: string[]; times: string[] }>(
        `select r.id, coalesce(array_agg(h.entry ->> 'id' order by h.place)
             filter (where h.entry is not null), '{}') as ids,
           coalesce(array_agg(h.entry ->> 'recordedAt' order by h.place)
             filter (where h.entry is not null), '{}') as times
         from dominio.reportes r left join lateral
           jsonb_array_elements(r.historial) with ordinality as h(entry, place) on true
         where r.id = any($1::uuid[]) group by r.id order by r.id`,
        [[HISTORY_REPORT, SILENT_REPORT]],
      );
      expect(result.rows[0]?.ids).toEqual(["f3", "f2", "f1", "f9", "f4"].map(historyId));
      expect(result.rows[0]?.times[1]).toBe("2026-01-09T09:00:00.123456Z");
      expect(result.rows[1]).toEqual({ id: SILENT_REPORT, ids: [], times: [] });
    },
  },
  {
    name: "T9: los correos de recuperación y verificación quedan en una sola tabla",
    seed: mailSeed("recovery") + mailSeed("verification"),
    removes: ["autenticacion.correos_recuperacion", "autenticacion.correos_verificacion"],
    relocated: Object.fromEntries(
      (["recovery", "verification"] as const).map((type) => [
        `autenticacion.correos_${type === "recovery" ? "recuperacion" : "verificacion"}`,
        `select id, usuario_id, contenido_cifrado, estado, intentos, disponible_en, expira_en,
           creado_en, procesado_en, traza_id, span_origen_id
         from autenticacion.correos_autenticacion where tipo = '${type}'`,
      ]),
    ),
    verify: async (db) => {
      for (const type of ["recovery", "verification"] as const)
        for (const { number, state } of MAIL_STATES.filter((mail) => isOpen(mail.state))) {
          const id = mailId(type, number);
          const found = await db.query<{ type: MailType; payload: Buffer }>(
            `select tipo as type, contenido_cifrado as payload
             from autenticacion.correos_autenticacion where id = $1`,
            [id],
          );
          const mail = found.rows[0];
          if (!mail) throw new Error("Missing migrated mail");
          expect(mail.type).toBe(type);
          expect(mailCipher(type).decrypt(id, MAIL_USER, mail.payload)).toBe(mailLink(type, state));
          const other = type === "recovery" ? "verification" : "recovery";
          expect(() => mailCipher(other).decrypt(id, MAIL_USER, mail.payload)).toThrow();
        }
    },
  },
  {
    name: "T11: el rol y la solicitud de eliminación pasan a columnas de la cuenta",
    // Los dos roles con versión y fechas distintas, y una solicitud de cada estado y motivo
    // (la pendiente y la del último administrador ya vienen en la semilla común).
    seed: `
      insert into autenticacion.roles_usuario
        (usuario_id, rol, version, asignado_en, actualizado_en)
      values ('${HISTORY_ACTOR}', 'support', 7, '2026-01-03T04:05:06.000007Z',
        '2026-01-08T09:10:11.000012Z');
      insert into dominio.solicitudes_eliminacion
        (usuario_id, estado, motivo_bloqueo, politica_hash, solicitada_en, ejecutar_en)
      values ('${HISTORY_ACTOR}', 'blocked', 'policy_mismatch', decode(repeat('ef', 32), 'hex'),
        '2026-01-05T00:00:00.000005Z', '2026-01-12T00:00:00.000006Z');
    `,
    removes: ["autenticacion.roles_usuario", "dominio.solicitudes_eliminacion"],
    relocated: {
      "autenticacion.roles_usuario": `
        select id as usuario_id, rol, rol_asignado_en as asignado_en, rol_version as version,
          rol_actualizado_en as actualizado_en
        from autenticacion.usuarios where rol is not null`,
      "dominio.solicitudes_eliminacion": `
        select id as usuario_id, eliminacion_estado as estado,
          eliminacion_motivo_bloqueo as motivo_bloqueo,
          eliminacion_politica_hash as politica_hash,
          eliminacion_solicitada_en as solicitada_en, eliminacion_ejecutar_en as ejecutar_en
        from autenticacion.usuarios where eliminacion_estado is not null`,
    },
    verify: async (db) => {
      const plain = await db.query(
        `select rol, rol_version, rol_asignado_en, rol_actualizado_en, eliminacion_estado,
           eliminacion_motivo_bloqueo, eliminacion_politica_hash, eliminacion_solicitada_en,
           eliminacion_ejecutar_en
         from autenticacion.usuarios where id = $1`,
        [PLAIN_USER],
      );
      expect(Object.values(plain.rows[0] ?? {})).toEqual([null, 0, ...Array(7).fill(null)]);
    },
  },
  {
    name: "T12: el perfil y el planificador pasan a la cuenta y los avisos a las preferencias",
    // Cada columna con un valor propio y las dos situaciones de cada estado: configuración
    // inicial terminada y pendiente, planificador con un intento al día, con uno atrasado y sin
    // ninguno, y enfriamientos menores y mayores que el predeterminado. El nombre del panel
    // solo cambia desde el perfil.
    seed: `
      update dominio.perfiles_usuario set nombre = 'Admin Renombrado', avatar = 'avatar-fox',
        version = 6, creado_en = '2025-12-31T01:02:03.000004Z',
        actualizado_en = '2026-01-05T06:07:08.000009Z'
      where usuario_id = 'a0000000-0000-4000-8000-000000000002';
      update dominio.revisiones_planificacion set revision = 4321
      where usuario_id = 'a0000000-0000-4000-8000-000000000002';
      insert into dominio.planificacion_automatica (usuario_id, revision, fecha, intentado_en)
      values ('a0000000-0000-4000-8000-000000000003', 999, '2025-11-30',
        '2025-11-30T23:59:59.999999Z');
      update dominio.preferencias_avisos set actualizado_en = '2026-01-04T04:05:06.000007Z',
        enfriamiento_riesgo_minutos = 10080, anticipacion_plazo_minutos = 15,
        anticipacion_bloque_minutos = 120, version = 11
      where usuario_id = 'a0000000-0000-4000-8000-000000000002';
    `,
    removes: [
      "dominio.perfiles_usuario",
      "dominio.revisiones_planificacion",
      "dominio.planificacion_automatica",
      "dominio.preferencias_avisos",
    ],
    relocated: {
      "dominio.perfiles_usuario": `
        select id as usuario_id, nombre, idioma, zona_horaria, perfil_version as version,
          perfil_creado_en as creado_en, perfil_actualizado_en as actualizado_en, avatar,
          configuracion_inicial_en
        from autenticacion.usuarios`,
      "dominio.revisiones_planificacion": `
        select id as usuario_id, revision_planificacion as revision
        from autenticacion.usuarios`,
      "dominio.planificacion_automatica": `
        select id as usuario_id, plan_automatico_revision as revision,
          plan_automatico_fecha as fecha, plan_automatico_intentado_en as intentado_en
        from autenticacion.usuarios where plan_automatico_intentado_en is not null`,
      "dominio.preferencias_avisos": `
        select usuario_id, anticipacion_plazo_minutos, anticipacion_bloque_minutos,
          enfriamiento_riesgo_minutos, avisos_version as version,
          avisos_actualizado_en as actualizado_en
        from dominio.preferencias_usuario`,
    },
    // El avatar de la cuenta deja de ser el transporte vacío del registro: es el del perfil.
    // El resto de la cuenta, incluidos su nombre y actualizado_en, se compara tal cual.
    intendedChanges: (expected, actual) => {
      const avatars = new Map(
        (actual["dominio.perfiles_usuario"]?.rows ?? []).map((row) => [row.usuario_id, row.avatar]),
      );
      for (const row of expected["autenticacion.usuarios"]?.rows ?? [])
        row.avatar = avatars.get(row.id);
    },
    verify: async (db) => {
      const planner = await db.query(
        `select id::text, plan_automatico_revision::text as revision,
           plan_automatico_fecha::text as day, avatar, nombre
         from autenticacion.usuarios where id::text like 'a0000000-0000-4000-8000-00000000000%'
         order by id`,
      );
      expect(planner.rows).toEqual([
        {
          id: "a0000000-0000-4000-8000-000000000001",
          revision: "2",
          day: "2026-01-08",
          avatar: "avatar-owl",
          nombre: "Estudiante Sintético",
        },
        {
          id: "a0000000-0000-4000-8000-000000000002",
          revision: null,
          day: null,
          avatar: "avatar-fox",
          nombre: "Admin Renombrado",
        },
        {
          id: "a0000000-0000-4000-8000-000000000003",
          revision: "999",
          day: "2025-11-30",
          avatar: "avatar-coffee-cup",
          nombre: "Baja Sintética",
        },
      ]);
    },
  },
  {
    name: "T13: el latido del worker deja de guardarse y se protege la configuración de IA",
    // La semilla común ya deja una señal guardada. La configuración se compara entera en T5.
    removes: ["dominio.latido_procesos"],
    verify: async (db) => {
      const columns = await db.query<{ column: string }>(
        `select column_name as column from information_schema.column_privileges
         where grantee = 'notesia_app' and table_schema = 'dominio'
           and table_name = 'configuracion_ia' and privilege_type = 'UPDATE' order by 1`,
      );
      const protectedColumns = columns.rows.filter((row) =>
        ["clave", "tipo", "id"].includes(row.column),
      );
      expect(protectedColumns).toEqual([]);
      expect(columns.rows).toHaveLength(10);
    },
  },
  {
    name: "T10: los textos legales van en el código y la cuenta guarda la última decisión",
    // Todo aceptado, IA revocada, revocada y aceptada otra vez, sin decisión de IA, sin ninguna
    // decisión (cuenta 5), orden contrario a las fechas y decisiones sobre otros textos.
    seed: consentSeed(),
    removes: ["dominio.documentos_privacidad", "dominio.consentimientos"],
    verify: async (db) => {
      expect(await consentColumnsByAccount(db)).toEqual(EXPECTED_CONSENTS);
      const privacy = createPrivacyRepository(db as unknown as Pool);
      const ai = createAiRepository(db as unknown as Pool);
      const access = [];
      for (const number of [1, 2, 3, 4, 5, 6])
        access.push([
          await privacy.missingRequired(consentUser(number), "es"),
          await ai.hasCurrentConsent(consentUser(number)),
        ]);
      // La privacidad y el permiso de IA vigentes son la versión 2: lo traspasado se conserva,
      // pero ya no basta para usar la app ni la IA.
      expect(access).toEqual(access.map(() => [true, false]));
      expect(
        (await privacy.currentConsents(consentUser(2))).map((consent) => ({
          ...consent,
          recordedAt: consent.recordedAt.toISOString(),
        })),
      ).toEqual(
        (
          [
            ["ai", "revoked", 4],
            ["privacy", "accepted", 2],
            ["terms", "accepted", 1],
          ] as const
        ).map(([type, decision, second]) => ({
          id: legalDocument(type).id,
          documentId: legalDocument(type).id,
          type,
          version: 1,
          language: "es",
          decision,
          recordedAt: `2026-02-01T00:00:0${second}.000Z`,
        })),
      );
    },
  },
  {
    name: "T14: se retira la caché de claves de idempotencia",
    // La semilla común deja una respuesta guardada y una petición abandonada, ambas antiguas.
    // Solo eran respuestas de corta duración: no se copian.
    removes: ["dominio.claves_idempotencia"],
  },
  {
    name: "T18: se retira el segundo factor del administrador",
    // Solo eran el secreto y los códigos de acceso: no se copian a ningún sitio.
    removes: [
      "autenticacion.segundos_factores",
      "autenticacion.usuarios.segundo_factor_habilitado",
      "autenticacion.usuarios.segundo_factor_activado_en",
    ],
  },
];
