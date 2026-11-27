import { legalDocuments } from "@notesia/contracts";
import type { Pool } from "pg";

type Request = (path: string, init?: RequestInit) => Response | Promise<Response>;

/** Para tests: deja en la cuenta la aceptación de los tres textos vigentes. */
export async function seedAcceptedConsents(db: Pool, userId: string) {
  const version = (type: string) => legalDocuments.find((item) => item.type === type)?.version;
  await db.query(
    `UPDATE autenticacion.usuarios SET terminos_version = $2, terminos_aceptados_en = now(),
       privacidad_version = $3, privacidad_aceptada_en = now(),
       consentimiento_ia_version = $4, consentimiento_ia_decision = 'accepted',
       consentimiento_ia_en = now()
     WHERE id = $1`,
    [userId, version("terms"), version("privacy"), version("ai")],
  );
}

/**
 * Para tests: acepta con la cookie dada la versión vigente de términos,
 * privacidad e IA. Sin eso, la API bloquea la app con CONSENT_REQUIRED.
 */
export async function acceptCurrentDocuments(request: Request, cookie: string) {
  const response = await request("/v1/privacy/documents?language=es");
  const documents = (await response.json()) as Array<{ id: string; type: string }>;
  for (const document of documents) {
    const accepted = await request("/v1/me/consents", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ documentId: document.id }),
    });
    if (accepted.status !== 200) throw new Error(`No se aceptó el documento ${document.id}`);
  }
}
