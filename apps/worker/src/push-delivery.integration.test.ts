import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  createAnnouncementRepository,
  createNotificationRepository,
  createPushDeliveryRepository,
  createPushDeviceRepository,
  createPushTokenCipher,
} from "@notesia/db";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for push integration tests");
const target = new URL(databaseUrl);
if (
  !["127.0.0.1", "localhost", "::1"].includes(target.hostname) ||
  target.pathname !== "/notesia_dev"
)
  throw new Error("Push integration tests only run against local notesia_dev");

const pool = new Pool({ connectionString: databaseUrl, max: 4 });
const announcements = createAnnouncementRepository(pool);
const notifications = createNotificationRepository(pool);
const devices = createPushDeviceRepository(pool);
const cipher = createPushTokenCipher(randomBytes(32).toString("base64"));
const deliveries = createPushDeliveryRepository(pool, cipher);
const adminId = crypto.randomUUID();
const users: string[] = [];
const daytime = new Date("2026-10-05T12:00:00.000Z");
/** 23:30 en UTC: dentro del «No molestar» predeterminado. */
const night = new Date("2026-10-05T23:30:00.000Z");

beforeAll(async () => {
  await pool.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Admin push', $2, true)`,
    [adminId, `push-admin-${adminId}@example.test`],
  );
});
// Cada prueba deja la cola vacía: al borrar la cuenta se van sus avisos y teléfonos.
afterEach(async () => {
  await pool.query("DELETE FROM autenticacion.usuarios WHERE id = ANY($1::uuid[])", [
    users.splice(0),
  ]);
});
afterAll(async () => {
  await pool.query("DELETE FROM autenticacion.usuarios WHERE id = $1", [adminId]);
  await pool.end();
});

async function createStudent(tokens: string[], push = true) {
  const userId = crypto.randomUUID();
  const email = `push-${userId}@example.test`;
  users.push(userId);
  await pool.query(
    `INSERT INTO autenticacion.usuarios (id, nombre, correo, correo_verificado)
     VALUES ($1, 'Prueba push', $2, false)`,
    [userId, email],
  );
  await pool.query(
    "UPDATE dominio.perfiles_usuario SET zona_horaria = 'Etc/UTC' WHERE usuario_id = $1",
    [userId],
  );
  await pool.query(
    "UPDATE dominio.preferencias_usuario SET push_habilitado = $2 WHERE usuario_id = $1",
    [userId, push],
  );
  const deviceIds: string[] = [];
  for (const token of tokens) deviceIds.push(await addDevice(userId, token));
  return { userId, email, deviceIds };
}

async function addDevice(userId: string, token: string, deviceId: string = crypto.randomUUID()) {
  expect(
    await devices.upsert(userId, deviceId, "android", cipher.encrypt(userId, deviceId, token)),
  ).toEqual({ kind: "saved" });
  return deviceId;
}

/** Aviso al estudiante por el camino real del panel; devuelve el id de la notificación. */
async function announce(student: { userId: string; email: string }) {
  const sent = await announcements.send(adminId, {
    id: crypto.randomUUID(),
    title: "Mantenimiento",
    body: "Esta noche la app estará en pausa.",
    recipientEmail: student.email,
  });
  if (sent.kind !== "sent") throw new Error("no se envió");
  const [notice] = await notifications.list(student.userId, null);
  if (!notice) throw new Error("Missing notification");
  return notice.id;
}

async function delivery(notificationId: string) {
  const result = await pool.query<{
    state: string | null;
    attempts: number;
    sent: boolean;
    leased: boolean;
    delaySeconds: number | null;
  }>(
    `SELECT envio_estado AS state, envio_intentos AS attempts, enviado_en IS NOT NULL AS sent,
       envio_arrendado_hasta IS NOT NULL AS leased,
       extract(epoch FROM envio_disponible_en - now())::float AS "delaySeconds"
     FROM dominio.notificaciones WHERE id = $1`,
    [notificationId],
  );
  const row = result.rows[0];
  if (!row) throw new Error("The notification disappeared");
  return row;
}

/** Adelanta lo programado, como si ya hubiera pasado la espera. */
const due = (notificationId: string) =>
  pool.query(
    `UPDATE dominio.notificaciones SET envio_disponible_en = now()
     WHERE id = $1 AND envio_disponible_en IS NOT NULL`,
    [notificationId],
  );

function recorder(answer: (token: string) => "sent" | "unregistered" | "fail" = () => "sent") {
  const tokens: string[] = [];
  return {
    tokens,
    send: async (token: string) => {
      tokens.push(token);
      const result = answer(token);
      if (result === "fail") throw new Error("FCM delivery failed");
      return result;
    },
  };
}

/** Pool que ejecuta `change` justo después de reservar el aviso de `userId`. */
function afterClaim(userId: string, change: () => Promise<unknown>) {
  const state = { ran: false };
  return {
    state,
    pool: {
      query: async (statement: string, values?: unknown[]) => {
        const result = await pool.query(statement, values);
        if (
          !state.ran &&
          statement.includes("WITH picked AS") &&
          result.rows[0]?.userId === userId
        ) {
          state.ran = true;
          await change();
        }
        return result;
      },
    } as unknown as Pool,
  };
}

test("one notification is pushed once to every phone of the student", async () => {
  const student = await createStudent(["phone-one", "phone-two", "phone-three"]);
  const id = await announce(student);
  expect(await delivery(id)).toMatchObject({ state: "pending", attempts: 0, sent: false });
  const sender = recorder();
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "sent" });
  expect(sender.tokens.sort()).toEqual(["phone-one", "phone-three", "phone-two"]);
  expect(await delivery(id)).toMatchObject({
    state: "done",
    attempts: 1,
    sent: true,
    leased: false,
  });
  await due(id);
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "empty" });
  expect(sender.tokens).toHaveLength(3);
  // El envío no toca lo que ve la app: sigue sin leer y con la versión con la que se marca.
  expect(await notifications.list(student.userId, null)).toMatchObject([
    { id, version: 1, readAt: null },
  ]);
  expect(await notifications.unreadCount(student.userId)).toBe(1);
  expect(await notifications.markRead(student.userId, id, 1)).toMatchObject({ version: 2 });
});

test("one success finishes the notification and unregistered phones are removed", async () => {
  const student = await createStudent(["works", "fails", "retired"]);
  const id = await announce(student);
  const sender = recorder((token) =>
    token === "works" ? "sent" : token === "fails" ? "fail" : "unregistered",
  );
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "sent" });
  expect(sender.tokens.sort()).toEqual(["fails", "retired", "works"]);
  expect(await delivery(id)).toMatchObject({ state: "done", sent: true });
  expect((await devices.list(student.userId)).map((device) => device.id).sort()).toEqual(
    student.deviceIds.slice(0, 2).sort(),
  );
  await due(id);
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "empty" });
});

test("when every phone fails the notification retries with backoff and dies at ten", async () => {
  const student = await createStudent(["down-one", "down-two"]);
  const id = await announce(student);
  const sender = recorder(() => "fail");
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "retry_scheduled" });
  const first = await delivery(id);
  expect(first).toMatchObject({ state: "pending", attempts: 1, sent: false, leased: false });
  expect(first.delaySeconds).toBeGreaterThan(5);
  expect(first.delaySeconds).toBeLessThanOrEqual(10);
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "empty" });
  expect(sender.tokens).toHaveLength(2);

  await pool.query("UPDATE dominio.notificaciones SET envio_intentos = 9 WHERE id = $1", [id]);
  await due(id);
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "retry_scheduled" });
  const last = await delivery(id);
  expect(last).toMatchObject({ state: "dead", attempts: 10, sent: false });
  expect(last.delaySeconds).toBeGreaterThan(3000);
  expect(last.delaySeconds).toBeLessThanOrEqual(3600);
  await due(id);
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "empty" });
  expect(await notifications.unreadCount(student.userId)).toBe(1);
});

test("quiet hours postpone the push without spending an attempt", async () => {
  const student = await createStudent(["sleeping"]);
  const id = await announce(student);
  const sender = recorder();
  expect(await deliveries.processOne(sender.send, night)).toEqual({ kind: "deferred" });
  expect(sender.tokens).toEqual([]);
  const state = await delivery(id);
  expect(state).toMatchObject({ state: "pending", attempts: 0, sent: false, leased: false });
  expect(state.delaySeconds).toBeGreaterThan(890);
  expect(state.delaySeconds).toBeLessThanOrEqual(900);
  await due(id);
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "sent" });
  expect(sender.tokens).toEqual(["sleeping"]);
});

test("a leased notification is not taken twice and an expired lease is taken again", async () => {
  const student = await createStudent(["leased"]);
  const id = await announce(student);
  const sender = recorder();
  const concurrent: unknown[] = [];
  expect(
    await deliveries.processOne(async (token) => {
      expect(await delivery(id)).toMatchObject({ state: "sending", attempts: 1, leased: true });
      concurrent.push(await deliveries.processOne(sender.send, daytime));
      // El arrendamiento vence y otro proceso lo toma: la respuesta del primero ya no cuenta.
      await pool.query(
        `UPDATE dominio.notificaciones SET envio_arrendado_hasta = now() - interval '1 second'
         WHERE id = $1`,
        [id],
      );
      concurrent.push(
        await deliveries.processOne(async () => {
          throw new Error("FCM delivery failed");
        }, daytime),
      );
      return sender.send(token);
    }, daytime),
  ).toEqual({ kind: "sent" });
  expect(concurrent).toEqual([{ kind: "empty" }, { kind: "retry_scheduled" }]);
  expect(await delivery(id)).toMatchObject({ state: "pending", attempts: 2, sent: false });
});

test("two workers at once push each notification only once", async () => {
  const first = await createStudent(["first-student"]);
  const second = await createStudent(["second-student"]);
  await announce(first);
  await announce(second);
  const sender = recorder();
  const results = await Promise.all(
    [0, 1, 2, 3].map(() => deliveries.processOne(sender.send, daytime)),
  );
  expect(results.filter((result) => result.kind === "sent")).toHaveLength(2);
  expect(sender.tokens.sort()).toEqual(["first-student", "second-student"]);
});

test("a phone refreshed while it answered unregistered is kept and retried", async () => {
  const student = await createStudent(["old-token"]);
  const deviceId = student.deviceIds[0] as string;
  const id = await announce(student);
  expect(
    await deliveries.processOne(async (token) => {
      expect(token).toBe("old-token");
      await addDevice(student.userId, "new-token", deviceId);
      return "unregistered";
    }, daytime),
  ).toEqual({ kind: "retry_scheduled" });
  expect(await delivery(id)).toMatchObject({ state: "pending", attempts: 0 });
  expect((await devices.list(student.userId)).map((device) => device.id)).toEqual([deviceId]);
  const sender = recorder();
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "sent" });
  expect(sender.tokens).toEqual(["new-token"]);
  expect(await delivery(id)).toMatchObject({ state: "done", sent: true });
});

test("an unregistered phone whose token did not change is removed", async () => {
  const student = await createStudent(["retired-token"]);
  const id = await announce(student);
  expect(await deliveries.processOne(async () => "unregistered", daytime)).toEqual({
    kind: "invalidated",
  });
  expect(await devices.list(student.userId)).toEqual([]);
  expect(await delivery(id)).toMatchObject({ state: "done", sent: false });
  await addDevice(student.userId, "reinstalled");
  await due(id);
  expect(await deliveries.processOne(async () => "sent", daytime)).toEqual({ kind: "empty" });
  expect(await notifications.unreadCount(student.userId)).toBe(1);
});

test("push opt-out committed after claim suppresses delivery", async () => {
  const student = await createStudent(["opt-out-token"]);
  const id = await announce(student);
  const interleaved = afterClaim(student.userId, () =>
    pool.query(
      "UPDATE dominio.preferencias_usuario SET push_habilitado = false WHERE usuario_id = $1",
      [student.userId],
    ),
  );
  const sender = recorder();
  expect(
    await createPushDeliveryRepository(interleaved.pool, cipher).processOne(sender.send, daytime),
  ).toEqual({ kind: "suppressed" });
  expect(interleaved.state.ran).toBe(true);
  expect(sender.tokens).toEqual([]);
  expect(await delivery(id)).toMatchObject({ state: "done", sent: false });
});

test("token refreshed after claim is used for delivery", async () => {
  const student = await createStudent(["old-claim-token"]);
  await announce(student);
  const interleaved = afterClaim(student.userId, () =>
    addDevice(student.userId, "current-token", student.deviceIds[0] as string),
  );
  const sender = recorder();
  expect(
    await createPushDeliveryRepository(interleaved.pool, cipher).processOne(sender.send, daytime),
  ).toEqual({ kind: "sent" });
  expect(interleaved.state.ran).toBe(true);
  expect(sender.tokens).toEqual(["current-token"]);
});

test("a push that waited too long or whose moment passed is not sent late", async () => {
  const student = await createStudent(["late-token"]);
  const old = await announce(student);
  // Por ejemplo, esperó toda la noche por el "No molestar" y ya es otro día.
  await pool.query(
    "UPDATE dominio.notificaciones SET creada_en = now() - interval '2 days' WHERE id = $1",
    [old],
  );
  const sender = recorder();
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "suppressed" });
  expect(await delivery(old)).toMatchObject({ state: "done", sent: false });

  const activityId = crypto.randomUUID();
  const reminder = crypto.randomUUID();
  await pool.query(
    `INSERT INTO dominio.actividades (id, usuario_id, tipo, titulo, prioridad)
     VALUES ($1, $2, 'academic_task', 'Informe', 'medium')`,
    [activityId, student.userId],
  );
  await pool.query(
    `INSERT INTO dominio.notificaciones
       (id, usuario_id, tipo, actividad_id, referencia_en, envio_estado, envio_disponible_en)
     VALUES ($1, $2, 'deadline_reminder', $3, now() - interval '1 minute', 'pending', now())`,
    [reminder, student.userId, activityId],
  );
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "suppressed" });
  expect(sender.tokens).toEqual([]);
});

test("a notice that did not go out as push is never pushed afterwards", async () => {
  const optedOut = await createStudent(["opted-out"], false);
  const withoutPhone = await createStudent([]);
  const forgotten = await createStudent(["forgotten"]);
  await pool.query(
    `UPDATE dominio.dispositivos_push SET actualizado_en = now() - interval '31 days'
     WHERE usuario_id = $1`,
    [forgotten.userId],
  );
  const ids = [await announce(optedOut), await announce(withoutPhone), await announce(forgotten)];
  await pool.query(
    "UPDATE dominio.preferencias_usuario SET push_habilitado = true WHERE usuario_id = $1",
    [optedOut.userId],
  );
  await addDevice(withoutPhone.userId, "bought-later");
  await addDevice(forgotten.userId, "reinstalled");
  const sender = recorder();
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "empty" });
  expect(sender.tokens).toEqual([]);
  for (const id of ids) expect(await delivery(id)).toMatchObject({ state: null, attempts: 0 });
});

test("removed and long unused phones are left out of a pending push", async () => {
  const student = await createStudent(["kept", "signed-out", "unused"]);
  await pool.query(
    `UPDATE dominio.dispositivos_push SET actualizado_en = now() - interval '31 days'
     WHERE usuario_id = $1 AND id = $2`,
    [student.userId, student.deviceIds[2]],
  );
  await announce(student);
  expect(await devices.remove(student.userId, student.deviceIds[1] as string)).toBe(true);
  const sender = recorder();
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "sent" });
  expect(sender.tokens).toEqual(["kept"]);

  const second = await announce(student);
  for (const device of await devices.list(student.userId))
    await devices.remove(student.userId, device.id);
  expect(await deliveries.processOne(sender.send, daytime)).toEqual({ kind: "suppressed" });
  expect(sender.tokens).toEqual(["kept"]);
  expect(await delivery(second)).toMatchObject({ state: "done", sent: false });
});

test("deleting the account removes its notices and pending pushes", async () => {
  const student = await createStudent(["deleted-account"]);
  const id = await announce(student);
  await pool.query("DELETE FROM autenticacion.usuarios WHERE id = $1", [student.userId]);
  expect(
    (await pool.query("SELECT 1 FROM dominio.notificaciones WHERE id = $1", [id])).rowCount,
  ).toBe(0);
  expect(await deliveries.processOne(async () => "sent", daytime)).toEqual({ kind: "empty" });
});
