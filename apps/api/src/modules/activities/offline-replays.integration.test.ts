// La cola sin conexión reenvía exactamente el mismo cuerpo cuando no llegó la respuesta. Estas
// reglas fijan qué responde la API a cada reenvío: lo aplicado no se repite y un cambio más
// reciente nunca se pisa en silencio.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createActivityRepository, createProfileRepository } from "@notesia/db";
import { createApp } from "../../app";
import { createAuth } from "../../auth/create-auth";

const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) throw new Error("DATABASE_URL is required for local integration tests");
const testUrl = new URL(sourceUrl);
if (
  !["127.0.0.1", "localhost", "::1"].includes(testUrl.hostname) ||
  testUrl.pathname !== "/notesia_dev"
) {
  throw new Error("Offline replay tests only run against local notesia_dev credentials");
}

const { auth, pool } = createAuth({
  databaseUrl: testUrl.toString(),
  secret: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
  baseURL: "http://127.0.0.1:3000",
  allowSignUp: true,
  allowUnverifiedEmailForTests: true,
});
const getSession = (headers: Headers) => auth.api.getSession({ headers });
const app = createApp(
  async () => {},
  auth.handler,
  { getSession, profiles: createProfileRepository(pool) },
  {
    getSession,
    activities: createActivityRepository(pool),
    profiles: createProfileRepository(pool),
  },
);

const email = `offline-replays-${crypto.randomUUID()}@example.test`;
let cookie = "";

beforeAll(async () => {
  const response = await app.request("/v1/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
    body: JSON.stringify({ name: "Estudiante", email, password: "OfflineReplayPassword2026!" }),
  });
  expect(response.status).toBe(200);
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
});

afterAll(async () => {
  await pool.query("DELETE FROM autenticacion.usuarios WHERE correo = $1", [email]);
  await pool.end();
});

type Sent = { method: string; path: string; body: Record<string, unknown> };

/** Envía una petición guardada y resume la respuesta: estado HTTP y tarea resultante. */
async function send({ method, path, body }: Sent) {
  const response = await app.request(path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status !== 200) return [response.status];
  const activity = (await response.json()) as {
    status: string;
    progressPercent: number;
    version: number;
  };
  return [200, activity.status, activity.progressPercent, activity.version];
}

async function newActivity() {
  const id = crypto.randomUUID();
  const response = await app.request("/v1/activities", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      id,
      kind: "academic_task",
      title: "Informe",
      description: null,
      priority: "medium",
      startAfterAt: null,
      deadlineAt: null,
      estimatedMinutes: 60,
    }),
  });
  expect(response.status).toBe(201);
  const path = `/v1/activities/${id}`;
  return {
    progress: (version: number, progressPercent: number, mutationId = crypto.randomUUID()) => ({
      method: "PATCH",
      path: `${path}/progress`,
      body: { version, mutationId, progressPercent },
    }),
    transition: (action: string, version: number, mutationId: string = crypto.randomUUID()) => ({
      method: "POST",
      path: `${path}/${action}`,
      body: { version, mutationId },
    }),
    remove: (version: number, mutationId: string = crypto.randomUUID()) => ({
      method: "DELETE",
      path,
      body: { version, mutationId },
    }),
    rename: (version: number) => ({
      method: "PATCH",
      path,
      body: {
        kind: "academic_task",
        title: `Informe ${version}`,
        description: null,
        priority: "medium",
        startAfterAt: null,
        deadlineAt: null,
        estimatedMinutes: 60,
        version,
      },
    }),
  };
}

const upperCaseId = (sent: Sent): Sent => ({
  ...sent,
  body: { ...sent.body, mutationId: String(sent.body.mutationId).toUpperCase() },
});

test("reenviar el último avance responde lo mismo sin volver a aplicarlo", async () => {
  const activity = await newActivity();
  const sent = activity.progress(1, 50);
  const applied = [200, "in_progress", 50, 2];
  expect(await send(sent)).toEqual(applied);
  expect(await send(sent)).toEqual(applied);
  expect(await send(upperCaseId(sent))).toEqual(applied);
  // El mismo identificador con otro contenido no es una repetición.
  expect(await send({ ...sent, body: { ...sent.body, progressPercent: 75 } })).toEqual([409]);
  expect(await send({ ...sent, body: { ...sent.body, version: 2 } })).toEqual([409]);
});

test("un avance igual al actual no hace olvidar la repetición anterior", async () => {
  const activity = await newActivity();
  const sent = activity.progress(1, 50);
  const applied = [200, "in_progress", 50, 2];
  expect(await send(sent)).toEqual(applied);
  expect(await send(activity.progress(2, 50))).toEqual(applied);
  expect(await send(sent)).toEqual(applied);
});

test("un cambio antiguo reenviado después de otro más reciente da conflicto", async () => {
  const activity = await newActivity();
  const first = activity.progress(1, 25);
  const second = activity.transition("pause", 2);
  const third = activity.transition("complete", 3);
  expect(await send(first)).toEqual([200, "in_progress", 25, 2]);
  expect(await send(second)).toEqual([200, "backlog", 25, 3]);
  expect(await send(first)).toEqual([409]);
  expect(await send(third)).toEqual([200, "completed", 100, 4]);
  expect(await send(second)).toEqual([409]);
  expect(await send(first)).toEqual([409]);
  expect(await send(third)).toEqual([200, "completed", 100, 4]);
});

test("un cambio nunca aplicado y ya desfasado da conflicto, también desde otro equipo", async () => {
  const activity = await newActivity();
  const queued = activity.transition("complete", 1);
  expect(await send(activity.progress(1, 25))).toEqual([200, "in_progress", 25, 2]);
  expect(await send(queued)).toEqual([409]);
  // El otro equipo llegó al mismo estado con otro identificador.
  expect(await send(activity.transition("start", 1))).toEqual([409]);
});

test("tras editar la tarea, reenviar una transición anterior da conflicto", async () => {
  const activity = await newActivity();
  const started = activity.transition("start", 1);
  expect(await send(started)).toEqual([200, "in_progress", 0, 2]);
  expect(await send(started)).toEqual([200, "in_progress", 0, 2]);
  expect(await send(activity.rename(2))).toEqual([200, "in_progress", 0, 3]);
  expect(await send(started)).toEqual([409]);
});

test("cada transición se reconoce al reenviarla, pero no con otra acción", async () => {
  const activity = await newActivity();
  let version = 1;
  for (const [action, status, progress] of [
    ["start", "in_progress", 0],
    ["pause", "backlog", 0],
    ["cancel", "cancelled", 0],
    ["reopen", "backlog", 0],
    ["complete", "completed", 100],
    ["reopen", "backlog", 0],
  ] as const) {
    const sent = activity.transition(action, version);
    version += 1;
    const applied = [200, status, progress, version];
    expect(await send(sent)).toEqual(applied);
    expect(await send(sent)).toEqual(applied);
    const other = action === "cancel" ? "complete" : "cancel";
    expect(
      await send(activity.transition(other, version - 1, String(sent.body.mutationId))),
    ).toEqual([409]);
  }
});

test("reenviar la eliminación sigue respondiendo 204 y lo anterior ya no encuentra la tarea", async () => {
  const activity = await newActivity();
  const progress = activity.progress(1, 25);
  const started = activity.transition("pause", 2);
  expect(await send(progress)).toEqual([200, "in_progress", 25, 2]);
  expect(await send(started)).toEqual([200, "backlog", 25, 3]);
  const removal = activity.remove(3);
  expect(await send(removal)).toEqual([204]);
  expect(await send(removal)).toEqual([204]);
  expect(await send(upperCaseId(removal))).toEqual([204]);
  expect(await send({ ...removal, body: { ...removal.body, version: 2 } })).toEqual([409]);
  expect(await send(activity.remove(3))).toEqual([404]);
  expect(await send(progress)).toEqual([404]);
  expect(await send(started)).toEqual([404]);
});

test("una eliminación antigua que no llegó a aplicarse da conflicto y no borra", async () => {
  const activity = await newActivity();
  const queued = activity.remove(1);
  expect(await send(activity.progress(1, 25))).toEqual([200, "in_progress", 25, 2]);
  expect(await send(queued)).toEqual([409]);
  expect(await send(activity.transition("pause", 2))).toEqual([200, "backlog", 25, 3]);
});
