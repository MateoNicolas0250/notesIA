import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { assistantSuggestionsSchema } from "@notesia/contracts";
import { createApp } from "../../app";
import { ASSISTANT_SUGGESTIONS } from "./suggestions";

/** Los textos que sembró la migración 0061, en su orden. */
function seededByMigration() {
  const sql = readFileSync(
    new URL(
      "../../../../../packages/db/migrations/0061_sugerencias_asistente.sql",
      import.meta.url,
    ),
    "utf8",
  );
  return [...sql.matchAll(/^\s*\('([^']+)', \d+\)[,;]$/gm)].map((match) => match[1]);
}

test("la lista fija son las 50 sugerencias que sembró la migración 0061", () => {
  expect(ASSISTANT_SUGGESTIONS).toHaveLength(50);
  expect<string[]>([...ASSISTANT_SUGGESTIONS]).toEqual(seededByMigration() as string[]);
});

function appWithSession(userId: string | null) {
  return createApp(
    async () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      getSession: async () =>
        userId ? { user: { id: userId, email: "estudiante@example.test" } } : null,
      gateway: {} as never,
      context: {} as never,
    },
  );
}

test("el chat recibe tres sugerencias distintas al azar, solo con sesión", async () => {
  const anonymous = await appWithSession(null).request("/v1/ai/assistant/suggestions");
  expect(anonymous.status).toBe(401);
  const app = appWithSession(crypto.randomUUID());
  const seen = new Set<string>();
  for (let round = 0; round < 40; round++) {
    const response = await app.request("/v1/ai/assistant/suggestions");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { items } = assistantSuggestionsSchema.parse(await response.json());
    expect(new Set(items).size).toBe(3);
    for (const item of items) {
      expect<readonly string[]>(ASSISTANT_SUGGESTIONS).toContain(item);
      seen.add(item);
    }
  }
  // Cambian de una vez a otra: no son siempre las mismas.
  expect(seen.size).toBeGreaterThan(20);
});
