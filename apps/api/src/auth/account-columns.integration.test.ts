// El rol, la solicitud de eliminación, el perfil, la revisión de planificación y el estado del
// planificador viven en la tabla de cuentas de Better Auth: ninguna de sus rutas puede
// escribirlos ni devolverlos (salvo el avatar elegido al registrarse).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { createApp } from "../app";
import { createAuth } from "./create-auth";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for account column tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Account column tests require local notesia_dev credentials");

const name = `notesia_account_columns_test_${crypto.randomUUID().replaceAll("-", "")}`;
const url = new URL(local);
url.pathname = `/${name}`;
const admin = new Client({
  host: "127.0.0.1",
  port: Number(local.port || 5432),
  user: "postgres",
  database: "postgres",
});
let seed: Pool;

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  seed = new Pool({
    host: "127.0.0.1",
    port: Number(local.port || 5432),
    user: "postgres",
    database: name,
  });
  const migrations = join(import.meta.dir, "../../../../packages/db/migrations");
  for (const file of readdirSync(migrations)
    .filter((item) => /^\d{4}_.+\.sql$/.test(item))
    .sort())
    await seed.query(readFileSync(join(migrations, file), "utf8"));
});

afterAll(async () => {
  await seed?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

const internal = {
  rol: "admin",
  rol_version: 7,
  rol_asignado_en: "2026-01-01T00:00:00Z",
  rol_actualizado_en: "2026-01-01T00:00:00Z",
  eliminacion_estado: "pending",
  eliminacion_motivo_bloqueo: null,
  eliminacion_politica_hash: "ab".repeat(32),
  eliminacion_solicitada_en: "2026-01-01T00:00:00Z",
  eliminacion_ejecutar_en: "2026-01-02T00:00:00Z",
};
/** Perfil, revisión y planificador: son de la API y del worker, no de Better Auth. */
const planning = {
  idioma: "en",
  zona_horaria: "Pacific/Kiritimati",
  configuracion_inicial_en: "2026-01-01T00:00:00Z",
  perfil_version: 9,
  perfil_creado_en: "2020-01-01T00:00:00Z",
  perfil_actualizado_en: "2020-01-01T00:00:00Z",
  revision_planificacion: 99,
  plan_automatico_revision: 99,
  plan_automatico_fecha: "2026-01-01",
  plan_automatico_intentado_en: "2026-01-01T00:00:00Z",
};
const camel = (key: string) => key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
/** Todos los nombres con los que alguien podría intentarlo. */
const attempt: Record<string, unknown> = {
  ...internal,
  ...planning,
  ...Object.fromEntries(
    Object.entries({ ...internal, ...planning }).map(([key, value]) => [camel(key), value]),
  ),
  role: "admin",
  language: "en",
  timeZone: "Pacific/Kiritimati",
};

async function storedPlanning(email: string) {
  const result = await seed.query(
    `SELECT idioma, zona_horaria, configuracion_inicial_en, perfil_version,
       perfil_creado_en > now() - interval '1 hour' AS created_now,
       perfil_actualizado_en > now() - interval '1 hour' AS updated_now,
       revision_planificacion::int AS revision_planificacion, plan_automatico_revision,
       plan_automatico_fecha, plan_automatico_intentado_en
     FROM autenticacion.usuarios WHERE correo = $1`,
    [email],
  );
  return result.rows[0];
}

/** Lo que deja el registro: la revisión en 1 es la de sus preferencias recién creadas. */
const untouchedPlanning = {
  idioma: "es",
  zona_horaria: "Etc/UTC",
  configuracion_inicial_en: null,
  perfil_version: 1,
  created_now: true,
  updated_now: true,
  revision_planificacion: 1,
  plan_automatico_revision: null,
  plan_automatico_fecha: null,
  plan_automatico_intentado_en: null,
};

async function stored(email: string) {
  const result = await seed.query(
    `SELECT nombre, ${Object.keys(internal)
      .map((column) => `${column}::text AS ${column}`)
      .join(", ")}
     FROM autenticacion.usuarios WHERE correo = $1`,
    [email],
  );
  return result.rows[0];
}

const untouched = {
  ...Object.fromEntries(Object.keys(internal).map((column) => [column, null])),
  rol_version: "0",
};

test("sign up and user updates can neither set, change nor read the role or deletion state", async () => {
  const created = createAuth({
    databaseUrl: url.toString(),
    secret: "synthetic-account-columns-secret-with-at-least-32-chars",
    baseURL: "http://127.0.0.1:3000",
    allowSignUp: true,
    allowUnverifiedEmailForTests: true,
    rateLimitEnabled: false,
  });
  try {
    const app = createApp(async () => {}, created.auth.handler);
    const email = `columns-${crypto.randomUUID()}@example.test`;
    const password = "AccountColumns2026!";
    const request = (body: unknown, cookie: string) => ({
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000", cookie },
      body: JSON.stringify(body),
    });
    const post = (path: string, body: unknown, cookie = "") =>
      app.request(`/v1/auth/${path}`, request(body, cookie));
    // Directo a Better Auth, sin la lista de rutas que la API deja pasar.
    const betterAuth = (path: string, body: unknown, cookie: string) =>
      created.auth.handler(
        new Request(`http://127.0.0.1:3000/v1/auth/${path}`, request(body, cookie)),
      );
    const bodies: string[] = [];
    const registered = await post("sign-up/email", { ...attempt, name: "Cuenta", email, password });
    expect(registered.status).toBe(200);
    bodies.push(await registered.text());
    expect(await stored(email)).toEqual({ nombre: "Cuenta", ...untouched });
    expect(await storedPlanning(email)).toEqual(untouchedPlanning);
    const cookie = registered.headers.get("set-cookie")?.split(";")[0] ?? "";

    expect((await post("update-user", attempt, cookie)).status).toBe(404);
    await betterAuth("update-user", attempt, cookie);
    expect(await stored(email)).toEqual({ nombre: "Cuenta", ...untouched });
    const renamed = await betterAuth("update-user", { ...attempt, name: "Otro nombre" }, cookie);
    expect(renamed.status).toBe(200);
    bodies.push(await renamed.text());
    expect(await stored(email)).toEqual({ nombre: "Otro nombre", ...untouched });
    expect(await storedPlanning(email)).toEqual(untouchedPlanning);

    // Con rol y solicitud ya guardados, el propio usuario tampoco puede quitarlos ni verlos.
    await seed.query(
      `UPDATE autenticacion.usuarios SET rol = 'support', rol_version = 3,
         rol_asignado_en = now(), rol_actualizado_en = now(), eliminacion_estado = 'pending',
         eliminacion_politica_hash = decode(repeat('cd', 32), 'hex'),
         eliminacion_solicitada_en = now(), eliminacion_ejecutar_en = now() + interval '7 days'
       WHERE correo = $1`,
      [email],
    );
    const staffState = await stored(email);
    const cleared = Object.fromEntries(Object.keys(attempt).map((key) => [key, null]));
    const clearing = { ...cleared, rolVersion: 0, rol_version: 0, name: "Final" };
    expect((await betterAuth("update-user", clearing, cookie)).status).toBe(200);
    expect(await stored(email)).toEqual({ ...staffState, nombre: "Final" });
    expect(await storedPlanning(email)).toEqual(untouchedPlanning);
    const signedIn = await post("sign-in/email", { email, password });
    expect(signedIn.status).toBe(200);
    bodies.push(await signedIn.text());
    const session = await app.request("/v1/auth/get-session", {
      headers: { cookie: signedIn.headers.get("set-cookie")?.split(";")[0] ?? "" },
    });
    const sessionBody = await session.text();
    expect(sessionBody).toContain(email);
    bodies.push(sessionBody);
    for (const body of bodies)
      expect(body).not.toMatch(
        /"(rol|role|eliminacion|idioma|zona|perfil|revision|plan|configuracion|language|timeZone)[A-Za-z_]*"\s*:|support|cdcdcdcd/,
      );
  } finally {
    await created.pool.end();
  }
});

test("a role or a deletion request is stored complete or not at all", async () => {
  const user = await seed.query<{ id: string }>(
    `INSERT INTO autenticacion.usuarios (nombre, correo, correo_verificado)
     VALUES ('Completa', 'complete@example.test', true) RETURNING id`,
  );
  const set = (assignment: string) =>
    seed.query(`UPDATE autenticacion.usuarios SET ${assignment} WHERE id = $1`, [user.rows[0]?.id]);
  for (const assignment of [
    "rol = 'admin'",
    "rol_version = 1",
    "rol = 'owner', rol_version = 1, rol_asignado_en = now(), rol_actualizado_en = now()",
    "rol = 'admin', rol_version = 0, rol_asignado_en = now(), rol_actualizado_en = now()",
    "rol = 'admin', rol_version = 1, rol_actualizado_en = now()",
    "rol_asignado_en = now()",
  ])
    await expect(set(assignment)).rejects.toThrow(/usuarios_rol_(ck|check)/);
  const complete = `eliminacion_politica_hash = decode(repeat('ab', 32), 'hex'),
    eliminacion_solicitada_en = now(), eliminacion_ejecutar_en = now() + interval '1 day'`;
  for (const assignment of [
    "eliminacion_estado = 'pending'",
    complete,
    "eliminacion_motivo_bloqueo = 'last_admin'",
    `eliminacion_estado = 'blocked', ${complete}`,
    `eliminacion_estado = 'pending', eliminacion_motivo_bloqueo = 'last_admin', ${complete}`,
    `eliminacion_estado = 'pending', eliminacion_politica_hash = '\\x01',
      eliminacion_solicitada_en = now(), eliminacion_ejecutar_en = now() + interval '1 day'`,
    `eliminacion_estado = 'pending', eliminacion_politica_hash = decode(repeat('ab', 32), 'hex'),
      eliminacion_solicitada_en = now(), eliminacion_ejecutar_en = now()`,
  ])
    await expect(set(assignment)).rejects.toThrow(/usuarios_eliminacion/);
  await set(
    `eliminacion_estado = 'blocked', eliminacion_motivo_bloqueo = 'last_admin', ${complete}`,
  );
});
