import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { createAdminRepository } from "./admin-repository";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for admin health integration tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Admin health tests require local notesia_dev credentials");

const name = `notesia_admin_health_test_${crypto.randomUUID().replaceAll("-", "")}`;
const url = new URL(local);
url.pathname = `/${name}`;
const admin = new Client({
  host: "127.0.0.1",
  port: Number(local.port || 5432),
  user: "postgres",
  database: "postgres",
});
let seed: Pool;
let runtime: Pool;
const usageIds: string[] = [];

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  seed = new Pool({
    host: "127.0.0.1",
    port: Number(local.port || 5432),
    user: "postgres",
    database: name,
  });
  const migrations = join(import.meta.dir, "../migrations");
  for (const file of readdirSync(migrations)
    .filter((item) => /^\d{4}_.+\.sql$/.test(item))
    .sort())
    await seed.query(readFileSync(join(migrations, file), "utf8"));
  runtime = new Pool({ connectionString: url.toString() });
});

afterAll(async () => {
  await runtime?.end();
  await seed?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

test("system health aggregates recent AI failures and known cost without private context", async () => {
  const rows = [
    ...["timeout", "error", "timeout", "error", "timeout"].map((status) => ({
      provider: "openai",
      status,
      cost: null,
      age: "1 minute",
    })),
    {
      provider: "openai",
      status: "reserved",
      cost: null,
      age: "1 minute",
    },
    ...["success", "success", "success", "success"].map((status) => ({
      provider: "anthropic",
      status,
      cost: "0.500000000",
      age: "2 minutes",
    })),
    ...["invalid", "invalid", "error", "error", "unknown", "invalid"].map((status) => ({
      provider: "anthropic",
      status,
      cost: null,
      age: "2 minutes",
    })),
    {
      provider: "deepseek",
      status: "success",
      cost: "0.500000000",
      age: "3 minutes",
    },
    {
      provider: "openai",
      status: "success",
      cost: "999.000000000",
      age: "20 minutes",
    },
  ];
  for (const row of rows) {
    const id = crypto.randomUUID();
    usageIds.push(id);
    await seed.query(
      `INSERT INTO dominio.uso_ia
       (id, caso, proveedor, modelo_id, version_instrucciones, estado, tokens_reservados,
        costo_usd, registrado_en)
       VALUES ($1, 'extract_activity', $2, $3, 1, $4, 100, $5, now() - $6::interval)`,
      [id, row.provider, `private-model-${row.provider}`, row.status, row.cost, row.age],
    );
  }

  const health = await createAdminRepository(runtime, "synthetic-auth-secret").systemHealth();
  expect(health.ai).toEqual({
    windowMinutes: 15,
    knownCostUsd: "2.500000000",
    uncostedRequests: 11,
    providers: [
      { provider: "anthropic", requests: 10, successes: 4, unavailable: 2, errors: 6 },
      { provider: "deepseek", requests: 1, successes: 1, unavailable: 0, errors: 0 },
      { provider: "openai", requests: 5, successes: 0, unavailable: 5, errors: 5 },
    ],
  });
  const serialized = JSON.stringify(health);
  expect(serialized).not.toContain("private-model");
  for (const id of usageIds) expect(serialized).not.toContain(id);
});

test("system health counts one push per notification and forgets old failed ones", async () => {
  const userId = crypto.randomUUID();
  const activityId = crypto.randomUUID();
  await seed.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Salud sintética', $2, true)`,
    [userId, `health-${userId}@example.test`],
  );
  await seed.query(
    `INSERT INTO dominio.actividades (id, usuario_id, tipo, titulo, prioridad)
     VALUES ($1, $2, 'academic_task', 'Informe', 'medium')`,
    [activityId, userId],
  );
  const pushes: Array<[state: string | null, available: string, age: string]> = [
    ["pending", "-10 minutes", "1 hour"],
    ["pending", "1 hour", "1 hour"],
    ["sending", "-1 minute", "1 hour"],
    ["dead", "-1 minute", "29 days"],
    ["dead", "-1 minute", "31 days"],
    ["done", "-1 minute", "1 hour"],
    [null, "-1 minute", "1 hour"],
  ];
  for (const [index, [state, available, age]] of pushes.entries())
    await seed.query(
      `INSERT INTO dominio.notificaciones
         (id, usuario_id, tipo, actividad_id, referencia_en, creada_en, envio_estado,
          envio_disponible_en)
       VALUES (gen_random_uuid(), $1, 'deadline_reminder', $2, now() + make_interval(mins => $3),
         now() - $4::interval, $5::text,
         CASE WHEN $5::text IS NOT NULL THEN now() + $6::interval END)`,
      [userId, activityId, index, age, state, available],
    );
  const health = await createAdminRepository(runtime, "synthetic-auth-secret").systemHealth();
  expect(Object.keys(health.queues).sort()).toEqual(["push", "recoveryMail", "verificationMail"]);
  expect(health.queues.push).toEqual({
    pending: 2,
    ready: 1,
    inFlight: 1,
    dead: 1,
    oldestReadyAt: expect.any(String),
  });
  // Los dos correos comparten tabla: cada cola cuenta solo los de su tipo.
  const mails: Array<[string, string]> = [
    ["recovery", "pending"],
    ["recovery", "sending"],
    ["recovery", "dead"],
    ["recovery", "dead"],
    ["verification", "pending"],
    ["verification", "pending"],
    ["verification", "done"],
  ];
  for (const [type, state] of mails)
    await seed.query(
      `INSERT INTO autenticacion.correos_autenticacion
         (id, tipo, usuario_id, contenido_cifrado, estado, expira_en)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, now() + interval '1 hour')`,
      [type, userId, ["pending", "sending"].includes(state) ? Buffer.from([1]) : null, state],
    );
  const queues = (await createAdminRepository(runtime, "synthetic-auth-secret").systemHealth())
    .queues;
  expect(queues.recoveryMail).toEqual({
    pending: 1,
    ready: 1,
    inFlight: 1,
    dead: 2,
    oldestReadyAt: expect.any(String),
  });
  expect(queues.verificationMail).toEqual({
    pending: 2,
    ready: 2,
    inFlight: 0,
    dead: 0,
    oldestReadyAt: expect.any(String),
  });
});

test("system health asks for the worker state and shows it as down without a way to ask", async () => {
  const unconfigured = await createAdminRepository(runtime, "synthetic-auth-secret").systemHealth();
  expect(unconfigured.worker).toEqual({ lastSeenAt: null, seenRecently: false });
  let asked = 0;
  const live = { lastSeenAt: "2026-01-01T00:00:00.000Z", seenRecently: true };
  const repository = createAdminRepository(runtime, "synthetic-auth-secret", async () => {
    asked++;
    return live;
  });
  expect((await repository.systemHealth()).worker).toEqual(live);
  expect((await repository.systemHealth()).worker).toEqual(live);
  expect(asked).toBe(2);
});
