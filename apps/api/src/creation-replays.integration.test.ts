import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  type AdminRateLimiter,
  type AdminRepository,
  createActivityRepository,
  createAnnouncementRepository,
  createAvailabilityRepository,
  createCalendarEventRepository,
  createPrivacyRepository,
  createProfileRepository,
  createPushDeviceRepository,
  createPushTokenCipher,
  createReportRepository,
  createSubtaskRepository,
} from "@notesia/db";
import { createApp } from "./app";
import { createAuth } from "./auth/create-auth";
import { acceptCurrentDocuments } from "./test-consent";

const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) throw new Error("DATABASE_URL is required for local integration tests");
const testUrl = new URL(sourceUrl);
if (
  !["127.0.0.1", "localhost", "::1"].includes(testUrl.hostname) ||
  testUrl.pathname !== "/notesia_dev"
)
  throw new Error("Creation replay tests only run against local notesia_dev credentials");

const origin = "http://127.0.0.1:3000";
const { auth, pool } = createAuth({
  databaseUrl: testUrl.toString(),
  secret: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
  baseURL: origin,
  allowSignUp: true,
  allowUnverifiedEmailForTests: true,
  rateLimitEnabled: false,
});
const getSession = (headers: Headers) => auth.api.getSession({ headers });
const profiles = createProfileRepository(pool);
const activities = createActivityRepository(pool);
const events = createCalendarEventRepository(pool);
const app = createApp(
  async () => {},
  auth.handler,
  undefined,
  { getSession, activities, profiles },
  { getSession, activities, subtasks: createSubtaskRepository(pool) },
  { getSession, events, profiles },
  { getSession, availability: createAvailabilityRepository(pool), events, profiles },
  undefined,
  undefined,
  { getSession, privacy: createPrivacyRepository(pool) },
  {
    getSession,
    // La autorización del panel se prueba aparte; la creación usa el repositorio real.
    admin: {
      staffRole: async () => "admin" as const,
      hasFreshStaffSession: async () => true,
    } as unknown as AdminRepository,
    reports: createReportRepository(pool),
    announcements: createAnnouncementRepository(pool),
    rateLimiter: {
      check: async () => ({ allowed: true, retryAfterSeconds: 1 }),
    } as AdminRateLimiter,
    verifyPassword: async () => true,
    allowedOrigin: origin,
  },
  undefined,
  undefined,
  {
    getSession,
    devices: createPushDeviceRepository(pool),
    cipher: createPushTokenCipher(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
    ),
  },
);

const email = `creation-replay-${crypto.randomUUID()}@example.test`;
let cookie = "";
const announcementIds: string[] = [];

beforeAll(async () => {
  const response = await app.request("/v1/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ name: "Estudiante", email, password: "CreationReplay2026!" }),
  });
  expect(response.status).toBe(200);
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  await acceptCurrentDocuments(app.request, cookie);
});

afterAll(async () => {
  await pool.query("DELETE FROM dominio.anuncios WHERE id = ANY($1::uuid[])", [announcementIds]);
  await pool.query("DELETE FROM autenticacion.usuarios WHERE correo = $1", [email]);
  await pool.end();
});

function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method,
    headers: {
      cookie,
      origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const activityBody = () => ({
  id: crypto.randomUUID(),
  kind: "personal",
  title: "Cálculo",
  description: null,
  priority: "medium",
  startAfterAt: null,
  deadlineAt: null,
  estimatedMinutes: null,
});

test("una solicitud que aún envía Idempotency-Key se atiende igual que sin ella", async () => {
  // Una clave que no es un UUID tampoco se rechaza.
  const invalid = await send("POST", "/v1/activities", activityBody(), {
    "Idempotency-Key": "no-es-un-uuid",
  });
  expect(invalid.status).toBe(201);

  // La misma clave con otros datos es otra solicitud.
  const key = { "Idempotency-Key": crypto.randomUUID() };
  const first = activityBody();
  expect((await send("POST", "/v1/activities", first, key)).status).toBe(201);
  const second = activityBody();
  expect((await send("POST", "/v1/activities", second, key)).status).toBe(201);
  // Repetir responde lo mismo que sin cabecera: no se guarda ninguna respuesta.
  expect((await send("POST", "/v1/activities", second, key)).status).toBe(200);

  const deviceId = crypto.randomUUID();
  const registered = await send("POST", "/v1/me/push-devices", {
    id: deviceId,
    platform: "android",
    token: `test-push-${crypto.randomUUID()}`,
  });
  expect(registered.status).toBe(200);
  const deleteKey = { "Idempotency-Key": crypto.randomUUID() };
  const remove = () => send("DELETE", `/v1/me/push-devices/${deviceId}`, undefined, deleteKey);
  expect((await remove()).status).toBe(204);
  expect((await remove()).status).toBe(404);
});

type Creation = {
  name: string;
  table: string;
  path: () => Promise<string> | string;
  body: () => Record<string, unknown>;
  change: Record<string, unknown>;
  /** Columna que prueba que repetir con otros datos no reescribe la fila. */
  column: string;
  original: unknown;
  /** Lo que responde hoy: la misma solicitud y el mismo id con otros datos. */
  identical: [number, string | null];
  changed: [number, string | null];
};

const creations: Creation[] = [
  {
    name: "una actividad",
    table: "dominio.actividades",
    path: () => "/v1/activities",
    body: activityBody,
    change: { title: "Física" },
    column: "titulo",
    original: "Cálculo",
    identical: [200, null],
    changed: [409, "ACTIVITY_CONFLICT"],
  },
  {
    name: "una subtarea",
    table: "dominio.subtareas",
    path: async () => {
      const parent = activityBody();
      expect((await send("POST", "/v1/activities", parent)).status).toBe(201);
      return `/v1/activities/${parent.id}/subtasks`;
    },
    body: () => ({ id: crypto.randomUUID(), title: "Leer", estimatedMinutes: 30 }),
    change: { title: "Resumir" },
    column: "titulo",
    original: "Leer",
    identical: [200, null],
    changed: [409, "SUBTASK_CONFLICT"],
  },
  {
    name: "una hora ocupada",
    table: "dominio.eventos_calendario",
    path: () => "/v1/calendar-events",
    body: () => ({
      id: crypto.randomUUID(),
      kind: "class",
      title: "Clase",
      description: null,
      startsAt: "2099-03-02T14:00:00.000Z",
      endsAt: "2099-03-02T15:00:00.000Z",
      timeZone: "America/Bogota",
    }),
    change: { title: "Trabajo" },
    column: "titulo",
    original: "Clase",
    identical: [200, null],
    changed: [409, "EVENT_CONFLICT"],
  },
  {
    name: "una regla de disponibilidad",
    table: "dominio.reglas_disponibilidad",
    path: () => "/v1/availability-rules",
    body: () => ({ id: crypto.randomUUID(), weekday: 2, startMinute: 480, endMinute: 600 }),
    change: { endMinute: 660 },
    column: "minuto_fin",
    original: 600,
    identical: [200, null],
    changed: [409, "VERSION_CONFLICT"],
  },
  {
    name: "un reporte",
    table: "dominio.reportes",
    path: () => "/v1/reports",
    body: () => ({
      id: crypto.randomUUID(),
      type: "bug",
      title: "No abre",
      description: "La pantalla queda en blanco.",
      context: { platform: "android", osVersion: "15", appVersion: "1.0.0" },
    }),
    change: { title: "Otro título" },
    column: "titulo",
    original: "No abre",
    identical: [201, null],
    // Responde como creado, pero devuelve y conserva el reporte original.
    changed: [201, null],
  },
  {
    name: "un aviso del equipo",
    table: "dominio.anuncios",
    path: () => "/v1/admin/announcements",
    body: () => {
      const id = crypto.randomUUID();
      announcementIds.push(id);
      return { id, title: "Aviso", body: "Mensaje sintético.", recipientEmail: email };
    },
    change: { title: "Otro aviso" },
    column: "titulo",
    original: "Aviso",
    identical: [201, null],
    changed: [409, "CONFLICT"],
  },
];

for (const creation of creations)
  test(`repetir la creación de ${creation.name} con el mismo id no crea otra fila`, async () => {
    const path = await creation.path();
    const body = creation.body();
    const first = await send("POST", path, body);
    expect(first.status).toBe(201);
    const created = (await first.json()) as Record<string, unknown>;

    const identical = await send("POST", path, body);
    const identicalBody = (await identical.json()) as Record<string, unknown>;
    expect([identical.status, identicalBody.code ?? null]).toEqual(creation.identical);
    expect(identicalBody).toEqual(created);

    const changed = await send("POST", path, { ...body, ...creation.change });
    const changedBody = (await changed.json()) as Record<string, unknown>;
    expect([changed.status, changedBody.code ?? null]).toEqual(creation.changed);
    if (changed.ok) expect(changedBody).toEqual(created);

    const rows = await pool.query(
      `SELECT ${creation.column} AS value FROM ${creation.table} WHERE id = $1`,
      [body.id],
    );
    expect(rows.rows).toEqual([{ value: creation.original }]);
    if (creation.table === "dominio.reportes") {
      const history = await pool.query(
        "SELECT jsonb_array_length(historial) AS entries FROM dominio.reportes WHERE id = $1",
        [body.id],
      );
      expect(history.rows).toEqual([{ entries: 1 }]);
    }
    if (creation.table === "dominio.anuncios") {
      const notices = await pool.query(
        "SELECT count(*)::integer AS count FROM dominio.notificaciones WHERE anuncio_id = $1",
        [body.id],
      );
      expect(notices.rows).toEqual([{ count: 1 }]);
    }
  });
