import type { Pool } from "pg";
import {
  type LegalDocumentType,
  legalDocumentIdentities,
  legalDocuments,
} from "../../contracts/src/legal-documents";

export type PrivacyType = LegalDocumentType;
export type PrivacyLanguage = "es" | "en";
export type PrivacyDecision = "accepted" | "revoked";

export type PrivacyDocument = {
  id: string;
  type: PrivacyType;
  version: number;
  language: PrivacyLanguage;
  content: string;
  publishedAt: Date;
};
export type ConsentRecord = {
  id: string;
  documentId: string;
  type: PrivacyType;
  version: number;
  language: PrivacyLanguage;
  decision: PrivacyDecision;
  recordedAt: Date;
};

/** La cuenta guarda, por tipo, la versión de su última decisión; la de IA puede revocarse. */
type DecisionRow = {
  type: PrivacyType;
  version: number;
  decision: PrivacyDecision;
  recordedAt: Date;
};

const decisionsSql = `SELECT current.type, current.version, current.decision, current."recordedAt"
  FROM autenticacion.usuarios u
  CROSS JOIN LATERAL (VALUES
    ('ai', u.consentimiento_ia_version, u.consentimiento_ia_decision, u.consentimiento_ia_en),
    ('privacy', u.privacidad_version, 'accepted', u.privacidad_aceptada_en),
    ('terms', u.terminos_version, 'accepted', u.terminos_aceptados_en)
  ) current (type, version, decision, "recordedAt")
  WHERE u.id = $1 AND current.version IS NOT NULL
  ORDER BY current.type`;

/** Escribe la aceptación solo si cambia: repetirla conserva la fecha de la primera. */
const acceptSql: Record<PrivacyType, string> = {
  terms: `UPDATE autenticacion.usuarios SET terminos_version = $2, terminos_aceptados_en = now()
    WHERE id = $1 AND terminos_version IS DISTINCT FROM $2`,
  privacy: `UPDATE autenticacion.usuarios
    SET privacidad_version = $2, privacidad_aceptada_en = now()
    WHERE id = $1 AND privacidad_version IS DISTINCT FROM $2`,
  ai: `UPDATE autenticacion.usuarios SET consentimiento_ia_version = $2,
      consentimiento_ia_decision = 'accepted', consentimiento_ia_en = now()
    WHERE id = $1 AND (consentimiento_ia_version IS DISTINCT FROM $2
      OR consentimiento_ia_decision IS DISTINCT FROM 'accepted')`,
};

/** El registro lleva el id del documento: no queda historial que distinga decisiones. */
function toRecord({ type, version, decision, recordedAt }: DecisionRow): ConsentRecord | null {
  const document = legalDocumentIdentities.find(
    (item) => item.type === type && item.version === version,
  );
  if (!document) return null;
  const { id, language } = document;
  return { id, documentId: id, type, version, language, decision, recordedAt };
}

const currentDocuments = (language: PrivacyLanguage) =>
  legalDocuments.filter((document) => document.language === language);

export function createPrivacyRepository(pool: Pool) {
  async function currentConsents(userId: string) {
    const result = await pool.query<DecisionRow>(decisionsSql, [userId]);
    return result.rows.flatMap((row) => toRecord(row) ?? []);
  }
  const consentOf = async (userId: string, type: PrivacyType) =>
    (await currentConsents(userId)).find((consent) => consent.type === type) ?? null;

  return {
    async published(language: PrivacyLanguage): Promise<PrivacyDocument[]> {
      return currentDocuments(language).map((document) => ({
        ...document,
        publishedAt: new Date(document.publishedAt),
      }));
    },
    /** Ids de la versión vigente de términos, privacidad e IA: los que exige usar la app. */
    async requiredDocumentIds(language: PrivacyLanguage) {
      return currentDocuments(language).map((document) => document.id);
    },
    /** Hay algún documento obligatorio vigente cuya última decisión no es aceptarlo. */
    async missingRequired(userId: string, language: PrivacyLanguage) {
      const accepted = new Set(
        (await currentConsents(userId))
          .filter((consent) => consent.decision === "accepted")
          .map((consent) => consent.documentId),
      );
      return currentDocuments(language).some((document) => !accepted.has(document.id));
    },
    currentConsents,
    async accept(userId: string, documentId: string) {
      const document = legalDocuments.find((item) => item.id === documentId);
      if (!document) return null;
      await pool.query(acceptSql[document.type], [userId, document.version]);
      return consentOf(userId, document.type);
    },
    async revokeAi(userId: string) {
      await pool.query(
        `UPDATE autenticacion.usuarios
         SET consentimiento_ia_decision = 'revoked', consentimiento_ia_en = now()
         WHERE id = $1 AND consentimiento_ia_decision = 'accepted'`,
        [userId],
      );
      return consentOf(userId, "ai");
    },
  };
}

export type PrivacyRepository = ReturnType<typeof createPrivacyRepository>;
