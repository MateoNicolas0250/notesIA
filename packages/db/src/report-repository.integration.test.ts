import { afterAll, expect, test } from "bun:test";
import { Client, Pool } from "pg";
import { createReportRepository } from "./report-repository";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required for report integration tests");
const target = new URL(source);
if (
  !["127.0.0.1", "localhost", "::1"].includes(target.hostname) ||
  target.pathname !== "/notesia_dev"
)
  throw new Error("Report integration tests only run against local notesia_dev");

const pool = new Pool({ connectionString: source, max: 2 });
const reports = createReportRepository(pool);
const studentId = crypto.randomUUID();
const supportId = crypto.randomUUID();
const accountIds = [studentId, supportId];

afterAll(async () => {
  await pool.query("DELETE FROM autenticacion.usuarios WHERE id = ANY($1::uuid[])", [accountIds]);
  await pool.end();
});

test("a student reports, support replies and resolves, and the student is notified", async () => {
  for (const [id, label] of [
    [studentId, "student"],
    [supportId, "support"],
  ])
    await pool.query(
      `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
       VALUES ($1, 'Prueba reportes', $2, true)`,
      [id, `report-${label}-${id}@example.test`],
    );
  await pool.query(
    `INSERT INTO dominio.dispositivos_push (id, usuario_id, plataforma, token_cifrado)
     VALUES ($1, $2, 'android', $3)`,
    [crypto.randomUUID(), studentId, Buffer.from("cifrado-de-prueba")],
  );
  const input = {
    id: crypto.randomUUID(),
    type: "bug" as const,
    title: "No carga la agenda",
    description: "Al abrir la agenda se queda en blanco.",
    context: { platform: "android", osVersion: "35", appVersion: "1.0" },
  };
  const created = await reports.create(studentId, input);
  expect(created).toMatchObject({ status: "new", reply: null, version: 1 });
  // Reintentar con el mismo id no duplica.
  await reports.create(studentId, input);
  expect(await reports.listMine(studentId)).toHaveLength(1);

  expect(await reports.adminUpdate(supportId, input.id, { version: 1, assignToMe: true })).toEqual({
    kind: "updated",
  });
  expect(await reports.adminUpdate(supportId, input.id, { version: 1, reply: "Tarde" })).toEqual({
    kind: "version_conflict",
  });
  await reports.adminUpdate(supportId, input.id, {
    version: 2,
    reply: "Ya lo corregimos, actualiza la app.",
    status: "resolved",
  });

  const detail = await reports.adminGet(input.id);
  expect(detail).toMatchObject({
    status: "resolved",
    assigneeId: supportId,
    reply: "Ya lo corregimos, actualiza la app.",
    closedAt: expect.any(Date),
  });
  expect(detail?.history.map((item) => item.action)).toEqual([
    "created",
    "assigned",
    "status_changed",
    "status_changed",
    "replied",
  ]);
  const notices = await pool.query(
    `SELECT envio_estado AS push, envio_disponible_en <= now() AS ready
     FROM dominio.notificaciones WHERE usuario_id = $1 AND tipo = 'report_updated'`,
    [studentId],
  );
  expect(notices.rows).toEqual([{ push: "pending", ready: true }]);
});

/** Historial guardado, tal como lo ve quien consulta la base. */
async function storedHistory(reportId: string) {
  const result = await pool.query<{ history: Array<Record<string, unknown>> }>(
    "SELECT historial AS history FROM dominio.reportes WHERE id = $1",
    [reportId],
  );
  return result.rows[0]?.history ?? [];
}

async function addAccount(label: string) {
  const id = crypto.randomUUID();
  accountIds.push(id);
  await pool.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Prueba reportes', $2, true)`,
    [id, `report-${label}-${id}@example.test`],
  );
  return id;
}

async function addReport(userId: string) {
  const id = crypto.randomUUID();
  await reports.create(userId, {
    id,
    type: "other",
    title: "Historial",
    description: "Reporte para probar el historial.",
    context: { platform: null, osVersion: null, appVersion: null },
  });
  return id;
}

test("the database only lets the application append to a report history", async () => {
  const student = await addAccount("append-student");
  const support = await addAccount("append-support");
  const reportId = await addReport(student);
  await reports.adminUpdate(support, reportId, { version: 1, assignToMe: true });
  const stored = await storedHistory(reportId);
  expect(stored.map((entry) => entry.action)).toEqual(["created", "assigned", "status_changed"]);

  const rewrite = (value: string, params: unknown[] = []) =>
    pool.query(`UPDATE dominio.reportes SET historial = ${value} WHERE id = $1`, [
      reportId,
      ...params,
    ]);
  const appendOnly = "solo admite entradas nuevas";
  await expect(rewrite("'[]'::jsonb")).rejects.toThrow(appendOnly);
  await expect(rewrite("historial - 0")).rejects.toThrow(appendOnly);
  await expect(rewrite(`jsonb_set(historial, '{0,detail}', '{"forged": true}')`)).rejects.toThrow(
    appendOnly,
  );
  await expect(
    rewrite("jsonb_build_array(historial->1, historial->0, historial->2)"),
  ).rejects.toThrow(appendOnly);
  // Anonimizar solo vale para una cuenta que ya no existe.
  await expect(rewrite(`jsonb_set(historial, '{1,actorId}', 'null')`)).rejects.toThrow(appendOnly);
  const entry = (changes: Record<string, unknown>) =>
    JSON.stringify([
      {
        id: crypto.randomUUID(),
        action: "replied",
        actorId: support,
        detail: {},
        recordedAt: "2026-01-01T00:00:00.000000Z",
        ...changes,
      },
    ]);
  for (const invalid of [
    { action: "deleted" },
    { actorId: support.toUpperCase() },
    { detail: null },
    { recordedAt: null },
    { extra: "campo" },
  ])
    await expect(rewrite("historial || $2::jsonb", [entry(invalid)])).rejects.toThrow(
      "Entrada de historial no válida",
    );
  await expect(
    rewrite("historial || $2::jsonb", [entry({ actorId: crypto.randomUUID() })]),
  ).rejects.toThrow("no existe");
  await expect(
    pool.query("DELETE FROM dominio.reportes WHERE id = $1", [reportId]),
  ).rejects.toThrow("permission denied");
  expect(await storedHistory(reportId)).toEqual(stored);
});

test("deleting an account removes its identifier from every history and keeps the entries", async () => {
  const student = await addAccount("anonymise-student");
  const support = await addAccount("anonymise-support");
  const first = await addReport(student);
  const second = await addReport(student);
  await reports.adminUpdate(support, first, { version: 1, reply: "Lo revisamos." });
  await reports.adminUpdate(support, second, { version: 1, assignToMe: true });
  const before = [await storedHistory(first), await storedHistory(second)];

  // La borra el rol de la aplicación, como al completar una eliminación de cuenta.
  await pool.query("DELETE FROM autenticacion.usuarios WHERE id = $1", [support]);

  for (const [index, reportId] of [first, second].entries()) {
    expect(await storedHistory(reportId)).toEqual(
      (before[index] ?? []).map((entry) =>
        entry.actorId === support ? { ...entry, actorId: null } : entry,
      ),
    );
    expect(JSON.stringify(await reports.adminGet(reportId))).not.toContain(support);
  }
  expect((await reports.adminGet(first))?.history.map((item) => item.actorEmail)).toEqual([
    expect.stringContaining("report-anonymise-student-"),
    null,
    null,
  ]);
  // El estudiante nunca recibe el historial ni quién lo atendió por esta vía.
  for (const row of await reports.listMine(student)) expect(row).not.toHaveProperty("history");
});

test("two people acting on one report at once keep a single, complete history", async () => {
  const student = await addAccount("race-student");
  const supports = [await addAccount("race-one"), await addAccount("race-two")];
  const reportId = await addReport(student);
  const outcomes = await Promise.all(
    supports.map((actor) => reports.adminUpdate(actor, reportId, { version: 1, assignToMe: true })),
  );
  expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(["updated", "version_conflict"]);
  expect((await storedHistory(reportId)).map((entry) => entry.action)).toEqual([
    "created",
    "assigned",
    "status_changed",
  ]);
});

test("answering while the actor's account is being deleted does not deadlock", async () => {
  const student = await addAccount("delete-student");
  const support = await addAccount("delete-support");
  const reportId = await addReport(student);
  await reports.adminUpdate(support, reportId, { version: 1, assignToMe: true });
  const deletion = new Client({ connectionString: source });
  await deletion.connect();
  try {
    // El orden de borrar una cuenta: primero su fila y después los reportes donde actuó.
    await deletion.query("BEGIN");
    await deletion.query("SELECT 1 FROM autenticacion.usuarios WHERE id = $1 FOR UPDATE", [
      support,
    ]);
    const answer = reports.adminUpdate(support, reportId, { version: 2, reply: "A la vez" }).then(
      (outcome) => outcome.kind,
      (error: Error) => error.message,
    );
    for (let attempt = 0; ; attempt++) {
      const waiting = await pool.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (waiting.rowCount) break;
      if (attempt > 200) throw new Error("The reply never waited for the account");
      await Bun.sleep(10);
    }
    await deletion.query("DELETE FROM autenticacion.usuarios WHERE id = $1", [support]);
    await deletion.query("COMMIT");
    expect(await answer).not.toContain("deadlock");
    expect(JSON.stringify(await storedHistory(reportId))).not.toContain(support);
  } finally {
    await deletion.end();
  }
});
