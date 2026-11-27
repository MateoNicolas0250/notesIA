import { createHash, createHmac } from "node:crypto";
import type { DeletionPolicy } from "@notesia/config";
import type { Pool, PoolClient } from "pg";
import { revokeUserSecureSessions } from "./auth-secure-storage";

export type DeletionRequest = {
  status: "pending" | "blocked";
  blockedReason: "last_admin" | "policy_mismatch" | null;
  requestedAt: Date;
  executeAt: Date;
};

type StoredDeletionRequest = DeletionRequest & { policyHash: Buffer };
const columns = `eliminacion_estado AS status, eliminacion_motivo_bloqueo AS "blockedReason",
  eliminacion_solicitada_en AS "requestedAt",
  eliminacion_ejecutar_en AS "executeAt"`;

function subjectHash(policy: DeletionPolicy, userId: string) {
  return createHmac("sha256", policy.auditKey).update(`account-deletion:${userId}`).digest();
}

function policyFingerprint(policy: DeletionPolicy) {
  return createHash("sha256")
    .update("notesia-account-deletion-policy-v1")
    .update(policy.auditKey)
    .update(`:${policy.graceDays}:${policy.auditRetentionDays}`)
    .digest();
}

/** Una solicitud bloqueada deja de estar pendiente; conserva sus fechas y su política. */
async function block(client: PoolClient, userId: string, reason: "last_admin" | "policy_mismatch") {
  await client.query(
    `UPDATE autenticacion.usuarios
     SET eliminacion_estado = 'blocked', eliminacion_motivo_bloqueo = $2 WHERE id = $1`,
    [userId, reason],
  );
}

/** Si la cuenta es la única de administración activa; se consulta con el bloqueo de roles. */
async function isLastAdmin(client: PoolClient, userId: string) {
  const result = await client.query<{ last: boolean }>(
    `SELECT count(*) <= 1 AS last FROM autenticacion.usuarios
     WHERE rol = 'admin' AND suspendido_en IS NULL
     HAVING bool_or(id = $1)`,
    [userId],
  );
  return result.rows[0]?.last ?? false;
}

async function audit(
  client: PoolClient,
  policy: DeletionPolicy,
  userId: string,
  action: "requested" | "cancelled" | "completed",
  at: Date,
) {
  await client.query(
    `INSERT INTO dominio.auditoria
      (id, categoria, sujeto_hash, accion, registrado_en, expira_en)
     VALUES ($1,'deletion',$2,$3,$4,$4::timestamptz + $5::integer * interval '1 day')`,
    [crypto.randomUUID(), subjectHash(policy, userId), action, at, policy.auditRetentionDays],
  );
}

export function createAccountDeletionRepository(
  pool: Pool,
  policy: DeletionPolicy,
  authSecret?: string,
) {
  const fingerprint = policyFingerprint(policy);
  return {
    async get(userId: string) {
      const result = await pool.query<DeletionRequest>(
        `SELECT ${columns} FROM autenticacion.usuarios
         WHERE id = $1 AND eliminacion_estado IS NOT NULL`,
        [userId],
      );
      return result.rows[0] ?? null;
    },
    async request(userId: string, at = new Date()) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext('notesia-admin-roles'))");
        if (await isLastAdmin(client, userId)) {
          await client.query("ROLLBACK");
          return { kind: "last_admin" as const };
        }
        const current = await client.query<StoredDeletionRequest>(
          `SELECT ${columns}, eliminacion_politica_hash AS "policyHash" FROM autenticacion.usuarios
           WHERE id = $1 FOR NO KEY UPDATE`,
          [userId],
        );
        if (current.rows[0]?.status === "pending") {
          if (!current.rows[0].policyHash.equals(fingerprint)) {
            await client.query("ROLLBACK");
            return { kind: "policy_mismatch" as const };
          }
          await client.query("COMMIT");
          return { kind: "scheduled" as const, request: current.rows[0] };
        }
        const result = await client.query<DeletionRequest>(
          `UPDATE autenticacion.usuarios SET eliminacion_estado = 'pending',
             eliminacion_motivo_bloqueo = NULL, eliminacion_politica_hash = $4,
             eliminacion_solicitada_en = $2,
             eliminacion_ejecutar_en = $2::timestamptz + $3::integer * interval '1 day'
           WHERE id = $1 RETURNING ${columns}`,
          [userId, at, policy.graceDays, fingerprint],
        );
        if (!result.rowCount) throw new Error("Account not found");
        await audit(client, policy, userId, "requested", at);
        await client.query("COMMIT");
        return { kind: "scheduled" as const, request: result.rows[0] as DeletionRequest };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async cancel(userId: string, at = new Date()) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const deleted = await client.query(
          `UPDATE autenticacion.usuarios SET eliminacion_estado = NULL,
             eliminacion_motivo_bloqueo = NULL, eliminacion_politica_hash = NULL,
             eliminacion_solicitada_en = NULL, eliminacion_ejecutar_en = NULL
           WHERE id = $1 AND eliminacion_estado IS NOT NULL`,
          [userId],
        );
        if (deleted.rowCount) await audit(client, policy, userId, "cancelled", at);
        await client.query("COMMIT");
        return Boolean(deleted.rowCount);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async processDue() {
      if (!authSecret) throw new Error("BETTER_AUTH_SECRET is required for account deletion");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext('notesia-admin-roles'))");
        const due = await client.query<{ userId: string; policyHash: Buffer }>(
          // FOR UPDATE, como el borrado que sigue. La cuenta guarda la revisión de
          // planificación: una escritura en curso que ya la referencia (su clave de
          // idempotencia) la actualizará después. Con un bloqueo más débil las dos se esperarían
          // entre sí; así esta vuelta salta la cuenta y la borra en la siguiente.
          `SELECT id AS "userId", eliminacion_politica_hash AS "policyHash"
           FROM autenticacion.usuarios
           WHERE eliminacion_estado = 'pending' AND eliminacion_ejecutar_en <= now()
           ORDER BY eliminacion_ejecutar_en, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        );
        const userId = due.rows[0]?.userId;
        if (!userId) {
          await client.query("COMMIT");
          return "empty" as const;
        }
        if (!due.rows[0]?.policyHash.equals(fingerprint)) {
          await block(client, userId, "policy_mismatch");
          await client.query("COMMIT");
          return "blocked" as const;
        }
        if (await isLastAdmin(client, userId)) {
          await block(client, userId, "last_admin");
          await client.query("COMMIT");
          return "blocked" as const;
        }
        await revokeUserSecureSessions(client, authSecret, userId);
        await audit(client, policy, userId, "completed", new Date());
        await client.query(`DELETE FROM autenticacion.usuarios WHERE id = $1`, [userId]);
        await client.query("COMMIT");
        return "completed" as const;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async purgeExpiredAudit() {
      const result = await pool.query<{ count: number }>(
        "SELECT dominio.purgar_auditoria_eliminaciones() AS count",
      );
      return result.rows[0]?.count ?? 0;
    },
  };
}

export type AccountDeletionRepository = ReturnType<typeof createAccountDeletionRepository>;
