import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { createRecoveryMailRepository } from "./recovery-mail-repository";
import { createVerificationMailRepository } from "./verification-mail-repository";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for auth mail tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Auth mail tests require local notesia_dev credentials");

const name = `notesia_auth_mail_test_${crypto.randomUUID().replaceAll("-", "")}`;
const url = new URL(local);
url.pathname = `/${name}`;
const admin = new Client({
  host: "127.0.0.1",
  port: Number(local.port || 5432),
  user: "postgres",
  database: "postgres",
});
const secret = "synthetic-auth-mail-secret-with-at-least-32-characters";
let seed: Pool;
let runtime: Pool;
let userId: string;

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
  const user = await seed.query<{ id: string }>(
    `INSERT INTO autenticacion.usuarios (nombre, correo, correo_verificado)
     VALUES ('Prueba', 'auth-mail@example.test', true) RETURNING id`,
  );
  userId = user.rows[0]?.id ?? "";
});

afterAll(async () => {
  await runtime?.end();
  await seed?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

async function mails() {
  const result = await seed.query<{ id: string; type: string; state: string; attempts: number }>(
    `SELECT id, tipo AS type, estado AS state, intentos AS attempts
     FROM autenticacion.correos_autenticacion ORDER BY tipo`,
  );
  return result.rows;
}

test("each repository only claims, retries and finishes mail of its own type", async () => {
  const recovery = createRecoveryMailRepository(runtime, secret);
  const verification = createVerificationMailRepository(runtime, secret);
  const verificationId = await verification.enqueue(userId, "https://example.test/verify", 900);
  // El otro tipo no ve el correo, aunque sea el único pendiente.
  expect((await recovery.processOne(async () => {})).kind).toBe("empty");
  const recoveryId = await recovery.enqueue(userId, "https://example.test/reset", 900);

  const sent: string[] = [];
  const deliver = async (_: string, link: string) => {
    sent.push(link);
  };
  expect(
    (
      await recovery.processOne(async () => {
        throw new Error("SMTP unavailable");
      })
    ).kind,
  ).toBe("retry_scheduled");
  expect(await mails()).toEqual([
    { id: recoveryId, type: "recovery", state: "pending", attempts: 1 },
    { id: verificationId, type: "verification", state: "pending", attempts: 0 },
  ]);
  expect((await verification.processOne(deliver)).kind).toBe("delivered");
  expect((await verification.processOne(deliver)).kind).toBe("empty");
  await seed.query("UPDATE autenticacion.correos_autenticacion SET disponible_en = now()");
  expect((await recovery.processOne(deliver)).kind).toBe("delivered");
  expect(sent).toEqual(["https://example.test/verify", "https://example.test/reset"]);
});

test("the application cannot delete mail or move it to another type, and limits stay by type", async () => {
  const insert = (type: string, bytes: number, expires: string) =>
    runtime.query(
      `INSERT INTO autenticacion.correos_autenticacion
         (id, tipo, usuario_id, contenido_cifrado, expira_en)
       VALUES (gen_random_uuid(), $1, $2, $3, now() + $4::interval)`,
      [type, userId, Buffer.alloc(bytes, 1), expires],
    );
  await expect(insert("verification", 4097, "1 hour")).rejects.toThrow(
    "correos_autenticacion_verificacion_contenido_ck",
  );
  await expect(insert("verification", 10, "-1 second")).rejects.toThrow(
    "correos_autenticacion_verificacion_expira_ck",
  );
  await expect(insert("other", 10, "1 hour")).rejects.toThrow("correos_autenticacion_tipo_check");
  // La recuperación nunca tuvo esos dos límites.
  await insert("recovery", 4097, "-1 second");
  await expect(runtime.query("DELETE FROM autenticacion.correos_autenticacion")).rejects.toThrow(
    "permission denied",
  );
  await expect(
    runtime.query("UPDATE autenticacion.correos_autenticacion SET tipo = 'verification'"),
  ).rejects.toThrow("permission denied");
  await expect(runtime.query("TRUNCATE autenticacion.correos_autenticacion")).rejects.toThrow(
    "permission denied",
  );
});
