import { currentTracePropagation, tracePropagation, withTraceSpan } from "@notesia/observability";
import type { Pool } from "pg";
import { createAuthMailCipher } from "./auth-mail-crypto";

const MAX_ATTEMPTS = 5;

type ClaimedMail = {
  id: string;
  userId: string;
  email: string;
  payload: Buffer;
  attempts: number;
  expiresAt: Date;
  traceId: string | null;
  sourceSpanId: string | null;
};

/** Cada tipo se cifra con su propia clave. */
const PURPOSES = {
  recovery: "notesia-recovery-mail-v1",
  verification: "notesia-verification-mail-v1",
} as const;

export type AuthMailType = keyof typeof PURPOSES;

/**
 * Cola de un tipo de correo de acceso. Ambos comparten tabla, así que cada consulta filtra por
 * `tipo`: el de otro tipo no se podría descifrar.
 */
export function createAuthMailRepository(pool: Pool, secret: string, type: AuthMailType) {
  const cipher = createAuthMailCipher(secret, PURPOSES[type]);
  return {
    async enqueue(userId: string, link: string, ttlSeconds: number) {
      const id = crypto.randomUUID();
      const payload = cipher.encrypt(id, userId, link);
      await withTraceSpan(
        { name: `db.${type}-mail.enqueue`, component: "database", target: "postgresql" },
        async () => {
          const trace = currentTracePropagation();
          await pool.query(
            `INSERT INTO autenticacion.correos_autenticacion
              (id, usuario_id, contenido_cifrado, expira_en, traza_id, span_origen_id, tipo)
             VALUES ($1, $2, $3, now() + $4::integer * interval '1 second', $5, $6, $7)`,
            [id, userId, payload, ttlSeconds, trace?.traceId ?? null, trace?.spanId ?? null, type],
          );
        },
      );
      return id;
    },
    async processOne(deliver: (email: string, link: string) => Promise<void>) {
      const claim = await pool.query<ClaimedMail>(
        `WITH next_mail AS (
           SELECT id FROM autenticacion.correos_autenticacion
           WHERE tipo = $1 AND estado IN ('pending', 'sending') AND disponible_en <= now()
           ORDER BY disponible_en, id FOR UPDATE SKIP LOCKED LIMIT 1
         ), claimed AS (
           UPDATE autenticacion.correos_autenticacion m
           SET estado = 'sending', intentos = m.intentos + 1,
             disponible_en = now() + interval '2 minutes'
           FROM next_mail WHERE m.id = next_mail.id AND m.tipo = $1
           RETURNING m.id, m.usuario_id, m.contenido_cifrado, m.intentos, m.expira_en,
             m.traza_id, m.span_origen_id
         )
         SELECT c.id, c.usuario_id AS "userId", u.correo AS email,
           c.contenido_cifrado AS payload, c.intentos AS attempts,
           c.expira_en AS "expiresAt", c.traza_id AS "traceId",
           c.span_origen_id AS "sourceSpanId"
         FROM claimed c JOIN autenticacion.usuarios u ON u.id = c.usuario_id`,
        [type],
      );
      const mail = claim.rows[0];
      if (!mail) return { kind: "empty" as const };
      return withTraceSpan(
        {
          name: `worker.${type}-mail`,
          component: "worker",
          parent: tracePropagation(mail.traceId, mail.sourceSpanId),
        },
        async () => {
          if (mail.expiresAt <= new Date()) {
            await pool.query(
              `UPDATE autenticacion.correos_autenticacion
               SET estado = 'dead', contenido_cifrado = NULL, procesado_en = now()
               WHERE id = $1 AND tipo = $3 AND estado = 'sending' AND intentos = $2`,
              [mail.id, mail.attempts, type],
            );
            return { kind: "expired" as const };
          }
          try {
            await deliver(mail.email, cipher.decrypt(mail.id, mail.userId, mail.payload));
            await pool.query(
              `UPDATE autenticacion.correos_autenticacion
               SET estado = 'done', contenido_cifrado = NULL, procesado_en = now()
               WHERE id = $1 AND tipo = $3 AND estado = 'sending' AND intentos = $2`,
              [mail.id, mail.attempts, type],
            );
            return { kind: "delivered" as const };
          } catch {
            await pool.query(
              `UPDATE autenticacion.correos_autenticacion
               SET estado = CASE WHEN intentos >= $3 THEN 'dead' ELSE 'pending' END,
                 contenido_cifrado = CASE WHEN intentos >= $3 THEN NULL ELSE contenido_cifrado END,
                 disponible_en = now() + least(interval '2 minutes',
                   power(2, least(intentos, 5)) * interval '5 seconds'),
                 procesado_en = CASE WHEN intentos >= $3 THEN now() ELSE NULL END
               WHERE id = $1 AND tipo = $4 AND estado = 'sending' AND intentos = $2`,
              [mail.id, mail.attempts, MAX_ATTEMPTS, type],
            );
            return { kind: "retry_scheduled" as const };
          }
        },
      );
    },
  };
}

export type AuthMailRepository = ReturnType<typeof createAuthMailRepository>;
