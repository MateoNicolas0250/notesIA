import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { legalDocumentIdentities, legalDocuments } from "../../contracts/src/index";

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

test("los textos incluidos son, byte a byte, los de la versión 1 publicada", () => {
  expect(
    legalDocuments.map(({ content, ...document }) => ({ ...document, sha256: sha256(content) })),
  ).toEqual(VERSION_1 as never);
  expect(legalDocumentIdentities.map(({ id }) => id)).toEqual(VERSION_1.map(({ id }) => id));
});

test("la migración 0080 solo conserva aceptaciones de esos mismos textos", () => {
  const migration = readFileSync(
    new URL("../migrations/0080_textos_legales_en_codigo.sql", import.meta.url),
    "utf8",
  );
  for (const { type, version, sha256: hash } of VERSION_1)
    expect(migration).toContain(`('${type}', ${version}, '${hash}')`);
});
