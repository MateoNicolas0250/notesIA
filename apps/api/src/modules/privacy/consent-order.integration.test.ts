import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { legalDocuments } from "@notesia/contracts";
import {
  assertApprovedLocalDatabase,
  createAiRepository,
  createPrivacyRepository,
  type DatabaseTargetIdentity,
  databaseTargetIdentitySql,
} from "@notesia/db";
import { Client, Pool } from "pg";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for consent ordering tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Consent ordering tests require local notesia_dev credentials");

const testName = `notesia_consent_test_${crypto.randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(local);
testUrl.pathname = `/${testName}`;
const admin = new Client({
  host: "127.0.0.1",
  port: Number(local.port || 5432),
  user: "postgres",
  database: "postgres",
});
const migrationsDir = join(import.meta.dir, "../../../../../packages/db/migrations");
let seed: Pool | undefined;
let runtime: Pool | undefined;
let created = false;

beforeAll(async () => {
  await admin.connect();
  const target = await admin.query<DatabaseTargetIdentity>(databaseTargetIdentitySql);
  if (!target.rows[0]) throw new Error("Consent ordering database could not be identified");
  assertApprovedLocalDatabase(target.rows[0], "postgres", process.env);
  await admin.query(`CREATE DATABASE "${testName}"`);
  created = true;
  seed = new Pool({
    host: "127.0.0.1",
    port: 5432,
    user: "postgres",
    database: testName,
  });
  const files = readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
  for (const file of files) await seed.query(readFileSync(join(migrationsDir, file), "utf8"));
  // Con el rol de la aplicación, como la API.
  runtime = new Pool({ connectionString: testUrl.toString(), options: "-c role=notesia_app" });
});

afterAll(async () => {
  await runtime?.end();
  await seed?.end();
  if (created) await admin.query(`DROP DATABASE "${testName}" WITH (FORCE)`);
  await admin.end();
});

test("the last decision wins, repeating one keeps its date and AI can be accepted again", async () => {
  if (!seed || !runtime) throw new Error("Test database unavailable");
  const userId = crypto.randomUUID();
  await seed.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Prueba', $2, true)`,
    [userId, `${userId}@example.test`],
  );
  const documentId = legalDocuments.find((document) => document.type === "ai")?.id as string;
  const privacy = createPrivacyRepository(runtime);
  const ai = createAiRepository(runtime);
  expect(await privacy.revokeAi(userId)).toBeNull();
  expect(await ai.hasCurrentConsent(userId)).toBe(false);

  // Dos aceptaciones a la vez dejan una sola decisión, con la misma fecha para ambas.
  const [first, second] = await Promise.all([
    privacy.accept(userId, documentId),
    privacy.accept(userId, documentId),
  ]);
  expect(second).toEqual(first);
  expect(await ai.hasCurrentConsent(userId)).toBe(true);

  const revoked = await privacy.revokeAi(userId);
  expect(revoked?.decision).toBe("revoked");
  expect(await privacy.revokeAi(userId)).toEqual(revoked);
  expect(await privacy.currentConsents(userId)).toEqual([revoked as never]);
  expect(await ai.hasCurrentConsent(userId)).toBe(false);

  expect((await privacy.accept(userId, documentId))?.decision).toBe("accepted");
  expect(await ai.hasCurrentConsent(userId)).toBe(true);

  // Aceptar la versión anterior no vale para la vigente, pero queda constancia de cuál fue.
  await seed.query(
    "UPDATE autenticacion.usuarios SET consentimiento_ia_version = 1 WHERE id = $1",
    [userId],
  );
  expect(await ai.hasCurrentConsent(userId)).toBe(false);
  expect(await privacy.currentConsents(userId)).toMatchObject([{ type: "ai", version: 1 }]);
  // Una versión que no existe no se muestra.
  await seed.query(
    "UPDATE autenticacion.usuarios SET consentimiento_ia_version = 99 WHERE id = $1",
    [userId],
  );
  expect(await ai.hasCurrentConsent(userId)).toBe(false);
  expect(await privacy.currentConsents(userId)).toEqual([]);
});
