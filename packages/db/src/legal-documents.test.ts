import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { legalDocumentIdentities, legalDocuments } from "../../contracts/src/index";
import { previousLegalDocuments } from "../../contracts/src/legal-documents-previous";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** La versión 1 de cada texto, tal como estaba publicada. No cambia: un texto nuevo es otra versión. */
const VERSION_1 = [
  {
    id: "92dffa9e-bfaf-48c8-91a7-caca4a9b8dca",
    type: "ai",
    version: 1,
    language: "es",
    publishedAt: "2026-09-27T00:38:29.155752+00:00",
    sha256: "f215f44aeffc491f4b1a85aeaefa90bf4a646a5069e4b5476619a92f1176eb7d",
  },
  {
    id: "79d07638-e342-49d2-8f6f-7e7ae22cb984",
    type: "privacy",
    version: 1,
    language: "es",
    publishedAt: "2026-09-26T02:53:05.345017+00:00",
    sha256: "8d1b5e083240fccdc58a75d77dc60d1a0e74f24028ab47fc3584075b874ef7e8",
  },
  {
    id: "adf7e894-f998-4404-8e9f-0a1c2a3d0577",
    type: "terms",
    version: 1,
    language: "es",
    publishedAt: "2026-09-26T02:53:05.345017+00:00",
    sha256: "c576a9fa83f02fe9c76403cbdc6de30d4f566e427520bb669de293639c8857e9",
  },
];

/** Huella de la versión 2. Cambiarla solo antes de publicarla; después, un texto nuevo es otra versión. */
const VERSION_2 = {
  ai: "c02bd921566520a261618a7c3268c552a842eb6287d7aff394226ad705562228",
  privacy: "c7c33a5ba54dfe3a483df1ae2f85141cd412f0062ae7338b8884dde07b313188",
};

const withHash = (documents: typeof legalDocuments) =>
  documents.map(({ content, ...document }) => ({ ...document, sha256: sha256(content) }));

test("las versiones anteriores se conservan byte a byte y siguen identificadas", () => {
  expect(withHash(previousLegalDocuments)).toEqual(
    VERSION_1.filter(({ type }) => type !== "terms") as never,
  );
  const identities = legalDocumentIdentities.map(({ id }) => id);
  for (const { id } of [...legalDocuments, ...previousLegalDocuments])
    expect(identities).toContain(id);
  expect(new Set(identities).size).toBe(legalDocuments.length + previousLegalDocuments.length);
});

test("la privacidad y el permiso de IA vigentes son la versión 2; los términos siguen en la 1", () => {
  expect(legalDocuments.map(({ type, version }) => [type, version])).toEqual([
    ["ai", 2],
    ["privacy", 2],
    ["terms", 1],
  ]);
  expect(withHash(legalDocuments)[2]).toEqual(VERSION_1[2] as never);
  expect(
    withHash(legalDocuments)
      .slice(0, 2)
      .map(({ type, sha256: hash }) => [type, hash]),
  ).toEqual(Object.entries(VERSION_2));
  const previousIds = new Set(VERSION_1.map(({ id }) => id));
  for (const { type, content, id } of legalDocuments.slice(0, 2)) {
    expect(previousIds.has(id)).toBe(false);
    expect(content).toContain("Versión 2 · Vigente desde 27 de noviembre de 2026");
    expect(content).toContain("Anthropic (Estados Unidos)");
    for (const gone of ["DeepSeek", "OpenAI", "tiempo registrado", "verificación en dos pasos"])
      expect([type, content.includes(gone)]).toEqual([type, false]);
  }
});

test("la migración 0080 solo conserva aceptaciones de esos mismos textos", () => {
  const migration = readFileSync(
    new URL("../migrations/0080_textos_legales_en_codigo.sql", import.meta.url),
    "utf8",
  );
  for (const { type, version, sha256: hash } of VERSION_1)
    expect(migration).toContain(`('${type}', ${version}, '${hash}')`);
});
