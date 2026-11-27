import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createAiRepository } from "@notesia/db";
import { Client, Pool } from "pg";
import { createAiGateway } from "./gateway";
import { createAiKeyCipher } from "./key-cipher";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for AI gateway tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("AI gateway tests require local notesia_dev credentials");

const name = `notesia_ai_gateway_test_${crypto.randomUUID().replaceAll("-", "")}`;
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
const userId = crypto.randomUUID();
const documentId = crypto.randomUUID();
const cipher = createAiKeyCipher(crypto.getRandomValues(Buffer.alloc(32)).toString("base64"));

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  seed = new Pool({
    host: "127.0.0.1",
    port: Number(local.port || 5432),
    user: "postgres",
    database: name,
  });
  const migrations = join(import.meta.dir, "../../../../../packages/db/migrations");
  for (const file of readdirSync(migrations)
    .filter((item) => /^\d{4}_.+\.sql$/.test(item))
    .sort())
    await seed.query(readFileSync(join(migrations, file), "utf8"));
  await seed.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Gateway Test', $2, false)`,
    [userId, `${userId}@example.test`],
  );
  await seed.query(
    `INSERT INTO dominio.documentos_privacidad
     (id, tipo, idioma, version, contenido, publicado_en)
     VALUES ($1, 'ai', 'es', 1, 'Documento sintético de prueba', now())`,
    [documentId],
  );
  await seed.query(
    `INSERT INTO dominio.consentimientos (id, usuario_id, documento_id, decision)
     VALUES ($1,$2,$3,'accepted')`,
    [crypto.randomUUID(), userId, documentId],
  );
  // Dos proveedores activos: solo se llama al que eligió el uso.
  await seed.query(
    `INSERT INTO dominio.configuracion_ia (clave, tipo, id, clave_cifrada, habilitado)
     VALUES ('openai', 'provider', gen_random_uuid(), $1, true),
            ('anthropic', 'provider', gen_random_uuid(), $2, true)`,
    [cipher.encrypt("openai", "openai-test-key"), cipher.encrypt("anthropic", "other-test-key")],
  );
  runtime = new Pool({ connectionString: url.toString(), options: "-c role=notesia_app" });
  await createAiRepository(runtime).upsertRoute(userId, chatRoute);
});

afterAll(async () => {
  await runtime?.end();
  await seed?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

const chatRoute = {
  useCase: "assistant_chat" as const,
  provider: "openai" as const,
  modelId: "test-primary",
  timeoutMs: 3000,
  maxOutputTokens: 256,
  dailyBudgetTokens: 10000000,
  inputPriceUsdPerMillion: "1",
  outputPriceUsdPerMillion: "2",
  enabled: true,
};
const input = {
  message: "Resumir biología",
  history: [],
  now: "2026-01-05T09:00:00-05:00 (lunes)",
  timeZone: "America/Guayaquil",
  results: null,
};
const answer = (text: string) =>
  Response.json({
    status: "completed",
    output: [{ content: [{ type: "output_text", text }] }],
    usage: { input_tokens: 11, output_tokens: 5 },
  });
const reply = JSON.stringify({ reply: "Empieza por la célula.", actions: [], queries: [] });

/** Pide una respuesta con un proveedor falso y devuelve también a quién llamó. */
async function ask(respond: () => Response | Promise<Response>, withCipher = true) {
  const called: string[] = [];
  const gateway = createAiGateway(
    createAiRepository(runtime),
    withCipher ? cipher : null,
    async (endpoint) => {
      called.push(new URL(endpoint).hostname);
      return respond();
    },
  );
  return { result: await gateway.suggest(userId, "assistant_chat", input), called };
}

const usage = async () =>
  (
    await seed.query<{ provider: string; status: string; cost: string | null }>(
      `SELECT proveedor AS provider, estado AS status, costo_usd::text AS cost
       FROM dominio.uso_ia ORDER BY registrado_en, id`,
    )
  ).rows;

async function clearUsage() {
  await seed.query("DELETE FROM dominio.uso_ia");
}

test("a successful answer is validated, costed with the saved price and needs confirmation", async () => {
  await clearUsage();
  const { result, called } = await ask(() => answer(reply));
  expect(result).toMatchObject({
    kind: "suggestion",
    useCase: "assistant_chat",
    source: "ai",
    requiresConfirmation: true,
    value: { reply: "Empieza por la célula.", actions: [], queries: [] },
  });
  expect(called).toEqual(["api.openai.com"]);
  expect(await usage()).toEqual([{ provider: "openai", status: "success", cost: "0.000021000" }]);
});

for (const [failure, respond, reason, status, cost] of [
  [
    "an unavailable provider",
    () => new Response("unavailable", { status: 503 }),
    "provider_unavailable",
    "error",
    null,
  ],
  ["an invalid answer", () => answer("not-json"), "invalid_output", "invalid", "0.000021000"],
] as const) {
  test(`${failure} falls back to manual without calling another provider`, async () => {
    await clearUsage();
    const { result, called } = await ask(respond);
    expect(result).toEqual({ kind: "manual", reason });
    expect(called).toEqual(["api.openai.com"]);
    expect(await usage()).toEqual([{ provider: "openai", status, cost }]);
  });
}

test("an exhausted daily budget or rate limit never calls the provider", async () => {
  await clearUsage();
  const repository = createAiRepository(runtime);
  await repository.upsertRoute(userId, { ...chatRoute, dailyBudgetTokens: 100 });
  const exhausted = await ask(() => answer(reply));
  expect<unknown>(exhausted).toEqual({
    result: { kind: "manual", reason: "budget_exhausted" },
    called: [],
  });
  await repository.upsertRoute(userId, chatRoute);
  for (let index = 0; index < 10; index++)
    await seed.query(
      `INSERT INTO dominio.uso_ia (id, usuario_id, caso, proveedor, modelo_id,
         version_instrucciones, estado, tokens_reservados)
       VALUES (gen_random_uuid(), $1, 'extract_activity', 'openai', 'test', 1, 'success', 1)`,
      [userId],
    );
  const limited = await ask(() => answer(reply));
  expect<unknown>(limited).toEqual({
    result: { kind: "manual", reason: "rate_limited" },
    called: [],
  });
});

test("a disabled use, a disabled provider or a missing cipher stay manual", async () => {
  await clearUsage();
  const repository = createAiRepository(runtime);
  const notConfigured = {
    result: { kind: "manual" as const, reason: "not_configured" as const },
    called: [] as string[],
  };
  expect(await ask(() => answer(reply), false)).toEqual(notConfigured);
  await repository.upsertRoute(userId, { ...chatRoute, enabled: false });
  expect(await ask(() => answer(reply))).toEqual(notConfigured);
  await repository.upsertRoute(userId, chatRoute);
  await repository.upsertProvider(userId, "openai", null, false);
  expect(await ask(() => answer(reply))).toEqual(notConfigured);
  await repository.upsertProvider(userId, "openai", null, true);
  expect(await usage()).toEqual([]);
});

test("route updates keep an admin audit event with the provider", async () => {
  const repository = createAiRepository(runtime);
  await seed.query("DELETE FROM dominio.auditoria WHERE actor_id = $1", [userId]);
  expect(await repository.upsertRoute(userId, chatRoute)).toBe(true);
  expect(await repository.upsertRoute(userId, { ...chatRoute, provider: "deepseek" })).toBe(false);
  expect(await repository.listRoutes()).toEqual([
    { ...chatRoute, inputPriceUsdPerMillion: "1.000000", outputPriceUsdPerMillion: "2.000000" },
  ]);
  const audit = await seed.query<{ detalle: unknown; target: string }>(
    `SELECT a.detalle, p.clave AS target FROM dominio.auditoria a
     JOIN dominio.configuracion_ia p ON p.id = a.objetivo_id
     WHERE a.categoria = 'admin' AND a.actor_id = $1 AND a.accion = 'ai_route.updated'`,
    [userId],
  );
  expect(audit.rows).toEqual([
    { detalle: { kind: "provider", provider: "openai" }, target: "openai" },
  ]);
});

test("revoked consent discards the answer and blocks the next call", async () => {
  await clearUsage();
  const during = await ask(async () => {
    await seed.query(
      `INSERT INTO dominio.consentimientos (id, usuario_id, documento_id, decision)
       VALUES ($1,$2,$3,'revoked')`,
      [crypto.randomUUID(), userId, documentId],
    );
    return answer(reply);
  });
  expect(during).toEqual({ result: { kind: "consent_required" }, called: ["api.openai.com"] });
  expect(await ask(() => answer(reply))).toEqual({
    result: { kind: "consent_required" },
    called: [],
  });
});
