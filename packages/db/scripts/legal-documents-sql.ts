// Escribe el SQL que carga los textos legales del código en una tabla temporal de la sesión.
// Solo lo usa la reversión de 0080, que así no repite los textos. Ver docs/LOCAL_DEVELOPMENT.md.
import { legalDocuments } from "../../contracts/src/legal-documents";
import { previousLegalDocuments } from "../../contracts/src/legal-documents-previous";

const quote = (value: string) => {
  const tag = "$texto_legal$";
  if (value.includes(tag)) throw new Error("A legal text contains the SQL quoting tag");
  return `${tag}${value}${tag}`;
};

export function legalDocumentsStagingSql() {
  // También las versiones anteriores: hay cuentas cuya última decisión es sobre una de ellas.
  const rows = [...previousLegalDocuments, ...legalDocuments].map(
    ({ id, type, version, language, content, publishedAt }) =>
      `(${[id, type].map(quote).join(", ")}, ${version}, ${[language, content, publishedAt]
        .map(quote)
        .join(", ")})`,
  );
  return `create temporary table textos_legales_0080 (
  id uuid, tipo text, version integer, idioma text, contenido text, publicado_en timestamptz
);
insert into textos_legales_0080 values ${rows.join(",\n")};
`;
}

if (import.meta.main) process.stdout.write(legalDocumentsStagingSql());
