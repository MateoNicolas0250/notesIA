import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertApprovedLocalDatabase,
  createActivityRepository,
  createAiContextRepository,
  createAiRepository,
  createAvailabilityRepository,
  createCalendarEventRepository,
  createNotificationPreferenceRepository,
  createNotificationRepository,
  createNotificationSchedulerRepository,
  createPlanRepository,
  createPreferenceRepository,
  createPrivacyRepository,
  createProfileRepository,
  type DatabaseTargetIdentity,
  databaseTargetIdentitySql,
} from "@notesia/db";
import { Client, Pool } from "pg";
import { createApp } from "./app";
import { createAuth } from "./auth/create-auth";
import { createAiGateway } from "./modules/ai/gateway";
import { acceptCurrentDocuments } from "./test-consent";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for backend flow tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Backend flow tests require local notesia_dev credentials");

const testName = `notesia_flow_test_${crypto.randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(local);
testUrl.pathname = `/${testName}`;
const admin = new Client({
  host: "127.0.0.1",
  port: Number(local.port || 5432),
  user: "postgres",
  database: "postgres",
});
const documentIds = {
  terms: crypto.randomUUID(),
  privacy: crypto.randomUUID(),
  ai: crypto.randomUUID(),
};
const fixedNow = new Date("2026-09-24T12:00:00.000Z");
let seed: Pool | undefined;
let runtime: Pool | undefined;
let app: ReturnType<typeof createApp>;
let created = false;

beforeAll(async () => {
  await admin.connect();
  const target = await admin.query<DatabaseTargetIdentity>(databaseTargetIdentitySql);
  if (!target.rows[0]) throw new Error("Backend flow database could not be identified");
  assertApprovedLocalDatabase(target.rows[0], "postgres", process.env);
  await admin.query(`CREATE DATABASE "${testName}"`);
  created = true;
  seed = new Pool({ host: "127.0.0.1", port: 5432, user: "postgres", database: testName });
  const migrations = join(import.meta.dir, "../../../packages/db/migrations");
  for (const file of readdirSync(migrations)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort())
    await seed.query(readFileSync(join(migrations, file), "utf8"));
  await seed.query(
    `INSERT INTO dominio.documentos_privacidad
       (id, tipo, version, idioma, contenido, publicado_en)
     VALUES ($1, 'terms', 1, 'es', 'Términos sintéticos de prueba', now()),
            ($2, 'privacy', 1, 'es', 'Privacidad sintética de prueba', now()),
            ($3, 'ai', 1, 'es', 'IA sintética de prueba', now())`,
    [documentIds.terms, documentIds.privacy, documentIds.ai],
  );
  const auth = createAuth({
    databaseUrl: testUrl.toString(),
    secret: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
    baseURL: "http://127.0.0.1:3000",
    allowSignUp: true,
    allowUnverifiedEmailForTests: true,
    rateLimitEnabled: false,
  });
  runtime = auth.pool;
  const getSession = (headers: Headers) => auth.auth.api.getSession({ headers });
  const profiles = createProfileRepository(runtime);
  const preferences = createPreferenceRepository(runtime);
  const activities = createActivityRepository(runtime);
  const availability = createAvailabilityRepository(runtime);
  const events = createCalendarEventRepository(runtime);
  const plans = createPlanRepository(runtime);
  const ai = createAiRepository(runtime);
  app = createApp(
    async () => {},
    auth.auth.handler,
    { getSession, profiles, preferences },
    { getSession, activities, profiles },
    undefined,
    undefined,
    { getSession, availability, events, profiles },
    {
      getSession,
      plans,
      preferences,
      activities,
      availability,
      events,
      profiles,
      now: () => fixedNow,
    },
    undefined,
    undefined,
    {
      getSession,
      notifications: createNotificationRepository(runtime),
      preferences: createNotificationPreferenceRepository(runtime),
    },
    { getSession, privacy: createPrivacyRepository(runtime) },
    undefined,
    { getSession, gateway: createAiGateway(ai, null), context: createAiContextRepository(runtime) },
  );
});

afterAll(async () => {
  await runtime?.end();
  await seed?.end();
  if (created) await admin.query(`DROP DATABASE "${testName}" WITH (FORCE)`);
  await admin.end();
});

test("a student can consent, plan, work, see risk and revoking AI blocks the app", async () => {
  const registration = await app.request("/v1/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
    body: JSON.stringify({
      name: "Estudiante",
      email: `flow-${crypto.randomUUID()}@example.test`,
      password: "BackendFlowPassword2026!",
    }),
  });
  expect(registration.status).toBe(200);
  const cookie = registration.headers.get("set-cookie")?.split(";")[0] ?? "";
  expect(cookie).toBeTruthy();
  const headers = { cookie, "content-type": "application/json" };
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers, body: JSON.stringify(body) });

  const documents = await app.request("/v1/privacy/documents?language=es");
  expect(documents.status).toBe(200);
  expect((await documents.json()) as unknown[]).toHaveLength(3);
  const turn = () => post("/v1/ai/assistant/turns", { message: "Resolver ejercicios de cálculo" });
  expect((await turn()).status).toBe(403);
  for (const documentId of Object.values(documentIds)) {
    const consent = await post("/v1/me/consents", { documentId });
    expect(consent.status).toBe(200);
  }
  expect(await (await turn()).json()).toEqual({ kind: "manual", reason: "not_configured" });

  const profile = await app.request("/v1/me/profile", {
    method: "PATCH",
    headers,
    body: JSON.stringify({
      displayName: "Estudiante",
      language: "es",
      timeZone: "America/Guayaquil",
      version: 1,
    }),
  });
  expect(profile.status).toBe(200);
  const activityId = crypto.randomUUID();
  expect(
    (
      await post("/v1/activities", {
        id: activityId,
        kind: "academic_task",
        title: "Resolver ejercicios",
        description: null,
        priority: "high",
        startAfterAt: null,
        deadlineAt: "2026-09-28T18:00:00.000Z",
        estimatedMinutes: 120,
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await post("/v1/availability-rules", {
        id: crypto.randomUUID(),
        weekday: 1,
        startMinute: 540,
        endMinute: 720,
      })
    ).status,
  ).toBe(201);

  const preview = await post("/v1/plans/preview", {
    id: crypto.randomUUID(),
    from: "2026-09-28",
    through: "2026-09-29",
  });
  expect(preview.status).toBe(201);
  const draft = (await preview.json()) as {
    id: string;
    version: number;
    blocks: Array<{ activityId: string; startsAt: string; endsAt: string }>;
  };
  expect(draft.blocks).toHaveLength(2);
  expect(draft).not.toHaveProperty("unscheduled");
  expect(draft).not.toHaveProperty("risk");
  expect(draft.blocks.every((block) => block.activityId === activityId)).toBe(true);
  expect(
    draft.blocks.reduce(
      (minutes, block) => minutes + (Date.parse(block.endsAt) - Date.parse(block.startsAt)) / 60000,
      0,
    ),
  ).toBe(120);
  const apply = await post(`/v1/plans/${draft.id}/apply`, { version: draft.version });
  expect(apply.status).toBe(200);
  // Aplicar no genera avisos: llegan los recordatorios del plazo y del primer bloque.
  const listNotices = async () => {
    const response = await app.request("/v1/notifications", { headers: { cookie } });
    expect(response.status).toBe(200);
    return ((await response.json()) as { items: Array<{ type: string; planId: string | null }> })
      .items;
  };
  expect(await listNotices()).toEqual([]);
  if (!runtime) throw new Error("Missing runtime pool");
  const remindAt = new Date("2026-09-28T13:50:00.000Z");
  expect(await createNotificationSchedulerRepository(runtime).processDue(remindAt)).toBe(2);
  expect((await listNotices()).map((item) => [item.type, item.planId]).sort()).toEqual([
    ["block_reminder", draft.id],
    ["deadline_reminder", null],
  ]);
  const unread = async () =>
    (await app.request("/v1/notifications/unread-count", { headers: { cookie } })).json();
  expect(await unread()).toEqual({ count: 2 });
  const readAll = await post("/v1/notifications/read-all", { until: remindAt.toISOString() });
  expect(readAll.status).toBe(200);
  expect(await readAll.json()).toEqual({ count: 0 });
  expect(await unread()).toEqual({ count: 0 });
  const foreignRegistration = await app.request("/v1/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
    body: JSON.stringify({
      name: "Otra estudiante",
      email: `flow-other-${crypto.randomUUID()}@example.test`,
      password: "BackendFlowPassword2026!",
    }),
  });
  expect(foreignRegistration.status).toBe(200);
  const foreignCookie = foreignRegistration.headers.get("set-cookie")?.split(";")[0] ?? "";
  await acceptCurrentDocuments(app.request, foreignCookie);
  expect(
    (await app.request(`/v1/plans/${draft.id}`, { headers: { cookie: foreignCookie } })).status,
  ).toBe(404);
  expect(
    (await app.request(`/v1/activities/${activityId}`, { headers: { cookie: foreignCookie } }))
      .status,
  ).toBe(404);
  expect(
    await (await app.request("/v1/notifications", { headers: { cookie: foreignCookie } })).json(),
  ).toMatchObject({ items: [] });

  const worked = await app.request(`/v1/activities/${activityId}/progress`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ version: 1, mutationId: crypto.randomUUID(), progressPercent: 25 }),
  });
  expect(worked.status).toBe(200);
  const risk = await app.request("/v1/risk-assessments?from=2026-09-28&through=2026-09-29", {
    headers: { cookie },
  });
  expect(risk.status).toBe(200);
  expect(await risk.json()).toMatchObject({ risk: [{ activityId, remainingMinutes: 90 }] });

  const revoked = await post("/v1/me/consents/ai/revoke", {});
  expect(revoked.status).toBe(200);
  expect((await revoked.json()).decision).toBe("revoked");
  // El documento de IA es obligatorio como los términos: revocarlo bloquea la app.
  const blocked = await post("/v1/plans/preview", {
    id: crypto.randomUUID(),
    from: "2026-09-28",
    through: "2026-09-29",
  });
  expect(blocked.status).toBe(403);
  expect(await blocked.json()).toMatchObject({ code: "CONSENT_REQUIRED" });
});
