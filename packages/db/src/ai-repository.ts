import type { Pool } from "pg";
import { recordAdminAudit } from "./audit";

export type AiProviderName = "openai" | "anthropic" | "deepseek";
/** Casos que el panel configura y el gateway ejecuta. */
export type AiUseCaseName = "assistant_chat" | "onboarding_setup";
/** uso_ia conserva también el consumo de los casos retirados. */
export type AiUsageUseCaseName =
  | AiUseCaseName
  | "extract_activity"
  | "estimate_duration"
  | "explain_risk"
  | "explain_replan"
  | "propose_subtasks";
export type AiRouteConfig = {
  useCase: AiUseCaseName;
  provider: AiProviderName;
  encryptedKey: Buffer;
  modelId: string;
  timeoutMs: number;
  maxOutputTokens: number;
  dailyBudgetTokens: number;
  inputPriceUsdPerMillion: string | null;
  outputPriceUsdPerMillion: string | null;
};
export type AiUsageStatus = "success" | "error" | "invalid" | "timeout";
export type AiFallbackReason =
  | "not_configured"
  | "rate_limited"
  | "budget_exhausted"
  | "invalid_output"
  | "provider_unavailable";

function safeTotal(value: string) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0)
    throw new Error("AI usage total is out of range");
  return number;
}

/** Cada uso con la fila de su proveedor; solo las filas de uso tienen proveedor. */
const routeSource = `FROM dominio.configuracion_ia u
  JOIN dominio.configuracion_ia p ON p.clave = u.proveedor_clave`;
const routeSettings = `u.clave AS "useCase", p.clave AS provider, u.modelo_id AS "modelId",
  u.tiempo_limite_ms AS "timeoutMs", u.maximo_salida_tokens AS "maxOutputTokens",
  u.presupuesto_diario_tokens AS "dailyBudgetTokens",
  u.precio_entrada_usd_millon::text AS "inputPriceUsdPerMillion",
  u.precio_salida_usd_millon::text AS "outputPriceUsdPerMillion"`;
const providerSource = "FROM dominio.configuracion_ia WHERE clave = $1 AND tipo = 'provider'";

export function createAiRepository(pool: Pool) {
  return {
    async usageSummary(from: string, through: string) {
      const result = await pool.query<{
        useCase: AiUsageUseCaseName;
        provider: AiProviderName;
        status: "reserved" | "unknown" | AiUsageStatus;
        requests: string;
        reservedTokens: string;
        inputTokens: string;
        outputTokens: string;
        knownCostUsd: string;
        totalCostUsd: string | null;
        uncostedRequests: string;
        averageDurationMs: number | null;
        p95DurationMs: number | null;
        unmeasuredRequests: string;
      }>(
        `SELECT caso AS "useCase", proveedor AS provider, estado AS status,
           count(*)::text AS requests,
           sum(tokens_reservados)::text AS "reservedTokens",
           sum(tokens_entrada)::text AS "inputTokens",
           sum(tokens_salida)::text AS "outputTokens",
           coalesce(sum(costo_usd), 0)::numeric(24,9)::text AS "knownCostUsd",
           CASE WHEN count(*) FILTER (WHERE costo_usd IS NULL) = 0
             THEN sum(costo_usd)::numeric(24,9)::text ELSE NULL END AS "totalCostUsd",
           count(*) FILTER (WHERE costo_usd IS NULL)::text AS "uncostedRequests",
           round(avg(duracion_ms))::integer AS "averageDurationMs",
           percentile_disc(0.95) WITHIN GROUP (ORDER BY duracion_ms) AS "p95DurationMs",
           count(*) FILTER (WHERE duracion_ms IS NULL)::text AS "unmeasuredRequests"
         FROM dominio.uso_ia
         WHERE registrado_en >= ($1::date::timestamp AT TIME ZONE 'UTC')
           AND registrado_en < ($2::date::timestamp AT TIME ZONE 'UTC')
         GROUP BY caso, proveedor, estado
         ORDER BY caso, proveedor, estado`,
        [from, through],
      );
      return result.rows.map((row) => ({
        useCase: row.useCase,
        provider: row.provider,
        status: row.status,
        requests: safeTotal(row.requests),
        reservedTokens: safeTotal(row.reservedTokens),
        inputTokens: safeTotal(row.inputTokens),
        outputTokens: safeTotal(row.outputTokens),
        knownCostUsd: row.knownCostUsd,
        totalCostUsd: row.totalCostUsd,
        uncostedRequests: safeTotal(row.uncostedRequests),
        averageDurationMs: row.averageDurationMs,
        p95DurationMs: row.p95DurationMs,
        unmeasuredRequests: safeTotal(row.unmeasuredRequests),
      }));
    },
    /**
     * Sin documento de IA publicado, el uso de IA queda cubierto por los términos
     * y la privacidad que se aceptan al registrarse (la API ya exige esos).
     */
    async hasCurrentConsent(userId: string) {
      const published = await pool.query(
        `SELECT 1 FROM dominio.documentos_privacidad
         WHERE tipo = 'ai' AND publicado_en IS NOT NULL LIMIT 1`,
      );
      if (published.rowCount === 0) return true;
      const result = await pool.query(
        `SELECT 1 FROM dominio.consentimientos c
         JOIN dominio.documentos_privacidad d ON d.id = c.documento_id
         WHERE c.usuario_id = $1 AND d.tipo = 'ai' AND c.decision = 'accepted'
           AND c.id = (
             SELECT latest.id FROM dominio.consentimientos latest
             JOIN dominio.documentos_privacidad ld ON ld.id = latest.documento_id
             WHERE latest.usuario_id = $1 AND ld.tipo = 'ai'
             ORDER BY latest.orden DESC LIMIT 1
           )
           AND NOT EXISTS (
             SELECT 1 FROM dominio.documentos_privacidad newer
             WHERE newer.tipo = 'ai' AND newer.idioma = d.idioma
               AND newer.publicado_en IS NOT NULL AND newer.version > d.version
           ) LIMIT 1`,
        [userId],
      );
      return result.rowCount === 1;
    },
    async route(useCase: AiUseCaseName) {
      const result = await pool.query<AiRouteConfig>(
        `SELECT ${routeSettings}, p.clave_cifrada AS "encryptedKey" ${routeSource}
         WHERE u.clave = $1 AND u.habilitado AND p.habilitado`,
        [useCase],
      );
      return result.rows[0] ?? null;
    },
    async adminRoute(useCase: AiUseCaseName) {
      const result = await pool.query<AiRouteConfig>(
        `SELECT ${routeSettings}, p.clave_cifrada AS "encryptedKey" ${routeSource}
         WHERE u.clave = $1`,
        [useCase],
      );
      return result.rows[0] ?? null;
    },
    async recordTest(actorId: string, provider: AiProviderName) {
      const configured = await pool.query<{ id: string }>(`SELECT id ${providerSource}`, [
        provider,
      ]);
      const targetId = configured.rows[0]?.id;
      if (targetId)
        await recordAdminAudit(pool, actorId, {
          action: "ai_route.tested",
          targetId,
          detail: { kind: "provider", provider },
        });
    },
    async reconcileAbandoned(limit = 500) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500)
        throw new Error("Invalid AI reconciliation batch size");
      const result = await pool.query(
        `WITH stale AS (
           SELECT id FROM dominio.uso_ia
           WHERE estado = 'reserved' AND registrado_en < now() - interval '5 minutes'
           ORDER BY registrado_en, id FOR UPDATE SKIP LOCKED LIMIT $1
         )
         UPDATE dominio.uso_ia usage SET estado = 'unknown'
         FROM stale WHERE usage.id = stale.id`,
        [limit],
      );
      return result.rowCount ?? 0;
    },
    async reserve(userId: string, route: AiRouteConfig, promptVersion: number, tokens: number) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `ai-budget:${route.useCase}`,
        ]);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `ai-user-rate:${userId}`,
        ]);
        const total = await client.query<{ used: string }>(
          `SELECT coalesce(sum(tokens_reservados), 0)::text AS used FROM dominio.uso_ia
           WHERE caso = $1 AND registrado_en >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
          [route.useCase],
        );
        const recent = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM dominio.uso_ia
           WHERE usuario_id = $1 AND registrado_en >= now() - interval '1 minute'`,
          [userId],
        );
        if (Number(recent.rows[0]?.count ?? 0) >= 10) {
          await client.query("ROLLBACK");
          return { kind: "rate_limited" as const };
        }
        if (Number(total.rows[0]?.used ?? 0) + tokens > route.dailyBudgetTokens) {
          await client.query("ROLLBACK");
          return { kind: "budget_exhausted" as const };
        }
        const id = crypto.randomUUID();
        await client.query(
          `INSERT INTO dominio.uso_ia
           (id, usuario_id, caso, proveedor, modelo_id, version_instrucciones, estado, tokens_reservados,
            precio_entrada_usd_millon, precio_salida_usd_millon)
           VALUES ($1,$2,$3,$4,$5,$6,'reserved',$7,$8,$9)`,
          [
            id,
            userId,
            route.useCase,
            route.provider,
            route.modelId,
            promptVersion,
            tokens,
            route.inputPriceUsdPerMillion,
            route.outputPriceUsdPerMillion,
          ],
        );
        await client.query("COMMIT");
        return { kind: "reserved" as const, id };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async finish(
      id: string,
      status: AiUsageStatus,
      inputTokens: number,
      outputTokens: number,
      usageReported: boolean,
      durationMs: number,
    ) {
      await pool.query(
        `UPDATE dominio.uso_ia SET estado = $2, tokens_entrada = $3,
           tokens_salida = $4, uso_reportado = $5, duracion_ms = $6,
           costo_usd = CASE WHEN $5::boolean AND precio_entrada_usd_millon IS NOT NULL
             AND precio_salida_usd_millon IS NOT NULL
             THEN round(($3::integer * precio_entrada_usd_millon +
               $4::integer * precio_salida_usd_millon) / 1000000, 9)
             ELSE NULL END
           WHERE id = $1 AND estado IN ('reserved', 'unknown')`,
        [id, status, inputTokens, outputTokens, usageReported, durationMs],
      );
    },
    async listProviders() {
      const result = await pool.query<{
        id: string;
        provider: AiProviderName;
        enabled: boolean;
        updatedAt: Date;
      }>(
        `SELECT id, clave AS provider, habilitado AS enabled, actualizado_en AS "updatedAt"
         FROM dominio.configuracion_ia WHERE tipo = 'provider' ORDER BY clave`,
      );
      return result.rows;
    },
    async upsertProvider(
      actorId: string,
      provider: AiProviderName,
      encryptedKey: Buffer | null,
      enabled: boolean,
    ) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const existing = await client.query<{ id: string }>(
          `SELECT id ${providerSource} FOR UPDATE`,
          [provider],
        );
        const id = existing.rows[0]?.id ?? crypto.randomUUID();
        if (!existing.rowCount && !encryptedKey) {
          await client.query("ROLLBACK");
          return null;
        }
        if (existing.rowCount) {
          await client.query(
            `UPDATE dominio.configuracion_ia SET clave_cifrada = coalesce($2, clave_cifrada),
               habilitado = $3, actualizado_en = now() WHERE id = $1`,
            [id, encryptedKey, enabled],
          );
        } else {
          await client.query(
            `INSERT INTO dominio.configuracion_ia (id, clave, tipo, clave_cifrada, habilitado)
             VALUES ($1,$2,'provider',$3,$4)`,
            [id, provider, encryptedKey, enabled],
          );
        }
        await recordAdminAudit(client, actorId, {
          action: "ai_provider.updated",
          targetId: id,
          detail: { kind: "provider", provider },
        });
        await client.query("COMMIT");
        return { id, provider, enabled };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async listRoutes() {
      const result = await pool.query<Omit<AiRouteConfig, "encryptedKey"> & { enabled: boolean }>(
        `SELECT ${routeSettings}, u.habilitado AS enabled ${routeSource} ORDER BY u.clave`,
      );
      return result.rows;
    },
    async upsertRoute(
      actorId: string,
      route: {
        useCase: AiUseCaseName;
        provider: AiProviderName;
        modelId: string;
        timeoutMs: number;
        maxOutputTokens: number;
        dailyBudgetTokens: number;
        inputPriceUsdPerMillion: string;
        outputPriceUsdPerMillion: string;
        enabled: boolean;
      },
    ) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const provider = await client.query<{ id: string }>(
          `SELECT id ${providerSource} FOR UPDATE`,
          [route.provider],
        );
        if (!provider.rows[0]) {
          await client.query("ROLLBACK");
          return false;
        }
        await client.query(
          `INSERT INTO dominio.configuracion_ia
           (clave, tipo, proveedor_clave, modelo_id, tiempo_limite_ms, maximo_salida_tokens,
            presupuesto_diario_tokens, habilitado, precio_entrada_usd_millon,
            precio_salida_usd_millon)
           VALUES ($1,'use',$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (clave) DO UPDATE SET proveedor_clave = EXCLUDED.proveedor_clave,
             modelo_id = EXCLUDED.modelo_id, tiempo_limite_ms = EXCLUDED.tiempo_limite_ms,
             maximo_salida_tokens = EXCLUDED.maximo_salida_tokens,
             presupuesto_diario_tokens = EXCLUDED.presupuesto_diario_tokens,
             habilitado = EXCLUDED.habilitado,
             precio_entrada_usd_millon = EXCLUDED.precio_entrada_usd_millon,
             precio_salida_usd_millon = EXCLUDED.precio_salida_usd_millon,
             actualizado_en = now()`,
          [
            route.useCase,
            route.provider,
            route.modelId,
            route.timeoutMs,
            route.maxOutputTokens,
            route.dailyBudgetTokens,
            route.enabled,
            route.inputPriceUsdPerMillion,
            route.outputPriceUsdPerMillion,
          ],
        );
        await recordAdminAudit(client, actorId, {
          action: "ai_route.updated",
          targetId: provider.rows[0].id,
          detail: { kind: "provider", provider: route.provider },
        });
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

export type AiRepository = ReturnType<typeof createAiRepository>;
