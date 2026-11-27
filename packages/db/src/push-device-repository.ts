import type { Pool } from "pg";

/**
 * Condición SQL con la que un aviso nuevo sale también como push: el estudiante lo activó y usó
 * algún teléfono en los últimos 30 días. `preferences` es el alias de `preferencias_usuario`.
 * El aviso que no la cumple se queda solo en la app y no se envía después.
 */
export const wantsPushSql = (preferences: string) =>
  `(${preferences}.push_habilitado AND EXISTS (SELECT 1 FROM dominio.dispositivos_push device
     WHERE device.usuario_id = ${preferences}.usuario_id
       AND device.actualizado_en >= now() - interval '30 days'))`;

export function createPushDeviceRepository(pool: Pool) {
  return {
    async list(userId: string) {
      const result = await pool.query<{ id: string; platform: "android" | "ios"; updatedAt: Date }>(
        `SELECT id, plataforma AS platform, actualizado_en AS "updatedAt"
         FROM dominio.dispositivos_push WHERE usuario_id = $1
         ORDER BY actualizado_en DESC, id DESC`,
        [userId],
      );
      return result.rows;
    },
    async upsert(
      userId: string,
      deviceId: string,
      platform: "android" | "ios",
      encryptedToken: Buffer,
    ) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `push-devices:${userId}`,
        ]);
        const count = await client.query<{ count: string; exists: boolean }>(
          `SELECT count(*)::text AS count, bool_or(id = $2) AS exists
           FROM dominio.dispositivos_push WHERE usuario_id = $1`,
          [userId, deviceId],
        );
        if (!count.rows[0]?.exists && Number(count.rows[0]?.count ?? 0) >= 5) {
          await client.query("ROLLBACK");
          return { kind: "limit_reached" as const };
        }
        await client.query(
          `INSERT INTO dominio.dispositivos_push
           (usuario_id, id, plataforma, token_cifrado) VALUES ($1,$2,$3,$4)
           ON CONFLICT (usuario_id, id) DO UPDATE SET plataforma = EXCLUDED.plataforma,
             token_cifrado = EXCLUDED.token_cifrado, actualizado_en = now()`,
          [userId, deviceId, platform, encryptedToken],
        );
        await client.query("COMMIT");
        return { kind: "saved" as const };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async remove(userId: string, deviceId: string) {
      const result = await pool.query(
        "DELETE FROM dominio.dispositivos_push WHERE usuario_id = $1 AND id = $2",
        [userId, deviceId],
      );
      return result.rowCount === 1;
    },
  };
}
export type PushDeviceRepository = ReturnType<typeof createPushDeviceRepository>;
