import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createAiContextRepository, createAiRepository } from "@notesia/db";
import { Client, Pool } from "pg";
import { runAssistantTurn } from "./assistant";
import { createAiGateway } from "./gateway";
import { createAiKeyCipher } from "./key-cipher";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for assistant tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Assistant tests require local notesia_dev credentials");

const name = `notesia_assistant_test_${crypto.randomUUID().replaceAll("-", "")}`;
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
const strangerId = crypto.randomUUID();
const withoutConsentId = crypto.randomUUID();
const ownActivity = crypto.randomUUID();
const strangerActivity = crypto.randomUUID();
const cipher = createAiKeyCipher(crypto.getRandomValues(Buffer.alloc(32)).toString("base64"));
// Viernes 2 de octubre de 2026, 10:00 en Guayaquil.
const now = new Date("2026-10-02T15:00:00Z");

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
  for (const id of [userId, strangerId, withoutConsentId])
    await seed.query(
      `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
       VALUES ($1, 'Asistente', $2, true)`,
      [id, `${id}@example.test`],
    );
  await seed.query(
    "UPDATE dominio.perfiles_usuario SET zona_horaria = 'America/Guayaquil' WHERE usuario_id = $1",
    [userId],
  );
  const documentId = crypto.randomUUID();
  await seed.query(
    `INSERT INTO dominio.documentos_privacidad (id, tipo, idioma, version, contenido, publicado_en)
     VALUES ($1, 'ai', 'es', 1, 'Documento sintético de prueba', now())`,
    [documentId],
  );
  for (const id of [userId, strangerId])
    await seed.query(
      `INSERT INTO dominio.consentimientos (id, usuario_id, documento_id, decision)
       VALUES ($1, $2, $3, 'accepted')`,
      [crypto.randomUUID(), id, documentId],
    );
  await seed.query(
    `INSERT INTO dominio.actividades (id, usuario_id, tipo, titulo, fecha_limite)
     VALUES ($1, $2, 'academic_task', 'Deber de Cálculo', '2026-10-05T04:59:00Z'),
            ($3, $4, 'academic_task', 'Cálculo ajeno', '2026-10-05T04:59:00Z')`,
    [ownActivity, userId, strangerActivity, strangerId],
  );
  await seed.query(
    `INSERT INTO dominio.configuracion_ia (clave, tipo, id, clave_cifrada, habilitado)
     VALUES ('openai', 'provider', gen_random_uuid(), $1, true)`,
    [cipher.encrypt("openai", "test-key")],
  );
  await seed.query(
    `INSERT INTO dominio.configuracion_ia
     (clave, tipo, proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
      presupuesto_diario_tokens, habilitado, precio_entrada_usd_millon, precio_salida_usd_millon)
     VALUES ('assistant_chat', 'use', 'openai', 'test-model', 3000, 1024, 10000000, true, 1, 2)`,
  );
  runtime = new Pool({ connectionString: url.toString() });
});

afterAll(async () => {
  await runtime?.end();
  await seed?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

const flat = (overrides: Record<string, unknown>) => ({
  type: "create_activity",
  activityId: null,
  eventId: null,
  title: null,
  description: null,
  kind: null,
  priority: null,
  startAfterAt: null,
  deadlineAt: null,
  estimatedMinutes: null,
  startsAt: null,
  endsAt: null,
  progressPercent: null,
  transition: null,
  subtasks: null,
  ...overrides,
});

/** Proveedor falso: devuelve en orden las respuestas dadas y guarda lo que recibió. */
function fakeProvider(outputs: unknown[]) {
  const inputs: unknown[] = [];
  const fetcher = async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { input: string };
    inputs.push(JSON.parse(body.input));
    return Response.json({
      status: "completed",
      output: [
        { content: [{ type: "output_text", text: JSON.stringify(outputs[inputs.length - 1]) }] },
      ],
      usage: { input_tokens: 20, output_tokens: 10 },
    });
  };
  return { fetcher, inputs };
}

test("the assistant looks up the student's data and only proposes changes", async () => {
  const provider = fakeProvider([
    {
      reply: "Déjame revisar tus actividades.",
      actions: [],
      queries: [{ type: "activities", text: "cálculo", from: null, to: null, includeDone: false }],
    },
    {
      reply: "Te propongo marcar tu deber de Cálculo como completado y crear el examen.",
      actions: [
        flat({ type: "transition_activity", activityId: ownActivity, transition: "complete" }),
        // Un id que el servidor no le mostró: se descarta.
        flat({ type: "delete_activity", activityId: strangerActivity }),
        flat({
          type: "create_activity",
          title: "Examen de Física",
          kind: "exam",
          priority: "high",
          deadlineAt: "2026-10-09T10:00:00-05:00",
        }),
        // Fecha fuera de la ventana razonable: se descarta.
        flat({ type: "create_activity", title: "Viejo", deadlineAt: "2020-01-01T00:00:00Z" }),
      ],
      queries: [],
    },
  ]);
  const dependencies = {
    gateway: createAiGateway(createAiRepository(runtime), cipher, provider.fetcher),
    context: createAiContextRepository(runtime),
  };
  const result = await runAssistantTurn(
    dependencies,
    userId,
    { message: "Ya terminé el deber de cálculo y el viernes tengo examen de física", history: [] },
    now,
  );
  expect(result).toEqual({
    kind: "reply",
    source: "ai",
    requiresConfirmation: true,
    promptVersion: 10,
    reply: "Te propongo marcar tu deber de Cálculo como completado y crear el examen.",
    actions: [
      {
        type: "transition_activity",
        activityId: ownActivity,
        title: "Deber de Cálculo",
        transition: "complete",
      },
      {
        type: "create_activity",
        activity: {
          kind: "exam",
          title: "Examen de Física",
          description: null,
          priority: "high",
          startAfterAt: null,
          deadlineAt: "2026-10-09T15:00:00.000Z",
          estimatedMinutes: null,
        },
      },
    ],
  });
  // Hora local y zona del estudiante; solo sus datos en la consulta.
  const [first, second] = provider.inputs as Array<{
    now: string;
    results: { activities: Array<{ id: string; deadlineAt: string }> } | null;
  }>;
  expect(first?.now).toBe("2026-10-02T10:00:00-05:00 (viernes)");
  expect(first?.results).toBeNull();
  expect(second?.results?.activities.map((row) => row.id)).toEqual([ownActivity]);
  expect(second?.results?.activities[0]?.deadlineAt).toBe("2026-10-04T23:59:00-05:00");
  // Nada se aplicó y cada llamada quedó registrada.
  const status = await seed.query("SELECT estado FROM dominio.actividades WHERE id = $1", [
    ownActivity,
  ]);
  expect(status.rows[0]?.estado).toBe("backlog");
  const usage = await seed.query(
    "SELECT count(*)::int AS total FROM dominio.uso_ia WHERE caso = 'assistant_chat' AND estado = 'success'",
  );
  expect(usage.rows[0]?.total).toBe(2);
});

test("the assistant requires the AI consent and falls back to manual on bad output", async () => {
  const provider = fakeProvider([{ reply: "", actions: "no", queries: [] }]);
  const dependencies = {
    gateway: createAiGateway(createAiRepository(runtime), cipher, provider.fetcher),
    context: createAiContextRepository(runtime),
  };
  expect(
    await runAssistantTurn(dependencies, withoutConsentId, { message: "Hola", history: [] }, now),
  ).toEqual({ kind: "consent_required" });
  expect(provider.inputs).toHaveLength(0);
  expect(
    await runAssistantTurn(dependencies, userId, { message: "Hola", history: [] }, now),
  ).toEqual({ kind: "manual", reason: "invalid_output" });
});

test("the assistant does not promise a confirmation card when no action survives", async () => {
  const provider = fakeProvider([
    {
      reply: "Propongo crear el examen. Confírmalo en la tarjeta.",
      actions: [],
      queries: [],
    },
    {
      reply: "Propongo crear el examen. Confírmalo en la tarjeta.",
      actions: [
        flat({ type: "create_activity", title: "Examen", deadlineAt: "2020-01-01T00:00:00Z" }),
      ],
      queries: [],
    },
    { reply: "Propongo crear el examen.", actions: [], queries: [] },
  ]);
  const dependencies = {
    gateway: createAiGateway(createAiRepository(runtime), cipher, provider.fetcher),
    context: createAiContextRepository(runtime),
  };
  for (const message of ["Tengo un examen", "Es de cálculo y dura una hora", "Crea otro examen"]) {
    const result = await runAssistantTurn(dependencies, userId, { message, history: [] }, now);
    expect(result).toMatchObject({
      kind: "reply",
      promptVersion: 10,
      reply:
        "No pude armar ese cambio con lo que me dijiste. Cuéntame el título y la fecha u hora exactas, o hazlo desde Tareas u Horario.",
      actions: [],
    });
  }
});

test("the assistant keeps advice that says propongo without a confirmation card", async () => {
  const reply =
    "Propongo priorizar la entrega más urgente y dividir las otras en pasos pequeños. Revisa la Agenda para ver el tiempo disponible.";
  const provider = fakeProvider([{ reply, actions: [], queries: [] }]);
  const dependencies = {
    gateway: createAiGateway(createAiRepository(runtime), cipher, provider.fetcher),
    context: createAiContextRepository(runtime),
  };
  const result = await runAssistantTurn(
    dependencies,
    userId,
    { message: "Tengo tres entregas el mismo día, ¿qué hago?", history: [] },
    now,
  );
  expect(result).toMatchObject({ kind: "reply", promptVersion: 10, reply, actions: [] });
});

/** Usuario nuevo con consentimiento: el límite de llamadas por minuto es por usuario. */
async function freshStudent(withActivity = false) {
  const id = crypto.randomUUID();
  await seed.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Nuevo', $2, true)`,
    [id, `${id}@example.test`],
  );
  await seed.query(
    `INSERT INTO dominio.consentimientos (id, usuario_id, documento_id, decision)
     SELECT $1, $2, id, 'accepted' FROM dominio.documentos_privacidad LIMIT 1`,
    [crypto.randomUUID(), id],
  );
  if (withActivity)
    await seed.query(
      `INSERT INTO dominio.actividades (id, usuario_id, tipo, titulo, fecha_limite)
       VALUES ($1, $2, 'academic_task', 'Deber de Cálculo', '2026-10-05T04:59:00Z')`,
      [crypto.randomUUID(), id],
    );
  return id;
}

test("the assistant never answers with a waiting phrase after the server already looked up the data", async () => {
  const wait = (text: string) => ({
    reply: "Para saber tus tareas necesito consultarlas. Dame un momento.",
    actions: [],
    queries: [{ type: "activities", text, from: null, to: null, includeDone: false }],
  });
  const dependencies = (outputs: unknown[]) => ({
    gateway: createAiGateway(createAiRepository(runtime), cipher, fakeProvider(outputs).fetcher),
    context: createAiContextRepository(runtime),
  });
  // Nada coincide: respuesta determinística de "no hay".
  const empty = await runAssistantTurn(
    dependencies([wait("zzz"), wait("zzz")]),
    await freshStudent(),
    { message: "¿Tengo tareas pendientes sobre zzz?", history: [] },
    now,
  );
  expect(empty).toMatchObject({
    kind: "reply",
    reply:
      "No encontré tareas pendientes que coincidan. Si quieres, cuéntame qué tienes por entregar y lo registramos con su plazo y prioridad.",
    actions: [],
  });
  // Hay datos: se listan sin depender del modelo.
  const found = await runAssistantTurn(
    dependencies([wait("cálculo"), wait("cálculo")]),
    await freshStudent(true),
    { message: "¿Tengo tareas pendientes?", history: [] },
    now,
  );
  expect(found).toMatchObject({ kind: "reply", actions: [] });
  expect((found as { reply: string }).reply).toStartWith("Esto encontré:\n• Deber de Cálculo");
  // Frase de espera sin consulta alguna: no se muestra tal cual.
  const noQuery = await runAssistantTurn(
    dependencies([{ reply: "Dame un momento.", actions: [], queries: [] }]),
    await freshStudent(),
    { message: "¿Tengo tareas pendientes?", history: [] },
    now,
  );
  expect(noQuery).toMatchObject({
    kind: "reply",
    reply: "No pude consultar tus datos esta vez. Inténtalo de nuevo en un momento.",
    actions: [],
  });
});

test("a dropped assistant action is logged with its type and reason only", async () => {
  const logged: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    logged.push(args);
  };
  try {
    const provider = fakeProvider([
      {
        reply: "Propongo crear el examen. Confírmalo en la tarjeta.",
        actions: [
          flat({
            type: "create_activity",
            title: "Secreto personal",
            deadlineAt: "2020-01-01T00:00:00Z",
          }),
        ],
        queries: [],
      },
    ]);
    await runAssistantTurn(
      {
        gateway: createAiGateway(createAiRepository(runtime), cipher, provider.fetcher),
        context: createAiContextRepository(runtime),
      },
      await freshStudent(),
      { message: "Tengo un examen", history: [] },
      now,
    );
  } finally {
    console.warn = original;
  }
  expect(logged).toContainEqual([
    "AI assistant action dropped",
    { type: "create_activity", reason: "invalid_date" },
  ]);
  expect(JSON.stringify(logged)).not.toContain("Secreto");
});
