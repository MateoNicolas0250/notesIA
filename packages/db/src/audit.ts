import type { Pool, PoolClient } from "pg";
import type { AiProviderName } from "./ai-repository";
import type { PrivacyType } from "./privacy-repository";

/**
 * Datos del afectado que viven en otra tabla. Se guardan al escribir en
 * `dominio.auditoria.detalle`, con la misma forma que copió la migración 0068.
 */
type DocumentDetail = { kind: "document"; type: PrivacyType; version: number };
type ProviderDetail = { kind: "provider"; provider: AiProviderName };

/** Cada acción del panel con el detalle que le corresponde. */
export type AdminAuditEvent = { targetId: string } & (
  | { action: "privacy_document.created" | "privacy_document.published"; detail: DocumentDetail }
  | {
      action: "ai_provider.updated" | "ai_route.updated" | "ai_route.tested";
      detail: ProviderDetail;
    }
  | {
      action:
        | "role.assigned"
        | "role.changed"
        | "role.removed"
        | "account.suspended"
        | "account.reactivated"
        | "announcement.sent";
      detail?: never;
    }
);
/**
 * Acciones que se pueden leer: las que se escriben y las de las sugerencias editables, que la
 * migración 0072 retiró. Sus filas guardan el texto en `detalle` (`kind: "suggestion"`).
 */
export type AdminAuditAction =
  | AdminAuditEvent["action"]
  | "assistant_suggestion.created"
  | "assistant_suggestion.updated"
  | "assistant_suggestion.deleted";

/** Añade una acción del panel a la auditoría, dentro de la transacción de quien llama. */
export async function recordAdminAudit(
  client: Pool | PoolClient,
  actorId: string,
  event: AdminAuditEvent,
) {
  await client.query(
    `INSERT INTO dominio.auditoria (id, categoria, actor_id, accion, objetivo_id, detalle)
     VALUES ($1, 'admin', $2, $3, $4, $5)`,
    [crypto.randomUUID(), actorId, event.action, event.targetId, event.detail ?? null],
  );
}
