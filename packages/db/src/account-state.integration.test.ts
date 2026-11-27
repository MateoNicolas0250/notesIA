// Rol y solicitud de eliminación, guardados en la propia cuenta.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { createAccountDeletionRepository } from "./account-deletion-repository";
import { createAccountExportRepository } from "./account-export-repository";
import { createAdminRepository } from "./admin-repository";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for account state tests");
const local = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(local.hostname) ||
  local.pathname !== "/notesia_dev"
)
  throw new Error("Account state tests require local notesia_dev credentials");

const name = `notesia_account_state_test_${crypto.randomUUID().replaceAll("-", "")}`;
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

async function account(label: string) {
  const result = await seed.query<{ id: string }>(
    `INSERT INTO autenticacion.usuarios (nombre, correo, correo_verificado, actualizado_en)
     VALUES ($1, $1 || '@example.test', true, '2026-01-01T00:00:00Z') RETURNING id`,
    [label],
  );
  return result.rows[0]?.id as string;
}

test("roles keep their version and the last active administrator is protected", async () => {
  const repository = createAdminRepository(runtime, "synthetic-auth-secret");
  const deletions = createAccountDeletionRepository(
    runtime,
    { graceDays: 1, auditRetentionDays: 30, auditKey: Buffer.alloc(32, 3) },
    "synthetic-auth-secret",
  );
  const [first, second, person] = [
    await account("first"),
    await account("second"),
    await account("person"),
  ];
  await seed.query(
    `UPDATE autenticacion.usuarios SET rol = 'admin', rol_version = 1, rol_asignado_en = now(),
       rol_actualizado_en = now() WHERE id = $1`,
    [first],
  );
  const exportedSections = async (userId: string) => {
    const sections = await createAccountExportRepository(runtime).collect(userId);
    const rows = (section: string) => sections.find((item) => item.name === section)?.rows;
    return { roles: rows("roles"), deletionRequest: rows("deletionRequest") };
  };
  expect(await exportedSections(person)).toEqual({ roles: [], deletionRequest: [] });
  expect(await deletions.get(person)).toBeNull();
  expect(await repository.staffRole(person)).toBeNull();

  // Sin rol la versión es 0; quitarlo la devuelve a 0.
  expect(await repository.assignRole(first, person, "support", 1)).toEqual({
    kind: "version_conflict",
  });
  expect(await repository.assignRole(first, person, "support", 0)).toEqual({
    kind: "saved",
    version: 1,
  });
  expect(await repository.assignRole(first, person, "support", 1)).toEqual({
    kind: "unchanged",
    version: 1,
  });
  expect(await repository.staffRole(person)).toBe("support");
  expect((await repository.listRoles(null)).map((row) => row.userId)).toEqual([person, first]);
  expect((await exportedSections(person)).roles).toEqual([
    { role: "support", version: 1, assignedAt: expect.any(Date), updatedAt: expect.any(Date) },
  ]);
  expect(await repository.removeRole(first, person, 1)).toEqual({ kind: "removed" });
  expect(await repository.removeRole(first, person, 0)).toEqual({ kind: "not_found" });
  expect(await repository.assignRole(first, crypto.randomUUID(), "admin", 0)).toEqual({
    kind: "not_found",
  });

  // Dos administradores que se quitan el rol a la vez: queda uno.
  expect((await repository.assignRole(first, second, "admin", 0)).kind).toBe("saved");
  const crossed = await Promise.all([
    repository.removeRole(first, second, 1),
    repository.removeRole(second, first, 1),
  ]);
  expect(crossed.map((outcome) => outcome.kind).sort()).toEqual(["last_admin", "removed"]);
  const remaining = (await repository.isAdmin(first)) ? first : second;
  const other = remaining === first ? second : first;
  expect(await deletions.request(remaining)).toEqual({ kind: "last_admin" });
  expect((await repository.assignRole(other, remaining, "support", 1)).kind).toBe("last_admin");

  // La solicitud hecha con dos administradores se bloquea si al vencer queda solo ese.
  await repository.assignRole(remaining, other, "admin", 0);
  const past = new Date(Date.now() - 3 * 86_400_000);
  expect((await deletions.request(remaining, past)).kind).toBe("scheduled");
  expect((await repository.userDetail(remaining))?.deletionRequestedAt).toEqual(past);
  await repository.removeRole(remaining, other, 1);
  expect(await deletions.processDue()).toBe("blocked");
  expect(await deletions.get(remaining)).toMatchObject({
    status: "blocked",
    blockedReason: "last_admin",
  });
  expect((await exportedSections(remaining)).deletionRequest).toHaveLength(1);
  expect(await deletions.cancel(remaining)).toBe(true);
  expect(await deletions.cancel(remaining)).toBe(false);
  expect(await deletions.get(remaining)).toBeNull();
  await expect(deletions.request(crypto.randomUUID())).rejects.toThrow("Account not found");
  // Ni el rol ni la solicitud cambian la fecha de la cuenta que muestra el panel.
  const dates = await seed.query<{ unchanged: boolean }>(
    `SELECT bool_and(actualizado_en = '2026-01-01T00:00:00Z') AS unchanged
     FROM autenticacion.usuarios`,
  );
  expect(dates.rows).toEqual([{ unchanged: true }]);
});
